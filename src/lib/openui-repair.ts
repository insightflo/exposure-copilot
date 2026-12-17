import { createParser } from "@openuidev/lang-core";

import librarySpec from "@/generated/spec.json";

export type ProgramCheck = {
  ok: boolean;
  problemCount: number;
  errors: Array<{ code?: string; component?: string; path?: string; message?: string; statementId?: string }>;
  unresolved: string[];
};

type Schema = Parameters<typeof createParser>[0];

let parser: ReturnType<typeof createParser> | null = null;

function getParser() {
  if (!parser) {
    parser = createParser(librarySpec.schema as unknown as Schema, librarySpec.root);
  }
  return parser;
}

/** Validate a complete OpenUI Lang program against the built-in library schema. */
export function checkOpenUIProgram(program: string): ProgramCheck {
  try {
    const result = getParser().parse(program);
    const errors = (result.meta.errors ?? []) as ProgramCheck["errors"];
    const unresolved = Array.from(new Set<string>(result.meta.unresolved ?? []));
    const ok = Boolean(result.root) && errors.length === 0 && unresolved.length === 0;
    return { ok, problemCount: errors.length + unresolved.length, errors, unresolved };
  } catch (error) {
    return {
      ok: false,
      problemCount: 1,
      errors: [{ code: "parse-exception", message: error instanceof Error ? error.message : String(error) }],
      unresolved: [],
    };
  }
}

export type ExposureFacts = {
  deploymentIds: Set<string>;
  teamIds: Set<string>;
  advisoryIds: Set<string>;
  packageNames: Set<string>;
  versions: Set<string>;
};

const VERSION_RE = /^[0-9]{1,10}\.[0-9]{1,10}\.[0-9]{1,10}(?:[-+][A-Za-z0-9.+-]+)?$/;

function collectVersionStrings(value: string, versions: Set<string>) {
  if (VERSION_RE.test(value)) versions.add(value);
}

/** Collect every entity name and version the tools actually returned this turn. */
export function collectExposureFacts(toolResults: Array<{ toolName: string; output: unknown }>): ExposureFacts {
  const facts: ExposureFacts = {
    deploymentIds: new Set(),
    teamIds: new Set(),
    advisoryIds: new Set(),
    packageNames: new Set(),
    versions: new Set(),
  };

  const walk = (node: unknown, key: string) => {
    if (typeof node === "string") {
      if (key === "deployment_id" || key === "deploymentId" || key === "deployment") facts.deploymentIds.add(node);
      if (key === "team_id" || key === "teamId" || key === "team") facts.teamIds.add(node);
      if (key === "advisory_id" || key === "advisoryId" || key === "advisory") facts.advisoryIds.add(node);
      if (key === "package" || key === "packageName") facts.packageNames.add(node);
      if (["version", "from_version", "to_version", "fromVersion", "toVersion", "introduced", "fixed"].includes(key)) {
        collectVersionStrings(node, facts.versions);
      }
      return;
    }
    if (Array.isArray(node)) {
      for (const item of node) walk(item, key);
      return;
    }
    if (node && typeof node === "object") {
      for (const [childKey, child] of Object.entries(node)) {
        // Plan upgrades call the target version `version`; exposure rows do too.
        walk(child, childKey);
      }
    }
  };

  for (const result of toolResults) walk(result.output, "");
  return facts;
}

function prefixes(names: Set<string>): string[] {
  return Array.from(
    new Set(
      Array.from(names)
        .map((name) => name.split("-")[0])
        .filter((prefix) => prefix.length >= 2),
    ),
  );
}

function stringLiterals(source: string): string[] {
  const literals: string[] = [];
  const pattern = /"((?:[^"\\]|\\.)*)"/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(source))) {
    literals.push(match[1].replace(/\\"/g, '"').replace(/\\\\/g, "\\"));
  }
  return literals;
}

/**
 * Check that entity names and versions in the program came from the tool
 * results. This catches the dangerous failure where a model keeps the summary
 * right but pads a table with plausible, invented deployments or versions.
 */
