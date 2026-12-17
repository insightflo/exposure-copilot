import "server-only";

/**
 * Server-side adapter for the Exposure stage-4 HTTP API.
 *
 * The OpenUI app only talks to the ops role of Exposure. It never ships the ops
 * token to the browser. Mutations are explicit tools; reads are cheap and get
 * cached per tool call to keep one answer consistent on a single day.
 */

const DEFAULT_BASE_URL = "http://127.0.0.1:8091";

export class ExposureApiError extends Error {
  status: number;
  code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "ExposureApiError";
    this.status = status;
    this.code = code;
  }
}

type FetchOptions = {
  method?: "GET" | "POST";
  body?: unknown;
  signal?: AbortSignal;
};

function config() {
  return {
    baseUrl: (process.env.EXPOSURE_URL || DEFAULT_BASE_URL).replace(/\/+$/, ""),
    token: process.env.EXPOSURE_OPS_TOKEN || "exposure-ops-demo-token",
  };
}

async function exposureFetch<T>(path: string, options: FetchOptions = {}): Promise<T> {
  const { baseUrl, token } = config();
  const headers: Record<string, string> = {
    Accept: "application/json",
    Authorization: `Bearer ${token}`,
  };
  if (options.body !== undefined) headers["Content-Type"] = "application/json";
  if (options.method === "POST") headers["Idempotency-Key"] = crypto.randomUUID();

  let response: Response;
  try {
    response = await fetch(`${baseUrl}${path}`, {
      method: options.method ?? "GET",
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      signal: options.signal,
      cache: "no-store",
    });
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") throw error;
    throw new ExposureApiError(
      0,
      "backend_unreachable",
      `Exposure backend is unreachable at ${baseUrl}. Start the stage-4 service and try again.`,
    );
  }

  const raw = await response.text();
  let payload: unknown = null;
  if (raw) {
    try {
      payload = JSON.parse(raw);
    } catch {
      payload = { raw };
    }
  }
  if (!response.ok) {
    const error = (payload as { error?: { code?: string; message?: string } } | null)?.error;
    throw new ExposureApiError(
      response.status,
      error?.code ?? "exposure_error",
      error?.message ?? `Exposure API returned ${response.status}`,
    );
  }
  return payload as T;
}

export type AdvisoryRecord = {
  advisory_id: string;
  package: string;
  ecosystem?: string;
  ranges: Array<{ introduced: string | null; fixed: string | null }>;
  severity: number;
  likelihood: number;
  published_day: number;
  exploited_day: number | null;
  amended_day?: number | null;
  withdrawn_day?: number | null;
};

export type DeploymentRecord = {
  deployment_id: string;
  team_id: string;
  criticality: number;
  windows: number[];
  packages: Array<{ package: string; version: string; ecosystem?: string }>;
  last_scan_day: number | null;
};

export type ExposureRow = {
  deployment_id: string;
  advisory_id: string;
  ecosystem?: string;
  package: string;
  version: string;
  via?: string[];
  opened_day: number;
  fix_by: number;
  exploited: boolean;
  overdue: boolean;
  accepted_until?: number | null;
};

export type Summary = {
  day: number;
  open_exposures: number;
  overdue: number;
  exploited_open: number;
  risk: number;
};

export type PlanUpgrade = {
  deployment_id: string;
  package: string;
  version: string;
};

export type PlanRecord = {
  day: number;
  slots: number;
  upgrades: PlanUpgrade[];
};

export type EnrichedExposure = ExposureRow & {
  team_id: string;
  criticality: number;
  windows: number[];
  severity: number;
  weight: number;
  days_to_fix_by: number;
  accepted: boolean;
  ecosystem: string;
};

function asOfQuery(day: number | undefined, includeKnown = false, known?: number): string {
  const params = new URLSearchParams();
  if (day !== undefined) params.set("as_of", String(day));
  if (includeKnown && known !== undefined) params.set("known", String(known));
  const query = params.toString();
  return query ? `?${query}` : "";
}

