// How the CLI prints an answer. Records lose `raw`, the vendor's own payload,
// unless `--raw` asks for it: for a reply it can carry the whole quoted
// thread as text and HTML, even when `--bodies` was not passed.

import { isJsonArray, isJsonObject } from "../internal/json.ts";
import type { Json } from "../internal/json.ts";
import { Answer, envelope, failedEnvelope } from "./envelope.ts";
import type { Failure, Printed, RunFacts } from "./envelope.ts";

/** The CLI's own `--compact`, `--jsonl` and `--raw`. */
export interface PrintOptions {
  readonly compact?: boolean | undefined;
  readonly jsonl?: boolean | undefined;
  readonly raw?: boolean | undefined;
}

// A record carries `ref` and `schemaVersion`. A vendor payload, such as what
// `native` prints, does not, so it is printed whole.
const isRecord = (value: Json): boolean =>
  isJsonObject(value) && "ref" in value && "schemaVersion" in value;

/** The answer with `raw` taken off every record in it, at any depth. */
export const withoutRaw = (value: Json): Json => {
  if (Array.isArray(value)) {
    return value.map(withoutRaw);
  }

  if (!isJsonObject(value)) {
    return value;
  }

  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => !(key === "raw" && isRecord(value)))
      .map(([key, item]) => [key, withoutRaw(item)])
  );
};

/** Prints JSON as it is: indented, or on one line with `--compact`. */
export const printJson = (
  write: (text: string) => void,
  value: Json,
  options: PrintOptions
): void => {
  const shown = options.raw === true ? value : withoutRaw(value);

  write(
    options.compact === true
      ? JSON.stringify(shown)
      : JSON.stringify(shown, null, 2)
  );
};

/**
 * Where the CLI writes: records and answers to stdout, notes and the
 * `--jsonl` summary to stderr.
 */
export interface PrintIo {
  readonly stdout: (text: string) => void;
  readonly stderr: (text: string) => void;
}

/** One record as one JSON line, as `--jsonl` writes it. */
export const printLine = (
  write: (text: string) => void,
  value: Json,
  options: PrintOptions
): void => {
  printJson(write, value, { ...options, compact: true });
};

/**
 * With `--jsonl`: stdout holds only records, each of a list on its own line,
 * unless the listing already wrote them as they arrived. The envelope without
 * its data, `{ meta, ok }`, is the last line on stderr, with `meta.records`
 * counting the lines on stdout. An answer that is not a list is its envelope
 * on one stdout line.
 */
const printLines = (
  io: PrintIo,
  printed: Printed,
  options: PrintOptions,
  facts: RunFacts
): void => {
  const whole = envelope(printed, facts);

  if (!(printed instanceof Answer && printed.list)) {
    printLine(io.stdout, whole, options);

    return;
  }

  const { data: _listed, ...rest } = whole;

  const records =
    printed.walked.streamed !== true && isJsonArray(printed.value)
      ? printed.value
      : [];

  for (const record of records) {
    printLine(io.stdout, record, options);
  }

  const meta = isJsonObject(rest.meta) ? rest.meta : {};

  printLine(
    io.stderr,
    {
      ...rest,
      meta: {
        ...meta,
        records:
          printed.walked.streamed === true
            ? (printed.walked.records ?? 0)
            : records.length,
      },
    },
    options
  );
};

/**
 * Prints a command's answer in the envelope (see `envelope.ts`), as JSON
 * lines with `--jsonl`, or as text when the answer is text (`--card`).
 */
export const printAnswer = (
  io: PrintIo,
  printed: Printed,
  options: PrintOptions,
  facts: RunFacts
): void => {
  if (printed instanceof Answer && printed.text !== undefined) {
    io.stdout(printed.text);

    return;
  }

  if (options.jsonl === true) {
    printLines(io, printed, options, facts);

    return;
  }

  printJson(io.stdout, envelope(printed, facts), options);
};

// Commands whose standard output is not JSON: the MCP server's protocol, and
// install, version and update. A failure there goes to standard error only.
const TEXT_COMMANDS: ReadonlySet<string> = new Set([
  "install",
  "mcp",
  "update",
  "version",
]);

/**
 * Prints a command that failed. Without `--jsonl` the envelope goes to stdout,
 * so stdout keeps its shape, then `<code>: <message>` to stderr. With `--jsonl`
 * stdout stays records only: the reason and then the envelope, as the last
 * line, go to stderr. A text command prints the reason only. Parsing may have
 * failed first, so `--compact` and `--jsonl` are read from the arguments.
 */
export const printFailure = (
  io: PrintIo,
  run: { readonly argv: readonly string[]; readonly name: string | undefined },
  failure: Failure,
  facts: RunFacts
): void => {
  const reason = `${failure.code}: ${failure.message}`;

  if (TEXT_COMMANDS.has(run.name ?? "")) {
    io.stderr(reason);

    return;
  }

  const jsonl = run.argv.includes("--jsonl");
  const compact = jsonl || run.argv.includes("--compact");

  if (jsonl) {
    io.stderr(reason);
    printJson(io.stderr, failedEnvelope(failure, facts), { compact });

    return;
  }

  printJson(io.stdout, failedEnvelope(failure, facts), { compact });
  io.stderr(reason);
};