export function checkProgramFacts(program: string, facts: ExposureFacts): string[] {
  const factCount =
    facts.deploymentIds.size +
    facts.teamIds.size +
    facts.advisoryIds.size +
    facts.packageNames.size +
    facts.versions.size;
  if (factCount === 0) return [];

  const violations = new Set<string>();
  const deploymentPrefixes = prefixes(facts.deploymentIds);
  const teamPrefixes = prefixes(facts.teamIds);
  const advisoryPrefixes = prefixes(facts.advisoryIds);

  for (const literal of stringLiterals(program)) {
    if (VERSION_RE.test(literal) && !facts.versions.has(literal)) {
      violations.add(`unknown version "${literal}"`);
    }
    for (const prefix of deploymentPrefixes) {
      if (new RegExp(`^${prefix}-[a-z0-9][a-z0-9-]*$`).test(literal) && !facts.deploymentIds.has(literal)) {
        violations.add(`unknown deployment "${literal}"`);
      }
    }
    for (const prefix of teamPrefixes) {
      if (new RegExp(`^${prefix}-[a-z0-9][a-z0-9-]*$`).test(literal) && !facts.teamIds.has(literal)) {
        violations.add(`unknown team "${literal}"`);
      }
    }
    for (const prefix of advisoryPrefixes) {
      if (new RegExp(`^${prefix}-[A-Za-z0-9-]+$`).test(literal) && !facts.advisoryIds.has(literal)) {
        violations.add(`unknown advisory "${literal}"`);
      }
    }
  }

  // Catch a package field or a table row's package column even when the
  // model paired it with a real version from elsewhere.
  const packageField = /package\s*:\s*"([^"]+)"/g;
  let fieldMatch: RegExpExecArray | null;
  while ((fieldMatch = packageField.exec(program))) {
    const name = fieldMatch[1];
    if (facts.packageNames.size && !facts.packageNames.has(name)) violations.add(`unknown package "${name}"`);
  }
  const rowPair = /"([a-z0-9][a-z0-9-]{0,63})"\s*,\s*"([0-9]+\.[0-9]+\.[0-9]+(?:[-+][^"]*)?)"/g;
  let pairMatch: RegExpExecArray | null;
  while ((pairMatch = rowPair.exec(program))) {
    const name = pairMatch[1];
    if (facts.packageNames.size && !facts.packageNames.has(name) && !facts.deploymentIds.has(name)) {
      violations.add(`unknown package "${name}"`);
    }
  }

  return Array.from(violations).slice(0, 20);
}

export function stripCodeFences(text: string): string {
  return text
    .trim()
    .replace(/^```(?:openui|txt|text)?\s*\n?/i, "")
    .replace(/\n?```$/i, "")
    .trim();
}

export const REPAIR_SYSTEM_PROMPT = `You repair invalid OpenUI Lang programs. Output only a complete, valid OpenUI Lang program with no prose and no code fences.

Keep the same tool facts, exact numbers and names, and the intended layout. Fix only what the reported parser problems require. In particular:
- Every variable referenced anywhere must be assigned in the program. If a name is unresolved, rename the reference to the intended assigned statement, or add the missing assignment.
- Card(children, variant) takes only two props, children and variant ("soft" or "outline"). Never pass a number as Card's second argument; put a gap on Col, Row or Grid.
- Do not repeat or shadow statements with duplicate drafts of the answer; output one coherent program.
- Every list used in @Each, Table, Chart or @Sum must be an assigned list statement.
- Keep the first statement root = Col([...]). Preserve all component calls and data values that were already valid.`;

export function buildRepairPrompt(
  program: string,
  check: ProgramCheck,
  violations: string[] = [],
  facts?: ExposureFacts,
): string {
  const errors = check.errors.slice(0, 12).map((error, index) => {
    const where = [error.component, error.path, error.statementId].filter(Boolean).join(" ");
    return `${index + 1}. ${error.code ?? "error"}${where ? ` (${where})` : ""}: ${error.message ?? "invalid"}`;
  });
  const problems = [
    ...errors,
    ...(check.unresolved.length ? [`Unresolved names: ${check.unresolved.join(", ")}`] : []),
    ...violations.map((violation, index) => `${errors.length + check.unresolved.length + index + 1}. ${violation}`),
  ];
  const lines = [
    "The previous OpenUI Lang program failed validation.",
    "",
    "Problems:",
    ...(problems.length ? problems : ["1. parse-exception: the program could not be parsed"]),
    "",
  ];
  if (facts && (facts.deploymentIds.size || facts.packageNames.size || facts.versions.size)) {
    lines.push("Allowed tool facts (use ONLY these values; never invent a deployment, team, advisory, package or version):");
    if (facts.deploymentIds.size) lines.push(`Deployments: ${Array.from(facts.deploymentIds).sort().join(", ")}`);
    if (facts.teamIds.size) lines.push(`Teams: ${Array.from(facts.teamIds).sort().join(", ")}`);
    if (facts.advisoryIds.size) lines.push(`Advisories: ${Array.from(facts.advisoryIds).sort().join(", ")}`);
    if (facts.packageNames.size) lines.push(`Packages: ${Array.from(facts.packageNames).sort().join(", ")}`);
    if (facts.versions.size) lines.push(`Versions: ${Array.from(facts.versions).sort().join(", ")}`);
    lines.push("");
  }
  lines.push(
    "If a table or chart has invented rows, replace them with the actual rows from the tool result, or remove them. Never pad a table to reach a round number of rows. Preserve every valid fact and the intended layout.",
    "",
    "Program to fix:",
    program,
    "",
    "Return the complete corrected program only. Do not call tools. Do not add prose or code fences.",
  );
  return lines.join("\n");
}