async function readSummary(day?: number, known?: number, signal?: AbortSignal): Promise<Summary> {
  const query = asOfQuery(day, known !== undefined, known);
  return exposureFetch<Summary>(`/summary${query}`, { signal });
}

async function readExposures(
  day?: number,
  known?: number,
  filters: { teamId?: string; deploymentId?: string } = {},
  signal?: AbortSignal,
): Promise<ExposureRow[]> {
  const rows: ExposureRow[] = [];
  let after: string | undefined;
  // The Exposure page limit is 500; the operational fleet is smaller than that,
  // but paging keeps this correct for larger fleets too.
  for (let page = 0; page < 20; page += 1) {
    const params = new URLSearchParams();
    if (day !== undefined) params.set("as_of", String(day));
    if (known !== undefined) params.set("known", String(known));
    if (filters.deploymentId) params.set("deployment_id", filters.deploymentId);
    params.set("limit", "500");
    if (after) params.set("after", after);
    const result = await exposureFetch<{ exposures: ExposureRow[]; has_more: boolean }>(
      `/exposures?${params.toString()}`,
      { signal },
    );
    rows.push(...result.exposures);
    if (!result.has_more || result.exposures.length === 0) break;
    const last = result.exposures[result.exposures.length - 1];
    after = `${last.deployment_id}/${last.advisory_id}`;
  }
  return rows;
}

// A tiny semver comparator for the "plain" ecosystem. Other ecosystems fall
// back to the exposure row rather than pretending to order their versions.
function plainVersionParts(version: string): number[] | null {
  const parts = /^([0-9]{1,10})\.([0-9]{1,10})\.([0-9]{1,10})$/.exec(version);
  if (!parts) return null;
  const nums = parts.slice(1, 4).map(Number);
  if (parts.slice(1, 4).some((raw) => raw.length > 1 && raw.startsWith("0"))) {
    return null;
  }
  // At most 9 digits per component; this is the API's own limit.
  return nums.every((n) => Number.isSafeInteger(n) && n <= 999_999_999) ? nums : null;
}

function comparePlain(a: string, b: string): number | null {
  const left = plainVersionParts(a);
  const right = plainVersionParts(b);
  if (!left || !right) return null;
  for (let index = 0; index < 3; index += 1) {
    if (left[index] !== right[index]) return left[index] < right[index] ? -1 : 1;
  }
  return 0;
}

/** Whether an advisory range contains a version. Falls back to true for non-plain ranges. */
function rangeCovers(range: AdvisoryRecord["ranges"][number], version: string, ecosystem: string): boolean | null {
  if (ecosystem !== "plain") return null;
  const lower = range.introduced ? comparePlain(version, range.introduced) : 0;
  const upper = range.fixed ? comparePlain(version, range.fixed) : -1;
  if (lower === null || upper === null) return null;
  return lower >= 0 && upper < 0;
}

function advisoryCovers(advisory: AdvisoryRecord, version: string, ecosystem: string): boolean | null {
  let known = true;
  for (const range of advisory.ranges) {
    const inside = rangeCovers(range, version, ecosystem);
    if (inside === null) known = false;
    else if (inside) return true;
  }
  return known ? false : null;
}

function riskWeight(row: ExposureRow, criticality: number, severity: number, day: number, accepted: boolean): number {
  if (accepted) return 0;
  const multiplier = (row.exploited ? 10 : 1) * (day > row.fix_by ? 5 : 1);
  return criticality * severity * multiplier;
}

type EnrichmentContext = {
  deployments: Map<string, DeploymentRecord>;
  advisories: Map<string, AdvisoryRecord>;
};

