// Every vendor pages differently (cursor, offset, page number). Callers see
// one opaque string, which also records what it belongs to, the listing and
// the filters it was made with, so a cursor cannot be replayed against
// another listing, or the same listing read with other filters.

import { OutboundError } from "./errors.ts";
import {
  field,
  isJsonArray,
  isJsonObject,
  isString,
  parseJson,
} from "./json.ts";
import type { Json } from "./json.ts";

const VERSION = 2;

// Cursors made before they carried their filters. They stay valid, without
// the filter check, so a saved sync checkpoint keeps resuming after an upgrade.
const UNBOUND_VERSION = 1;

const toBase64Url = (value: string): string => {
  const bytes = new TextEncoder().encode(value);
  let binary = "";

  for (const byte of bytes) {
    binary += String.fromCodePoint(byte);
  }

  return btoa(binary)
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/[=]+$/u, "");
};

const fromBase64Url = (value: string): string | undefined => {
  try {
    const binary = atob(value.replaceAll("-", "+").replaceAll("_", "/"));
    const bytes = Uint8Array.from(binary, (char) => char.codePointAt(0) ?? 0);

    return new TextDecoder().decode(bytes);
  } catch {
    return undefined;
  }
};

export interface CursorScope {
  readonly provider: string;
  readonly workspaceId: string;
  /** The listing the cursor belongs to, for example `campaigns.list`. */
  readonly action: string;
  /** What the listing was filtered by, from `queryKey`. A cursor resumes only that read. */
  readonly query: string;
}

// A filter value in one form whatever order its keys were written in.
const canonical = (value: Json): Json => {
  if (isJsonArray(value)) {
    return value.map(canonical);
  }

  if (!isJsonObject(value)) {
    return value;
  }

  return Object.fromEntries(
    Object.entries(value)
      .toSorted(([one], [other]) => (one < other ? -1 : 1))
      .map(([key, each]) => [key, canonical(each)])
  );
};

// Two polynomial hashes over different primes, 52 bits together: enough to
// tell two filter sets apart, with no async API and no bit operators.
const hash = (text: string): string => {
  let first = 5381;
  let second = 52_711;

  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    first = (first * 33 + code) % 4_294_967_291;
    second = (second * 131 + code) % 67_108_859;
  }

  return `${first.toString(36)}${second.toString(36)}`;
};

/**
 * A short key for a listing's filters, as JSON. Two reads with the same
 * filters give the same key whatever order the keys were written in.
 */
export const queryKey = (filters: Json): string =>
  hash(JSON.stringify(canonical(filters)));

export const encodeCursor = (scope: CursorScope, next: Json): string =>
  toBase64Url(
    JSON.stringify({
      a: scope.action,
      n: next,
      p: scope.provider,
      q: scope.query,
      v: VERSION,
      w: scope.workspaceId,
    })
  );

/** Returns the adapter's `next` value, or throws `Invalid` for a foreign cursor. */
export const decodeCursor = (scope: CursorScope, cursor: string): Json => {
  const decoded = fromBase64Url(cursor);
  const parsed = decoded === undefined ? undefined : parseJson(decoded);
  const next = field(parsed, "n");

  const version = field(parsed, "v");

  const matches =
    (version === VERSION || version === UNBOUND_VERSION) &&
    field(parsed, "p") === scope.provider &&
    field(parsed, "w") === scope.workspaceId &&
    field(parsed, "a") === scope.action;

  if (
    matches &&
    next !== undefined &&
    version === VERSION &&
    field(parsed, "q") !== scope.query
  ) {
    throw new OutboundError(
      "Invalid",
      `The cursor was made with different filters than the ones given for ${scope.action}. Pass the same filters it was made with, or none to start over`,
      { provider: scope.provider }
    );
  }

  if (!matches || next === undefined) {
    const owner = isString(field(parsed, "a"))
      ? ` (it belongs to ${String(field(parsed, "a"))})`
      : "";

    throw new OutboundError(
      "Invalid",
      `The cursor is not valid for ${scope.action}${owner}`,
      {
        provider: scope.provider,
      }
    );
  }

  return next;
};
