// `outbound doctor`: which vendor keys the CLI can see, and whether each one
// works. One row per vendor; a found key gets one cheap read and nothing more.
// The key is never printed: a row carries its last four characters at most.

import { OutboundError } from "../internal/errors.ts";
import type { OutboundErrorCode } from "../internal/errors.ts";
import type { Json } from "../internal/json.ts";
import { createOutbound } from "../internal/outbound/create.ts";
import type { OutboundOptions } from "../internal/outbound/outbound.ts";
import type { OutboundPlugin } from "../internal/outbound/plugins.ts";
import { redactText } from "../internal/redact.ts";
import { loadAdapter } from "../loader/load.ts";
import { PROVIDER_ENV, providers } from "../providers/index.ts";
import type { ProviderInfo } from "../providers/index.ts";
import { Answer } from "./envelope.ts";
import type { Printed } from "./envelope.ts";
import type { KeyLookup } from "./key-file.ts";

/** A key this short shows no hint: four characters would be too much of it. */
const MIN_HINT_KEY = 16;

/** What a check found: `ok`, a code from the SDK, or `Error` for anything else. */
type Status = "ok" | OutboundErrorCode | "Error";

// The key or its base URL is wrong, so the person has to change something.
const REJECTED: ReadonlySet<Status> = new Set([
  "Invalid",
  "NotFound",
  "Unauthorized",
]);

interface Row {
  readonly provider: string;
  readonly name: string;
  readonly envVar: string;
  readonly key: "found" | "missing";
  /** Where the key came from: the environment, `--keys-file`, or the default file. */
  readonly source: "env" | "keys-file" | "default-file" | null;
  /** The key file's absolute path when the key came from one. */
  readonly file: string | null;
  readonly hint: string | null;
  readonly status: Status | null;
  readonly message: string | null;
  readonly workspaceId: string | null;
}

/** What `outbound doctor` borrows from the CLI run. */
export interface DoctorDeps {
  readonly fetch?: OutboundOptions["fetch"];
  readonly runtime?: OutboundOptions["runtime"];
  readonly hooks: OutboundOptions["hooks"];
  readonly plugins: readonly OutboundPlugin[];
  /** Where keys come from: the environment, then a private env file. */
  readonly keys: KeyLookup;
  readonly note: (text: string) => void;
}

/** What `outbound doctor` reads from the command line. */
export interface DoctorFlags {
  readonly card?: boolean | undefined;
  readonly config?: string | undefined;
  readonly provider?: string | undefined;
}

const requiredVar = (provider: ProviderInfo): string | undefined =>
  provider.envVars.find((variable) => variable.required)?.name;

const hintFor = (key: string): string | null =>
  key.length >= MIN_HINT_KEY ? `…${key.slice(-4)}` : null;

/** Rows for these vendors: every catalog provider that reads a key. */
const checked = (id: string | undefined): readonly ProviderInfo[] => {
  const keyed = providers.filter(
    (provider) => requiredVar(provider) !== undefined
  );

  if (id === undefined || id === "all") {
    return keyed;
  }

  const one = keyed.find((provider) => provider.id === id);

  if (one !== undefined) {
    return [one];
  }

  throw new OutboundError(
    "Invalid",
    providers.some((provider) => provider.id === id)
      ? `${id} reads no key, so doctor has nothing to check`
      : `Unknown provider "${id}". Known providers: ${keyed.map((provider) => provider.id).join(", ")}`
  );
};

/** One read with this vendor's key. It never throws, and it never shows the key. */
const probe = async (
  provider: ProviderInfo,
  key: string,
  deps: DoctorDeps
): Promise<{
  readonly status: Status;
  readonly message: string | null;
  readonly workspaceId: string | null;
}> => {
  let workspaceId: string | null = null;

  try {
    // A bad OUTBOUND_LEAD_FIELDS must not fail a key check.
    const adapter = await loadAdapter({
      leadFields: {},
      provider: provider.id,
      read: deps.keys.read,
    });

    ({ workspaceId } = adapter);

    const outbound = createOutbound({
      adapter,
      fetch: deps.fetch,
      hooks: deps.hooks,
      // One request, whatever the status: no retry, no second page.
      maxRequestsPerCall: 1,
      plugins: [...deps.plugins],
      retries: 0,
      runtime: deps.runtime,
    });

    await outbound.senders.list({ limit: 1 });

    return { message: null, status: "ok", workspaceId };
  } catch (error) {
    if (OutboundError.is(error)) {
      return {
        message: redactText(error.message, [key]),
        status: error.code,
        workspaceId,
      };
    }

    const text = error instanceof Error ? error.message : String(error);

    return { message: redactText(text, [key]), status: "Error", workspaceId };
  }
};

