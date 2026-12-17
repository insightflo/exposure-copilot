import type { UIMessageChunk } from "ai";

/** Split on commas that are not inside strings, brackets, braces or parens. */
function splitTopLevel(source: string, separator: string): string[] {
  const parts: string[] = [];
  let start = 0;
  let round = 0;
  let square = 0;
  let curly = 0;
  let quote: string | null = null;
  let escaped = false;

  for (let index = 0; index < source.length; index += 1) {
    const char = source[index];
    if (quote) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === quote) quote = null;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      continue;
    }
    if (char === "(") round += 1;
    else if (char === ")") round -= 1;
    else if (char === "[") square += 1;
    else if (char === "]") square -= 1;
    else if (char === "{") curly += 1;
    else if (char === "}") curly -= 1;
    else if (char === separator && round === 0 && square === 0 && curly === 0) {
      parts.push(source.slice(start, index));
      start = index + 1;
    }
  }
  parts.push(source.slice(start));
  return parts;
}

/**
 * Fix a common model slip: Card(children, 3) — a gap number as the second
 * argument, where Card only accepts a "soft" or "outline" variant. The intent is
 * a spaced card, so keep the gap on an inner Col and render an outline Card.
 * Everything else is left untouched.
 */
export function normalizeOpenUILang(source: string): string {
  let output = "";
  let cursor = 0;

  while (cursor < source.length) {
    const index = source.indexOf("Card(", cursor);
    if (index === -1) {
      output += source.slice(cursor);
      break;
    }
    const previous = index === 0 ? "" : source[index - 1];
    if (/[A-Za-z0-9_]/.test(previous)) {
      output += source.slice(cursor, index + 5);
      cursor = index + 5;
      continue;
    }

    let depth = 0;
    let end = index + 4;
    let quote: string | null = null;
    let escaped = false;
    for (; end < source.length; end += 1) {
      const char = source[end];
      if (quote) {
        if (escaped) escaped = false;
        else if (char === "\\") escaped = true;
        else if (char === quote) quote = null;
        continue;
      }
      if (char === '"' || char === "'") {
        quote = char;
        continue;
      }
      if (char === "(") depth += 1;
      else if (char === ")") {
        depth -= 1;
        if (depth === 0) break;
      }
    }
    if (end >= source.length) {
      output += source.slice(cursor);
      break;
    }

    const inner = source.slice(index + 5, end);
    const parts = splitTopLevel(inner, ",");
    const gapOnly = parts.length === 2 && /^\s*\d+\s*$/.test(parts[1]);
    if (gapOnly) {
      const children = parts[0].trim();
      const gap = parts[1].trim();
      output += source.slice(cursor, index);
      output += `Card([Col(${children}, ${gap})], "outline")`;
    } else {
      output += source.slice(cursor, end + 1);
    }
    cursor = end + 1;
  }

  return output;
}

/**
 * Keep only text from steps that did not call a tool.
 *
 * Models sometimes narrate "I'll pull the current posture..." before a tool call.
 * That narration is not OpenUI Lang and would break the generated screen, so a
 * tool step's text is dropped. The final, tool-free step is re-emitted as one
 * text block when the step finishes; tool activity chunks still pass through so
 * the chat can show that live reads are running.
 */
export type ToolResultRecord = { toolName: string; output: unknown };

export function finalStepTextOnly(
  source: ReadableStream<UIMessageChunk>,
  finalize: (program: string, toolResults: ToolResultRecord[]) => Promise<string> = async (program) =>
    normalizeOpenUILang(program),
): ReadableStream<UIMessageChunk> {
  let stepHasTool = false;
  let buffer = "";
  let textId = 0;
  const toolNames = new Map<string, string>();
  const toolResults = new Map<string, ToolResultRecord>();

  const emitBuffered = async (controller: TransformStreamDefaultController<UIMessageChunk>) => {
    const raw = buffer;
    buffer = "";
    if (!raw.trim()) return;
    const program = await finalize(raw, Array.from(toolResults.values()));
    if (!program.trim()) return;
    const id = `openui-${textId}`;
    textId += 1;
    controller.enqueue({ type: "text-start", id });
    controller.enqueue({ type: "text-delta", id, delta: program });
    controller.enqueue({ type: "text-end", id });
  };

  return source.pipeThrough(
    new TransformStream<UIMessageChunk, UIMessageChunk>({
      async transform(chunk, controller) {
        switch (chunk.type) {
          case "start-step":
            stepHasTool = false;
            buffer = "";
            controller.enqueue(chunk);
            break;
          case "reset-step":
            stepHasTool = false;
            buffer = "";
            controller.enqueue(chunk);
            break;
          case "text-start":
          case "text-end":
            // We insert our own text-start and text-end with the final text.
            break;
          case "text-delta":
            if (!stepHasTool) buffer += chunk.delta;
            break;
          case "tool-input-start":
          case "tool-input-available":
            // A step that calls a tool is not the final OpenUI program.
            stepHasTool = true;
            buffer = "";
            toolNames.set(chunk.toolCallId, chunk.toolName);
            controller.enqueue(chunk);
            break;
          case "tool-output-available":
            toolResults.set(chunk.toolCallId, {
              toolName: toolNames.get(chunk.toolCallId) ?? "unknown",
              output: chunk.output,
            });
            controller.enqueue(chunk);
            break;
          case "tool-output-error":
            toolResults.set(chunk.toolCallId, {
              toolName: toolNames.get(chunk.toolCallId) ?? "unknown",
              output: { error: { message: chunk.errorText } },
            });
            controller.enqueue(chunk);
            break;
          case "finish-step":
            if (!stepHasTool) await emitBuffered(controller);
            else buffer = "";
            controller.enqueue(chunk);
            break;
          default:
            controller.enqueue(chunk);
            break;
        }
      },
      async flush(controller) {
        await emitBuffered(controller);
      },
    }),
  );
}