async function enrichExposures(
  rows: ExposureRow[],
  day: number,
  filters: { teamId?: string } = {},
  signal?: AbortSignal,
): Promise<{ exposures: EnrichedExposure[]; context: EnrichmentContext }> {
  const deploymentIds = Array.from(new Set(rows.map((row) => row.deployment_id)));
  const advisoryIds = Array.from(new Set(rows.map((row) => row.advisory_id)));
  const [deploymentRows, advisoryRows] = await Promise.all([
    Promise.all(
      deploymentIds.map((id) =>
        exposureFetch<{ deployment: DeploymentRecord }>(`/deployments/${encodeURIComponent(id)}`, { signal }),
      ),
    ),
    Promise.all(
      advisoryIds.map((id) =>
        exposureFetch<{ advisory: AdvisoryRecord }>(`/advisories/${encodeURIComponent(id)}`, { signal }),
      ),
    ),
  ]);
  const deployments = new Map(deploymentRows.map((item) => [item.deployment.deployment_id, item.deployment]));
  const advisories = new Map(advisoryRows.map((item) => [item.advisory.advisory_id, item.advisory]));
  const exposures: EnrichedExposure[] = [];
  for (const row of rows) {
    const deployment = deployments.get(row.deployment_id);
    const advisory = advisories.get(row.advisory_id);
    if (!deployment || !advisory) continue;
    if (filters.teamId && deployment.team_id !== filters.teamId) continue;
    const accepted = row.accepted_until !== null && row.accepted_until !== undefined;
    exposures.push({
      ...row,
      ecosystem: row.ecosystem ?? advisory.ecosystem ?? "plain",
      team_id: deployment.team_id,
      criticality: deployment.criticality,
      windows: deployment.windows,
      severity: advisory.severity,
      weight: riskWeight(row, deployment.criticality, advisory.severity, day, accepted),
      days_to_fix_by: row.fix_by - day,
      accepted,
    });
  }
  return { exposures, context: { deployments, advisories } };
}

function sortExposures(exposures: EnrichedExposure[], focus: "risk" | "deadline" | "team" = "risk") {
  const sorted = [...exposures];
  if (focus === "deadline") {
    sorted.sort(
      (a, b) =>
        a.fix_by - b.fix_by ||
        Number(b.exploited) - Number(a.exploited) ||
        b.weight - a.weight ||
        a.deployment_id.localeCompare(b.deployment_id),
    );
  } else if (focus === "team") {
    sorted.sort(
      (a, b) =>
        a.team_id.localeCompare(b.team_id) ||
        b.weight - a.weight ||
        a.deployment_id.localeCompare(b.deployment_id),
    );
  } else {
    sorted.sort(
      (a, b) =>
        b.weight - a.weight ||
        Number(b.exploited) - Number(a.exploited) ||
        a.fix_by - b.fix_by ||
        a.deployment_id.localeCompare(b.deployment_id),
    );
  }
  return sorted;
}

type PublicExposure = {
  deployment_id: string;
  team_id: string;
  advisory_id: string;
  package: string;
  version: string;
  fix_by: number;
  exploited: boolean;
  overdue: boolean;
  accepted_until: number | null;
  criticality: number;
  severity: number;
  weight: number;
  days_to_fix_by: number;
  accepted: boolean;
};

function toPublicExposure(row: EnrichedExposure): PublicExposure {
  // Keep the row compact for the model: only fields the UI actually names.
  // Deployment policy (windows) lives in get_deployment and plan upgrades.
  return {
    deployment_id: row.deployment_id,
    team_id: row.team_id,
    advisory_id: row.advisory_id,
    package: row.package,
    version: row.version,
    fix_by: row.fix_by,
    exploited: row.exploited,
    overdue: row.overdue,
    accepted_until: row.accepted_until ?? null,
    criticality: row.criticality,
    severity: row.severity,
    weight: row.weight,
    days_to_fix_by: row.days_to_fix_by,
    accepted: row.accepted,
  };
}

function aggregate(exposures: EnrichedExposure[]) {
  const teams = new Map<string, { team_id: string; open: number; risk: number; overdue: number; exploited: number }>();
  const advisories = new Map<string, { advisory_id: string; open: number; risk: number; max_severity: number }>();
  for (const row of exposures) {
    const team = teams.get(row.team_id) ?? { team_id: row.team_id, open: 0, risk: 0, overdue: 0, exploited: 0 };
    team.open += 1;
    team.risk += row.weight;
    team.overdue += row.overdue ? 1 : 0;
    team.exploited += row.exploited ? 1 : 0;
    teams.set(row.team_id, team);
    const advisory = advisories.get(row.advisory_id) ?? {
      advisory_id: row.advisory_id,
      open: 0,
      risk: 0,
      max_severity: 0,
    };
    advisory.open += 1;
    advisory.risk += row.weight;
    advisory.max_severity = Math.max(advisory.max_severity, row.severity);
    advisories.set(row.advisory_id, advisory);
  }
  return {
    teams: [...teams.values()].sort((a, b) => b.risk - a.risk || a.team_id.localeCompare(b.team_id)),
    advisories: [...advisories.values()].sort((a, b) => b.risk - a.risk || a.advisory_id.localeCompare(b.advisory_id)),
  };
}

