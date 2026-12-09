// One card for a merged tool's several checks (OUT-232): a section for each
// check, drawn by that check's own card, and one footer for the whole answer.
// `cardFor` cannot draw it: the checks' answers sit side by side under their
// keys, and no single card reads that shape.

import { field, isJsonObject, text } from "../internal/json.ts";
import type { Json } from "../internal/json.ts";
import type { ToolResult } from "../tools/index.ts";
import { body, closing } from "./content.ts";
import type { CardMeta, CardOptions } from "./content.ts";
import { words } from "./format.ts";
import { contentFor, failureText, metaOf, note } from "./render.ts";
import { buildSpec } from "./spec.ts";
import type { CardNode, CardSpec } from "./spec.ts";

/** A check of a merged tool: its key in `data`, and the tool whose card draws it. */
export interface CheckCard {
  readonly key: string;
  readonly tool: string;
}

const NOT_A_RESULT = "⚪ Nothing to show: this is not a tool result.";
const NO_ANSWER = "⚪ Nothing to show: this check gave no answer.";

const plainText = (content: string): CardNode => ({
  content,
  style: "plain",
  type: "Text",
});

// A check that failed holds `{error, next}` where its answer would be.
const failedCheck = (
  data: Json | undefined
): { readonly code: string; readonly message: string } | null => {
  const error = isJsonObject(data) ? field(data, "error") : undefined;

  return isJsonObject(error)
    ? {
        code: text(field(error, "code")) ?? "Unknown",
        message: text(field(error, "message")) ?? "No message was given.",
      }
    : null;
};

interface Drawn {
  readonly node: CardNode;
  /** What to know before trusting the numbers, for the footer. */
  readonly notes: readonly string[];
}

const sectionOf = (
  { key, tool }: CheckCard,
  data: Json | undefined,
  options: CardOptions
): Drawn => {
  const failed = failedCheck(data);

  if (failed !== null || data === undefined) {
    return {
      node: {
        children: [
          plainText(
            failed === null
              ? NO_ANSWER
              : (failureText(tool, {
                  error: { ...failed, retryable: false },
                  next: "",
                  ok: false,
                }) ?? "")
          ),
        ],
        title: words(tool),
        type: "Section",
      },
      notes: [],
    };
  }

  const content = contentFor(tool, data);

  return {
    node: {
      children: body(content, options),
      title: content.subtitle
        ? `${content.title} · ${content.subtitle}`
        : content.title,
      type: "Section",
    },
    notes: (content.notes ?? []).map((each) => `${key}: ${each}`),
  };
};

/**
 * The card for a merged tool's result when several checks ran: `result` is
 * what the call returned, with each check's answer under its key in `data`.
 * `name` is the merged tool's name, such as `sender_health`. A check's section
 * holds everything its own card shows; a check that failed says so. Never
 * throws.
 */
export const checksCard = (
  name: string,
  result: ToolResult,
  checks: readonly CheckCard[],
  options: CardOptions = {}
): CardSpec => {
  try {
    if (!result.ok) {
      return note(name, failureText(name, result) ?? "");
    }

    if (!isJsonObject(result.data)) {
      return note(name, NOT_A_RESULT);
    }

    const { data } = result;

    const sections = checks.map((check) =>
      sectionOf(check, data[check.key], options)
    );

    const meta: CardMeta = metaOf(result);

    return buildSpec({
      children: [
        ...sections.flatMap(({ node }, index): CardNode[] =>
          index === 0 ? [node] : [{ type: "Divider" }, node]
        ),
        ...closing(
          meta,
          sections.flatMap(({ notes }) => notes),
          options
        ),
      ],
      title: words(name),
    });
  } catch {
    return note(name, NOT_A_RESULT);
  }
};
