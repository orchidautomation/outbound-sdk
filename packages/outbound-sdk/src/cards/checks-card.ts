// One card for a merged tool's several checks (OUT-232): a section for each
// check, drawn by that check's own card, and one footer for the whole answer.
// `cardFor` cannot draw it: the checks' answers sit side by side under their
// keys, and no single card reads that shape.

import { field, isJsonObject, isString, text } from "../internal/json.ts";
import type { Json } from "../internal/json.ts";
import type { ToolResult } from "../tools/index.ts";
import { body, closing } from "./content.ts";
import type { CardMeta, CardOptions } from "./content.ts";
import { words } from "./format.ts";
import {
  asToolResult,
  contentFor,
  failureText,
  metaOf,
  note,
} from "./render.ts";
import { buildSpec } from "./spec.ts";
import type { CardNode, CardSpec } from "./spec.ts";

/** A check of a merged tool: its key in `data`, and the tool whose card draws it. */
export interface CheckCard {
  readonly key: string;
  readonly tool: string;
}

const NOT_A_RESULT = "⚪ Nothing to show: this is not a tool result.";
const NO_ANSWER = "⚪ Nothing to show: this check gave no answer.";
const NOT_DRAWN = "⚪ Nothing to show: this check's answer couldn't be drawn.";

const plainText = (content: string): CardNode => ({
  content,
  style: "plain",
  type: "Text",
});

// What to say of a check that failed. It holds `{error, next}` where its answer
// would be; an answer with an `error` field of its own is still an answer.
const failureOf = (tool: string, data: Json): string | null => {
  const error = field(data, "error");
  const code = text(field(error, "code"));
  const message = text(field(error, "message"));

  return code === null || message === null || !isString(field(data, "next"))
    ? null
    : failureText(tool, {
        error: { code, message, retryable: false },
        next: "",
        ok: false,
      });
};

interface Drawn {
  readonly node: CardNode;
  /** What to know before trusting the numbers, for the footer. */
  readonly notes: readonly string[];
}

/** A section that says one thing in place of the check's answer. */
const saying = (tool: string, content: string): Drawn => ({
  node: {
    children: [plainText(content)],
    title: words(tool),
    type: "Section",
  },
  notes: [],
});

const answerOf = (tool: string, data: Json, options: CardOptions): Drawn => {
  const content = contentFor(tool, data);

  return {
    node: {
      children: body(content, options),
      title: content.subtitle
        ? `${content.title} · ${content.subtitle}`
        : content.title,
      type: "Section",
    },
    notes: content.notes ?? [],
  };
};

// Never throws, so one check's answer cannot cost the others their sections.
const sectionOf = (
  { tool }: CheckCard,
  data: Json | undefined,
  options: CardOptions
): Drawn => {
  if (data === undefined || data === null) {
    return saying(tool, NO_ANSWER);
  }

  const failure = failureOf(tool, data);

  if (failure !== null) {
    return saying(tool, failure);
  }

  try {
    return answerOf(tool, data, options);
  } catch {
    return saying(tool, NOT_DRAWN);
  }
};

/**
 * The card for a merged tool's result when several checks ran: `result` is
 * what the call returned, with each check's answer under its key in `data`.
 * `name` is the merged tool's name, such as `sender_health`. A check's section
 * holds everything its own card shows; a check that failed, or whose answer
 * cannot be drawn, says so in its own section. Never throws.
 */
export const checksCard = (
  name: string,
  result: ToolResult,
  checks: readonly CheckCard[],
  options: CardOptions = {}
): CardSpec => {
  try {
    const given = asToolResult(result);

    if (given !== null && !given.ok) {
      return note(name, failureText(name, given) ?? "");
    }

    if (given === null || !isJsonObject(given.data)) {
      return note(name, NOT_A_RESULT);
    }

    const { data } = given;

    const sections = checks.map((check) =>
      sectionOf(check, data[check.key], options)
    );

    const meta: CardMeta = metaOf(given);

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