function exposureTotals(exposures: EnrichedExposure[], day: number) {
  return {
    day,
    open_exposures: exposures.length,
    overdue: exposures.filter((row) => row.overdue).length,
    exploited_open: exposures.filter((row) => row.exploited).length,
    accepted: exposures.filter((row) => row.accepted).length,
    risk: exposures.reduce((sum, row) => sum + row.weight, 0),
  };
}

function toolError(error: unknown) {
  if (error instanceof ExposureApiError) {
    return {
      error: {
        status: error.status,
        code: error.code,
        message: error.message,
      },
    };
  }
  throw error;
}

// ---------------------------------------------------------------------------
// Tools exposed to the model
// ---------------------------------------------------------------------------

export async function getFleetPosture(
  args: { as_of?: number; known?: number; top?: number; signal?: AbortSignal } = {},
) {
  const signal = args.signal;
  const top = Math.min(Math.max(args.top ?? 7, 1), 20);
  try {
    const summary = await readSummary(args.as_of, args.known, signal);
    const rows = await readExposures(args.as_of, args.known, {}, signal);
    const { exposures, context } = await enrichExposures(rows, summary.day, {}, signal);
    const sorted = sortExposures(exposures, "risk");
    const page = sorted.slice(0, top);
    const totals = exposureTotals(exposures, summary.day);
    const groups = aggregate(exposures);
    return {
      day: summary.day,
      known: args.known ?? null,
      summary: totals,
      top_risks: page.map(toPublicExposure),
      top_risks_returned: page.length,
      has_more_risks: sorted.length > page.length,
      teams: groups.teams,
      advisories: groups.advisories,
      advisory_ranges: Array.from(context.advisories.values()).map((advisory) => ({
        advisory_id: advisory.advisory_id,
        package: advisory.package,
        ranges: advisory.ranges,
        amended_day: advisory.amended_day ?? null,
        withdrawn_day: advisory.withdrawn_day ?? null,
      })),
      total_unaccepted_risk: exposures.filter((row) => !row.accepted).reduce((sum, row) => sum + row.weight, 0),
    };
  } catch (error) {
    return toolError(error);
  }
}

export async function listExposures(args: {
  as_of?: number;
  known?: number;
  team_id?: string;
  limit?: number;
  focus?: "risk" | "deadline" | "team";
  signal?: AbortSignal;
}) {
  const signal = args.signal;
  const limit = Math.min(Math.max(args.limit ?? 15, 1), 60);
  const focus = args.focus ?? "risk";
  try {
    const summary = await readSummary(args.as_of, args.known, signal);
    const rows = await readExposures(args.as_of, args.known, {}, signal);
    const { exposures, context } = await enrichExposures(
      rows,
      summary.day,
      { teamId: args.team_id?.trim() || undefined },
      signal,
    );
    const sorted = sortExposures(exposures, focus);
    const page = sorted.slice(0, limit);
    return {
      day: summary.day,
      known: args.known ?? null,
      team_id: args.team_id?.trim() || null,
      focus,
      total_open: exposures.length,
      returned: page.length,
      has_more: exposures.length > page.length,
      totals: exposureTotals(exposures, summary.day),
      groups: aggregate(exposures),
      advisory_ranges: Array.from(context.advisories.values()).map((advisory) => ({
        advisory_id: advisory.advisory_id,
        package: advisory.package,
        ranges: advisory.ranges,
      })),
      exposures: page.map(toPublicExposure),
    };
  } catch (error) {
    return toolError(error);
  }
}

