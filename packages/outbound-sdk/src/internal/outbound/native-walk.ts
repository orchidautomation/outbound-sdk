// outbound.native.readAll: a cursor-paged native read followed to its last
// page. The walk is the same PageWalker listAll uses, so caps, the resumable
// cursor and the partial result on a failure behave the same.

import { decodeCursor, encodeCursor, queryKey } from "../cursor.ts";
import { OutboundError } from "../errors.ts";
import { isJsonObject, isNumber, isString, toJson } from "../json.ts";
import type { Json } from "../json.ts";
import type { NativePaging } from "../native.ts";
import type { ListAll, NativeParams, NativeReadAllOptions } from "./api.ts";
import { metaFor, perform } from "./core.ts";
import type { Core } from "./core.ts";
import { build, invalid, sendNative } from "./native-request.ts";
import type { Named } from "./native-request.ts";
import { PageWalker } from "./walker.ts";

// A cursor is bound to the read and the parameters it was made with. The
// cursor and the page size are not: they change from page to page.
const scopeOf = (
  core: Core,
  { name }: Named,
  paging: NativePaging,
  params: NativeParams
) => {
  const skipped = new Set([paging.cursor, paging.size?.param]);

  const kept = Object.entries(params).filter(
    ([key, value]) => !skipped.has(key) && value !== undefined
  );

  return {
    action: `native.${name}`,
    provider: core.adapter.name,
    query: queryKey(toJson(Object.fromEntries(kept))),
    workspaceId: core.adapter.workspaceId,
  };
};

const positive = (core: Core, value: number | undefined, name: string) => {
  if (value !== undefined && (!Number.isInteger(value) || value < 1)) {
    throw invalid(core, `${name} must be a positive integer, got ${value}`);
  }

  return value;
};

interface Read {
  readonly items: readonly Json[];
  readonly next: string | undefined;
}

/** The page's records and the cursor after it, or a `Provider` error when the answer is not that shape. */
const readPage = (
  core: Core,
  { name }: Named,
  paging: NativePaging,
  body: Json
): Read => {
  const items = isJsonObject(body) ? body[paging.items] : undefined;

  if (!Array.isArray(items)) {
    throw new OutboundError(
      "Provider",
      `${name}: ${core.adapter.name} answered without an "${paging.items}" list`,
      { provider: core.adapter.name }
    );
  }

  const next = isJsonObject(body) ? body[paging.next] : undefined;

  // A missing, null or empty marker is the end of the walk.
  if (next === undefined || next === null || next === "") {
    return { items, next: undefined };
  }

  if (!isString(next)) {
    throw new OutboundError(
      "Provider",
      `${name}: ${core.adapter.name} answered "${paging.next}" as something other than text`,
      { provider: core.adapter.name }
    );
  }

  return { items, next };
};

/** The parameters of one page: the caller's, the cursor, and the page size unless the caller set it. */
const paged = (
  params: NativeParams,
  paging: NativePaging,
  start: Json | undefined,
  size: number | undefined
): NativeParams => {
  const page = { ...params, [paging.cursor]: start };

  return paging.size === undefined || params[paging.size.param] !== undefined
    ? page
    : { ...page, [paging.size.param]: size };
};

export const walkNative = (
  core: Core,
  named: Named,
  params: NativeParams,
  options: NativeReadAllOptions
): ListAll<Json> => {
  const { name, read } = named;
  const { paging } = read;

  if (paging === undefined) {
    throw invalid(
      core,
      `${name} is not paged by cursor on ${core.adapter.name}, so --all has nothing to follow. Run it without --all (outbound.native.read in code).`
    );
  }

  const max = positive(core, options.max, "max");
  const pages = positive(core, options.pages, "pages");
  const given = params[paging.cursor];
  const startGiven = given !== undefined && given !== null;

  if (options.cursor !== undefined && startGiven) {
    throw invalid(
      core,
      `${name}: pass the start as the cursor option or as ${paging.cursor} in the parameters, not both`
    );
  }

  // Everything that needs no request is checked now, as listAll does.
  build(core, named, params);
  const scope = scopeOf(core, named, paging, params);
  // A smaller page when only a few records are wanted, as the listings do.
  const sized = paging.size?.most;

  const wanted =
    sized === undefined ? undefined : Math.min(sized, max ?? sized);

  return new PageWalker<Json>({
    begin: () => core.engine.begin(options),
    cursor: options.cursor,
    fetchPage: (cursor, state) =>
      perform(
        core,
        `native.${name}`,
        options,
        async () => {
          const start =
            cursor === undefined
              ? (given ?? undefined)
              : decodeCursor(scope, cursor);

          const pageParams = paged(params, paging, start, wanted);

          const built = build(core, named, pageParams);
          const body = await sendNative(core, named, built, state);

          const { items, next } = readPage(core, named, paging, body);
          const complete = next === undefined;

          return {
            page: {
              complete,
              cursor:
                next === undefined ? undefined : encodeCursor(scope, next),
              items,
              meta: metaFor(core, state, {
                complete,
                evidence: "exact",
                notes: built.notes,
              }),
            },
          };
        },
        state
      ),
    keyOf: (item) => {
      const id = isJsonObject(item) ? item.id : undefined;

      return isString(id) || isNumber(id) ? String(id) : undefined;
    },
    max,
    pages,
  });
};
