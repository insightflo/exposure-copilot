import type { ModelOption } from "@openuidev/react-ui";

export const DEFAULT_MODEL = "deepseek/deepseek-v4.1-flash";

// The app's model menu. These are the OpenScale plan models that work with the
// configured key; the route validates the chosen id against this list.
export const MODEL_OPTIONS: ModelOption[] = [
  {
    id: "deepseek/deepseek-v4.1-flash",
    name: "DeepSeek V4.1 Flash",
    group: "OpenScale",
    badge: "Default",
  },
  {
    id: "deepseek/deepseek-v4.1-flash-1017",
    name: "DeepSeek V4.1 Flash 1017",
    group: "OpenScale",
  },
  {
    id: "deepseek/deepseek-v4.1-flash-0910",
    name: "DeepSeek V4.1 Flash 0910",
    group: "OpenScale",
  },
];

const MODEL_IDS = new Set(MODEL_OPTIONS.map((model) => model.id));

/** Absent → default; unknown → null (the route rejects it). */
export function resolveRequestedModel(model: unknown): string | null {
  if (model === undefined || model === null || model === "") return DEFAULT_MODEL;
  return typeof model === "string" && MODEL_IDS.has(model) ? model : null;
}