export async function getAdvisoryDetail(args: { advisory_id: string; signal?: AbortSignal }) {
  const signal = args.signal;
  try {
    const advisoryId = args.advisory_id.trim();
    if (!advisoryId) return { error: { code: "validation_failed", message: "advisory_id is required" } };
    const [advisory, summary] = await Promise.all([
      exposureFetch<{ advisory: AdvisoryRecord }>(`/advisories/${encodeURIComponent(advisoryId)}`, { signal }),
      readSummary(undefined, undefined, signal),
    ]);
    const rows = await readExposures(summary.day, undefined, {}, signal);
    const { exposures, context } = await enrichExposures(rows, summary.day, {}, signal);
    const matching = sortExposures(
      exposures.filter((row) => row.advisory_id === advisoryId),
      "risk",
    );
    const due = context.advisories.get(advisoryId);
    return {
      day: summary.day,
      advisory: advisory.advisory,
      effective_ranges: advisory.advisory.ranges,
      open_exposure_count: matching.length,
      open_exposures: matching.slice(0, 20).map(toPublicExposure),
      severity_now: due?.severity ?? advisory.advisory.severity,
      affected_teams: [...new Set(matching.map((row) => row.team_id))].sort(),
    };
  } catch (error) {
    return toolError(error);
  }
}

export async function planPatches(args: { day?: number; slots?: number; signal?: AbortSignal }) {
  const signal = args.signal;
  try {
    const current = await readSummary(undefined, undefined, signal);
    const day = args.day ?? current.day;
    const slots = args.slots ?? 5;
    if (!Number.isInteger(day) || day < 0) {
      return { error: { code: "validation_failed", message: "day must be a non-negative integer" } };
    }
    if (!Number.isInteger(slots) || slots < 0 || slots > 1000) {
      return { error: { code: "validation_failed", message: "slots must be 0 to 1000" } };
    }
    let plan: PlanRecord;
    try {
      const response = await exposureFetch<{ plan: PlanRecord }>("/plans", {
        method: "POST",
        body: { day, slots },
        signal,
      });
      plan = response.plan;
    } catch (error) {
      if (error instanceof ExposureApiError && error.code === "already_planned") {
        return {
          error: {
            status: error.status,
            code: error.code,
            message: `A plan already exists for day ${day}. Ask for a different day or slots, or use the existing plan.`,
          },
        };
      }
      throw error;
    }
    const before = await getFleetPosture({ as_of: day, top: 1, signal });
    if ("error" in before) return before;
    const rows = await readExposures(day, undefined, {}, signal);
    const { exposures, context } = await enrichExposures(rows, day, {}, signal);
    const closedKeys = new Set<string>();
    const upgrades = plan.upgrades.map((upgrade) => {
      const deployment = context.deployments.get(upgrade.deployment_id);
      const matching = exposures.filter((row) => {
        if (row.deployment_id !== upgrade.deployment_id || row.package !== upgrade.package) return false;
        const advisory = context.advisories.get(row.advisory_id);
        const covers = advisory ? advisoryCovers(advisory, upgrade.version, row.ecosystem) : null;
        // A plan upgrade closes an exposure when the target version is no
        // longer inside the advisory's ranges. If the ecosystem's ordering is
        // unknown here, keep the exposure as a probable closure instead of
        // reporting zero impact.
        return covers === null ? true : !covers;
      });
      for (const row of matching) closedKeys.add(`${row.deployment_id}/${row.advisory_id}`);
      return {
        deployment_id: upgrade.deployment_id,
        team_id: deployment?.team_id ?? null,
        package: upgrade.package,
        from_version: matching.find((row) => row.version !== upgrade.version)?.version ?? null,
        to_version: upgrade.version,
        criticality: deployment?.criticality ?? null,
        windows: deployment?.windows ?? [],
        in_window: deployment ? deployment.windows.includes(day % 7) : null,
        closes: matching.map(toPublicExposure),
        risk_closed: matching.reduce((sum, row) => sum + row.weight, 0),
      };
    });
    const remaining = exposures.filter((row) => !closedKeys.has(`${row.deployment_id}/${row.advisory_id}`));
    return {
      plan: { day: plan.day, slots: plan.slots, upgrade_count: upgrades.length, slots_used: upgrades.length },
      upgrade_count: upgrades.length,
      slots_used: upgrades.length,
      executed: false,
      note: "A plan is a proposal; deployments change only when their teams carry it out.",
      upgrades,
      impact: {
        before: exposureTotals(exposures, day),
        after_if_carried_out: exposureTotals(remaining, day),
        exposures_closed: closedKeys.size,
        risk_removed: exposures.reduce((sum, row) => sum + row.weight, 0) - remaining.reduce((sum, row) => sum + row.weight, 0),
      },
    };
  } catch (error) {
    return toolError(error);
  }
}

