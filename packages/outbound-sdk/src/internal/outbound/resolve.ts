// Resolves a request path the way it will be sent, so the read-only and
// secrecy rules judge what goes out and not what was typed. Raw and native
// reads both go through it.

import { OutboundError } from "../errors.ts";
import { buildUrl } from "../url.ts";
import type { QueryValue } from "../url.ts";
import type { Core } from "./core.ts";

// An encoded slash, backslash or dot can name a different endpoint to the
// vendor than the one the path was checked as.
const ENCODED_SEPARATOR = /%(?:2f|5c|2e)|\\/iu;

// Any other escape can spell a letter of a secret endpoint (`api-key%73`) that
// the rules, which match the text as typed, would then not recognise. Only the
// path part counts: an escape in the query string is a value, not a route.
const ENCODED_CHARACTER = /%[0-9a-f]{2}/iu;

export interface Target {
  /** The URL that will be sent. */
  readonly url: string;
  /** Its path relative to the adapter's base URL, as the rules are written. */
  readonly path: string;
  readonly query: URLSearchParams;
}

export const refuse = (core: Core, message: string): OutboundError =>
  new OutboundError("Unsupported", message, {
    provider: core.adapter.name,
  });

/**
 * A raw path may not hide anything in percent-encoding: it is typed by the
 * caller, and the vendor may decode it into a different endpoint than the one
 * the rules judged. Spell the characters out; a query value may stay encoded.
 */
export const refuseHiddenSeparator = (core: Core, path: string): void => {
  const [route = ""] = path.split(/[?#]/u, 1);

  if (ENCODED_SEPARATOR.test(path) || ENCODED_CHARACTER.test(route)) {
    throw new OutboundError(
      "Invalid",
      "A raw path may not contain a backslash or a percent-encoded character: write the character itself",
      { provider: core.adapter.name }
    );
  }
};

/**
 * Builds the URL first and reads the path back from it, so the rules judge
 * what is sent and not what was typed: the URL parser resolves `.` and `..`,
 * repeated slashes are collapsed, and a path that leaves the API is refused.
 */
export const resolveTarget = (
  core: Core,
  baseUrl: string,
  path: string,
  query: Readonly<Record<string, QueryValue>> | undefined
): Target => {
  const base = new URL(baseUrl);
  const url = new URL(buildUrl(baseUrl, path, query));
  const root = base.pathname.replace(/\/+$/u, "");

  if (
    url.origin !== base.origin ||
    !(url.pathname === root || url.pathname.startsWith(`${root}/`))
  ) {
    throw refuse(
      core,
      `${path} leaves the ${core.adapter.name} API, so raw will not send it`
    );
  }

  const relative = `/${url.pathname
    .slice(root.length)
    .split("/")
    .filter((part) => part !== "")
    .join("/")}`;

  url.pathname = `${root}${relative}`;

  return { path: relative, query: url.searchParams, url: url.toString() };
};
