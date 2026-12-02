// MCP tool-result encoding and the wire-size guardrail.

import { isJsonArray, isJsonObject, toJson } from "../internal/json.ts";
import type { Json, JsonObject } from "../internal/json.ts";
import type { ToolResult } from "../tools/index.ts";
import { summaryOf } from "./mcp-answers.ts";
import type { RequestId } from "./tool-call.ts";

const MAX_ANSWER_CHARS = 25_000;

const ANSWER_SIZE_NOTE =
  "The answer size limit omitted records; narrow the input or continue with a smaller request.";

// A tool's answer as tools/call sends it, including the compatibility text
// block required for clients that do not read structuredContent.
export const sentOnce = (
  name: string,
  outcome: ToolResult,
  structured: boolean
): JsonObject => {
  const answer = toJson(outcome);

  const content = structured
    ? [
        { text: summaryOf(name, outcome), type: "text" },
        { text: JSON.stringify(outcome), type: "text" },
      ]
    : [{ text: JSON.stringify(outcome), type: "text" }];

  return {
    content,
    isError: !outcome.ok,
    structuredContent: isJsonObject(answer) ? answer : {},
  };
};

const wireSize = (
  id: RequestId,
  name: string,
  outcome: ToolResult,
  structured: boolean
): number =>
  JSON.stringify({
    id,
    jsonrpc: "2.0",
    result: sentOnce(name, outcome, structured),
  }).length;

// Trims one tail from the largest data array; the caller marks the answer
// incomplete and leaves a note that the omitted rows need a smaller request.
const largestArrayOf = (value: Json): Json[] | undefined => {
  let largest: Json[] | undefined;
  let largestSize = 0;

  const visit = (part: Json): void => {
    if (isJsonArray(part)) {
      if (part.length > 0) {
        const size = JSON.stringify(part).length;

        if (size > largestSize) {
          largest = part;
          largestSize = size;
        }
      }

      for (const item of part) {
        visit(item);
      }

      return;
    }

    if (isJsonObject(part)) {
      for (const item of Object.values(part)) {
        visit(item);
      }
    }
  };

  visit(value);

  return largest;
};

// Bounds the complete wire result, including modern protocol text blocks and
// structuredContent. Older clients' JSON fallback stays under the same cap.
export const boundedOutcome = (
  id: RequestId,
  name: string,
  outcome: ToolResult,
  structured: boolean
): ToolResult => {
  if (wireSize(id, name, outcome, structured) <= MAX_ANSWER_CHARS) {
    return outcome;
  }

  if (!outcome.ok) {
    const compact: ToolResult = {
      ...outcome,
      error: {
        ...outcome.error,
        code: outcome.error.code.slice(0, 100),
        message: outcome.error.message.slice(0, 500),
      },
      next: outcome.next.slice(0, 500),
    };

    return wireSize(id, name, compact, structured) <= MAX_ANSWER_CHARS
      ? compact
      : {
          error: { code: "Invalid", message: ANSWER_SIZE_NOTE },
          meta: { requests: outcome.meta?.requests ?? 0 },
          next: ANSWER_SIZE_NOTE,
          ok: false,
        };
  }

  const data = toJson(outcome.data);

  const bounded: Extract<ToolResult, { ok: true }> = {
    ...outcome,
    data,
    meta: {
      ...outcome.meta,
      complete: false,
      notes: [...outcome.meta.notes, ANSWER_SIZE_NOTE],
    },
    next: `${outcome.next}${outcome.next === "" ? "" : " "}${ANSWER_SIZE_NOTE}`,
  };

  let replacedData = false;

  while (wireSize(id, name, bounded, structured) > MAX_ANSWER_CHARS) {
    const currentSize = wireSize(id, name, bounded, structured);
    const largest = largestArrayOf(data);

    if (largest !== undefined) {
      const remove = Math.max(
        1,
        Math.ceil(
          largest.length *
            ((currentSize - MAX_ANSWER_CHARS) / currentSize) *
            1.1
        )
      );

      largest.splice(Math.max(0, largest.length - remove));
      continue;
    }

    replacedData = true;
    break;
  }

  return replacedData
    ? {
        ...bounded,
        data: { truncated: true },
        meta: { ...bounded.meta, notes: [ANSWER_SIZE_NOTE] },
        next: ANSWER_SIZE_NOTE,
      }
    : bounded;
};