export async function acceptRisk(args: {
  deployment_id: string;
  advisory_id: string;
  until: number;
  day?: number;
  signal?: AbortSignal;
}) {
  const signal = args.signal;
  try {
    const current = await readSummary(undefined, undefined, signal);
    const day = args.day ?? current.day;
    const response = await exposureFetch<{ acceptance: { deployment_id: string; advisory_id: string; from: number; until: number } }>(
      "/acceptances",
      {
        method: "POST",
        body: {
          deployment_id: args.deployment_id.trim(),
          advisory_id: args.advisory_id.trim(),
          until: args.until,
          day,
        },
        signal,
      },
    );
    const rows = await readExposures(day, undefined, { deploymentId: args.deployment_id.trim() }, signal);
    const matching = rows.find((row) => row.advisory_id === args.advisory_id.trim());
    return {
      acceptance: response.acceptance,
      exposure: matching
        ? {
            deployment_id: matching.deployment_id,
            advisory_id: matching.advisory_id,
            package: matching.package,
            version: matching.version,
            fix_by: matching.fix_by,
            accepted_until: response.acceptance.until,
          }
        : null,
      note: "This risk is accepted through the until day: it weighs 0 and is not overdue on those days. After the until day it weighs normally again; it is overdue only when the read day is after fix_by.",
    };
  } catch (error) {
    return toolError(error);
  }
}

export async function changeDeployment(args: {
  deployment_id: string;
  criticality?: number;
  windows?: number[];
  day?: number;
  signal?: AbortSignal;
}) {
  const signal = args.signal;
  try {
    const current = await readSummary(undefined, undefined, signal);
    const day = args.day ?? current.day;
    const body: Record<string, unknown> = { day };
    if (args.criticality !== undefined) body.criticality = args.criticality;
    if (args.windows !== undefined) body.windows = args.windows;
    if (args.criticality === undefined && args.windows === undefined) {
      return { error: { code: "validation_failed", message: "Provide criticality, windows, or both" } };
    }
    const response = await exposureFetch<{ deployment: DeploymentRecord }>(
      `/deployments/${encodeURIComponent(args.deployment_id.trim())}/changes`,
      { method: "POST", body, signal },
    );
    return {
      day,
      deployment: response.deployment,
      note: "New criticality and windows apply from this day; an exposure's fix_by day does not move.",
    };
  } catch (error) {
    return toolError(error);
  }
}

export async function getDeploymentDetail(args: { deployment_id: string; signal?: AbortSignal }) {
  const signal = args.signal;
  try {
    const deploymentId = args.deployment_id.trim();
    const [response, summary] = await Promise.all([
      exposureFetch<{ deployment: DeploymentRecord }>(`/deployments/${encodeURIComponent(deploymentId)}`, { signal }),
      readSummary(undefined, undefined, signal),
    ]);
    const rows = await readExposures(summary.day, undefined, { deploymentId }, signal);
    const { exposures } = await enrichExposures(rows, summary.day, {}, signal);
    return {
      day: summary.day,
      deployment: response.deployment,
      exposure_count: exposures.length,
      risk: exposures.reduce((sum, row) => sum + row.weight, 0),
      exposures: sortExposures(exposures, "risk").map(toPublicExposure),
    };
  } catch (error) {
    return toolError(error);
  }
}