const rowFor = async (
  provider: ProviderInfo,
  deps: DoctorDeps
): Promise<Row> => {
  const envVar = requiredVar(provider) ?? "";
  const key = deps.keys.read(envVar);
  const origin = deps.keys.origin(envVar);

  const base = {
    envVar,
    name: provider.name,
    provider: provider.id,
  };

  if (key === undefined || origin === undefined) {
    return {
      ...base,
      hint: null,
      key: "missing",
      file: null,
      message: null,
      source: null,
      status: null,
      workspaceId: null,
    };
  }

  return {
    ...base,
    hint: hintFor(key),
    file: origin.file,
    key: "found",
    source: origin.source,
    ...(await probe(provider, key, deps)),
  };
};

const failing = (rows: readonly Row[]): readonly Row[] =>
  rows.filter((row) => row.status !== null && REJECTED.has(row.status));

const unchecked = (rows: readonly Row[]): readonly Row[] =>
  rows.filter(
    (row) =>
      row.status !== null && row.status !== "ok" && !REJECTED.has(row.status)
  );

const notesFor = (
  rows: readonly Row[],
  flags: DoctorFlags,
  keys: KeyLookup
): readonly string[] => {
  const notes = unchecked(rows).map(
    (row) =>
      `${row.provider} could not be checked (${row.status ?? "Error"}): try again`
  );

  const chosen = keys.read(PROVIDER_ENV);

  if (chosen !== undefined && chosen !== "all") {
    notes.push(
      `${PROVIDER_ENV}=${chosen}: other commands read ${chosen} only.`
    );
  }

  if (flags.config !== undefined) {
    notes.push(
      "doctor checks keys in the environment and the key file; the adapters in the config file are not checked."
    );
  }

  const file = keys.inspect();

  if (file !== undefined && file.ignored.length > 0) {
    notes.push(
      `ignored in ${file.file}: ${file.ignored.join(", ")} (not a name outbound reads)`
    );
  }

  if (file === undefined && rows.every((row) => row.key === "missing")) {
    notes.push(
      `No key found. Set one in the environment, or put KEY=VALUE lines in ${keys.defaultFile} (chmod 600), or name a file with --keys-file.`
    );
  }

  return notes;
};

const pad = (text: string, width: number): string => text.padEnd(width);

/** One line per vendor, as `--card` prints them. */
const table = (rows: readonly Row[]): string => {
  const name = Math.max(...rows.map((row) => row.name.length));
  const envVar = Math.max(...rows.map((row) => row.envVar.length));

  const lines = rows.map((row) => {
    const head = `${pad(row.name, name)}  ${pad(row.envVar, envVar)}  `;

    if (row.key === "missing") {
      return `${head}missing`;
    }

    const from = row.file ?? row.source ?? "";
    const found = `found ${row.hint ?? "(short key)"} from ${from}`;

    const verdict =
      row.message === null
        ? (row.status ?? "")
        : `${row.status ?? ""}: ${row.message}`;

    return `${head}${found}  ${verdict}`.trimEnd();
  });

  return [...lines, "memory needs no key."].join("\n");
};

const toJson = (row: Row): Json => ({ ...row });

const failureOf = (rows: readonly Row[], bad: readonly Row[]) => {
  const [first] = bad;

  return {
    code: first?.status ?? "Invalid",
    message: `${bad.length} of ${rows.filter((row) => row.key === "found").length} keys failed: ${bad
      .map((row) => `${row.provider} ${row.status ?? ""}`)
      .join(", ")}`,
  };
};

/**
 * `outbound doctor`. Exit 0 when every key found works (or none is set), 1
 * when a found key was rejected, 3 when a found key could not be checked.
 */
export const runDoctor = async (
  flags: DoctorFlags,
  deps: DoctorDeps
): Promise<Printed> => {
  const listed = checked(flags.provider);

  // Different hosts and one request each, so they run together.
  const rows = await Promise.all(listed.map((one) => rowFor(one, deps)));

  const notes = notesFor(rows, flags, deps.keys);
  const value = rows.map(toJson);
  const bad = failing(rows);
  const complete = unchecked(rows).length === 0;

  const text =
    flags.card === true ? [table(rows), ...notes].join("\n") : undefined;

  if (bad.length > 0) {
    const error = failureOf(rows, bad);

    const result: Json = {
      data: { items: value },
      error: { ...error, retryable: false },
      meta: { complete: false, notes: [...notes] },
      next: "Fix the key or base URL named above, then run outbound doctor again.",
      ok: false,
    };

    if (text === undefined) {
      // A card's failure reaches stderr through writeRenderedFailure; JSON's does here.
      deps.note(`${error.code}: ${error.message}`);

      return result;
    }

    return new Answer(
      value,
      { complete: false, notes },
      false,
      {},
      text,
      result
    );
  }

  return new Answer(value, { complete, notes }, true, {}, text);
};
