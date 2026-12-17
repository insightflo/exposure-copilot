import librarySpec from "@/generated/spec.json";
import { createOpenAI } from "@ai-sdk/openai";
import { generateSystemPrompt } from "@openuidev/lang-core";
import {
  convertToModelMessages,
  createUIMessageStreamResponse,
  generateText,
  stepCountIs,
  streamText,
  toUIMessageStream,
  type UIMessage,
} from "ai";

import {
  buildRepairPrompt,
  checkOpenUIProgram,
  checkProgramFacts,
  collectExposureFacts,
  REPAIR_SYSTEM_PROMPT,
  stripCodeFences,
} from "@/lib/openui-repair";
import { buildPromptOptions } from "@/lib/prompt";
import { resolveRequestedModel } from "@/lib/models";
import { appTools } from "@/lib/tools";
import { finalStepTextOnly, normalizeOpenUILang, type ToolResultRecord } from "@/lib/ui-stream";

// The generated spec carries the built-in library and its prompt options.
const { promptOptions: basePromptOptions, ...library } = librarySpec;
const systemPrompt = generateSystemPrompt({
  library,
  promptOptions: buildPromptOptions(basePromptOptions),
});

export const runtime = "nodejs";

export async function POST(req: Request) {
  const apiKey = process.env.OPENSCALE_API_KEY;
  if (!apiKey) {
    return Response.json(
      {
        error: {
          message:
            "Exposure Copilot is not configured with a model key. Set OPENSCALE_API_KEY on the server and restart.",
        },
      },
      { status: 500 },
    );
  }

  const {
    messages,
    threadId,
    model: requestedModel,
  } = (await req.json()) as {
    messages?: UIMessage[];
    threadId?: string;
    model?: unknown;
  };

  if (!Array.isArray(messages) || messages.length === 0) {
    return badRequest("messages must be a non-empty UIMessage[]");
  }

  if (typeof threadId !== "string" || !threadId.trim()) {
    return badRequest("threadId is required");
  }

  const model = resolveRequestedModel(requestedModel);
  if (!model) {
    return badRequest("model is not available in this agent");
  }

  const modelMessages = await convertToModelMessages(messages);
  const question = modelMessages.at(-1);
  if (question?.role !== "user") {
    return badRequest("messages must end with a user message");
  }

  // The app calls OpenScale's OpenAI-compatible endpoint directly. The key is
  // read only on the server; the full OpenUI prompt teaches the component
  // library and the tools. Each tool call goes to the Exposure stage-4 API.
  const openai = createOpenAI({
    baseURL: process.env.OPENSCALE_BASE_URL || "https://api.openscale.so/v1",
    apiKey,
  });

  const reasoning = (process.env.OPENUI_MODEL_REASONING || "low") as
    | "none"
    | "minimal"
    | "low"
    | "medium"
    | "high";
  const maxOutputTokens = Number(process.env.OPENUI_MAX_OUTPUT_TOKENS || "3600");
  const tokenLimit = Number.isFinite(maxOutputTokens) ? maxOutputTokens : 3600;
  const modelInstance = openai.chat(model);

  const result = streamText({
    model: modelInstance,
    system: systemPrompt,
    messages: modelMessages,
    tools: appTools,
    // Enough steps for a read tool, follow-up lookup and one mutation, then UI.
    stopWhen: stepCountIs(7),
    maxRetries: 1,
    reasoning,
    maxOutputTokens: tokenLimit,
    abortSignal: req.signal,
  });

  // The final program is checked against the component library before it is sent
  // to the renderer. A model slip (a missing assignment, a gap passed to Card)
  // gets one quiet repair pass; valid programs pass through untouched.
  const finalizeProgram = async (raw: string, toolResults: ToolResultRecord[]): Promise<string> => {
    const program = normalizeOpenUILang(raw);
    const facts = collectExposureFacts(toolResults);
    const check = checkOpenUIProgram(program);
    const violations = checkProgramFacts(program, facts);
    if (check.ok && violations.length === 0) return program;
    console.warn(
      "[chat] OpenUI program needs repair:",
      check.problemCount + violations.length,
      JSON.stringify({ errors: check.errors, unresolved: check.unresolved, violations }),
    );
    try {
      const fix = await generateText({
        model: modelInstance,
        system: REPAIR_SYSTEM_PROMPT,
        prompt: buildRepairPrompt(program, check, violations, facts),
        reasoning: "none",
        maxOutputTokens: tokenLimit,
        maxRetries: 1,
        abortSignal: req.signal,
      });
      const repaired = normalizeOpenUILang(stripCodeFences(fix.text));
      const recheck = checkOpenUIProgram(repaired);
      const reviolations = checkProgramFacts(repaired, facts);
      if (recheck.ok && reviolations.length === 0) return repaired;
      const before = check.problemCount + violations.length;
      const after = recheck.problemCount + reviolations.length;
      console.warn(
        "[chat] repaired program still has issues:",
        after,
        JSON.stringify({ errors: recheck.errors, unresolved: recheck.unresolved, violations: reviolations }),
      );
      if (after < before) return repaired;
      // If the repair is not an improvement, prefer whichever candidate parses.
      if (recheck.ok && !check.ok) return repaired;
      return program;
    } catch (error) {
      console.error("[chat] OpenUI repair failed:", error);
      return program;
    }
  };

  return createUIMessageStreamResponse({
    stream: finalStepTextOnly(
      toUIMessageStream({
        stream: result.stream,
        onError: (error) => {
          console.error("[chat] model stream error:", error);
          return error instanceof Error ? error.message : String(error);
        },
      }),
      finalizeProgram,
    ),
  });
}

function badRequest(message: string): Response {
  return Response.json({ error: { message } }, { status: 400 });
}
