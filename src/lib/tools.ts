import { tool } from "ai";
import { z } from "zod";

import {
  acceptRisk,
  changeDeployment,
  getAdvisoryDetail,
  getDeploymentDetail,
  getFleetPosture,
  listExposures,
  planPatches,
} from "@/lib/exposure";

/**
 * Tools the model can call during a turn. Every read goes to the Exposure
 * stage-4 backend with the server-side ops token; the browser never sees it.
 * The three mutations only run when the user explicitly asks for that action.
 */
export const appTools = {
  get_fleet_posture: tool({
    description:
      "Read the live Exposure fleet posture at a day: open exposures, overdue, exploited, accepted risk, weighted risk, top-risky exposures and per-team/per-advisory breakdown. Call this first for any broad question about what is exposed now or on a day.",
    inputSchema: z.object({
      as_of: z.number().int().min(0).optional().describe("Day to read as known now. Omit for the latest day."),
      known: z
        .number()
        .int()
        .min(0)
        .optional()
        .describe("Optional: read as the service knew it at the end of this day. Requires as_of."),
      top: z.number().int().min(1).max(20).optional().describe("How many top-risky exposures to include (default 7)."),
    }),
    execute: ({ as_of, known, top }, { abortSignal }) =>
      getFleetPosture({ as_of, known, top, signal: abortSignal }),
  }),

  list_exposures: tool({
    description:
      "List open Exposure exposures with team, deployment, package version, criticality, severity, weight, fix-by day, exploited and accepted-risk flags. Use for a full table, a specific team, deadline view or team grouping.",
    inputSchema: z.object({
      as_of: z.number().int().min(0).optional().describe("Day to read as known now. Omit for the latest day."),
      known: z
        .number()
        .int()
        .min(0)
        .optional()
        .describe("Optional: read as the service knew it at the end of this day. Requires as_of."),
      team_id: z.string().optional().describe("Only exposures owned by this team, e.g. team-payments."),
      limit: z.number().int().min(1).max(60).optional().describe("Maximum rows to return (default 15)."),
      focus: z
        .enum(["risk", "deadline", "team"])
        .optional()
        .describe("Sort order: risk (default), deadline (soonest fix_by), or team."),
    }),
    execute: ({ as_of, known, team_id, limit, focus }, { abortSignal }) =>
      listExposures({ as_of, known, team_id, limit, focus, signal: abortSignal }),
  }),

  get_advisory: tool({
    description:
      "Read one advisory's current effective ranges, severity, amendment/withdrawal days, and which deployments are exposed to it now.",
    inputSchema: z.object({
      advisory_id: z.string().trim().min(1).describe("Advisory id, e.g. ADV-2026-001."),
    }),
    execute: ({ advisory_id }, { abortSignal }) => getAdvisoryDetail({ advisory_id, signal: abortSignal }),
  }),

  get_deployment: tool({
    description:
      "Read one deployment's current team, criticality, maintenance windows, running package versions and open exposures.",
    inputSchema: z.object({
      deployment_id: z.string().trim().min(1).describe("Deployment id, e.g. prod-checkout."),
    }),
    execute: ({ deployment_id }, { abortSignal }) => getDeploymentDetail({ deployment_id, signal: abortSignal }),
  }),

  plan_patches: tool({
    description:
      "Create the Exposure patch plan for a day with a slot budget. Returns the upgrades and the risk they close if carried out. Only call when the user explicitly asks to plan or draft patches. Never call speculatively or twice for the same day; a plan is a proposal and changes nothing yet.",
    inputSchema: z.object({
      day: z.number().int().min(0).optional().describe("Plan day. Defaults to the latest accepted day."),
      slots: z.number().int().min(0).max(1000).optional().describe("Maximum upgrades the plan may make (default 5)."),
    }),
    execute: ({ day, slots }, { abortSignal }) => planPatches({ day, slots, signal: abortSignal }),
  }),

  accept_risk: tool({
    description:
      "Accept the risk of one open exposure (deployment_id + advisory_id) through an until day. Only call when the user explicitly asks to accept risk and provides the deployment, advisory and until day.",
    inputSchema: z.object({
      deployment_id: z.string().trim().min(1).describe("Deployment id with the open exposure."),
      advisory_id: z.string().trim().min(1).describe("Advisory id of the open exposure."),
      until: z.number().int().min(0).describe("Last day the risk is accepted (inclusive)."),
      day: z.number().int().min(0).optional().describe("Day the acceptance starts. Defaults to the latest day."),
    }),
    execute: ({ deployment_id, advisory_id, until, day }, { abortSignal }) =>
      acceptRisk({ deployment_id, advisory_id, until, day, signal: abortSignal }),
  }),

  change_deployment: tool({
    description:
      "Change one deployment's criticality (1-5) and/or maintenance windows (weekdays 0-6) from a day. Only call when the user explicitly asks to change that deployment's policy.",
    inputSchema: z.object({
      deployment_id: z.string().trim().min(1).describe("Deployment id to change."),
      criticality: z.number().int().min(1).max(5).optional().describe("New criticality 1-5."),
      windows: z.array(z.number().int().min(0).max(6)).min(1).optional().describe("New distinct weekday numbers 0-6."),
      day: z.number().int().min(0).optional().describe("Day the change starts. Defaults to the latest day."),
    }),
    execute: ({ deployment_id, criticality, windows, day }, { abortSignal }) =>
      changeDeployment({ deployment_id, criticality, windows, day, signal: abortSignal }),
  }),
} as const;

export const appToolNames = new Set(Object.keys(appTools));
