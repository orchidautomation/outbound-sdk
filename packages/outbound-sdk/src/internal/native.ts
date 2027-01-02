// A vendor's own reads that have no normalized form. Each adapter lists them
// in a catalog, so nothing the vendor can report is lost: a read is either
// normalized, or named here and returned as the vendor sent it (a catalog entry
// may add a name beside a code, and never changes what the vendor sent). No vendor
// publishes a client of its own, so this catalog is the typed native client.

import type { Json } from "./json.ts";

export interface NativeParam {
  /** Where the value goes in the request. */
  readonly in: "body" | "path" | "query";
  /** `list` is several plain values: a repeated key in the query, an array in the body. */
  readonly type: "boolean" | "json" | "list" | "number" | "string";
  /** Path parameters are always required. */
  readonly required?: boolean | undefined;
  readonly description: string;
  /**
   * Said in `meta.notes` of every call that passes this parameter, for a
   * parameter the vendor documents but may not honour.
   */
  readonly note?: string | undefined;
}

/**
 * Adds a name beside a numeric code on each item of a list response. The
 * vendor's own fields are never changed or removed.
 */
export interface NativeNames {
  /** The response key that holds the items, for example `items`. */
  readonly list: string;
  /** The key on each item that holds the code, for example `activity_type`. */
  readonly field: string;
  /** The key added to each item, for example `activity_type_name`. */
  readonly into: string;
  /** Each code as a string, with the vendor's own label. A code not here gets `null`. */
  readonly values: Readonly<Record<string, string>>;
}

/**
 * How a read pages by cursor, so `native.readAll` can follow it. A read with
 * no `paging` answers once and is not walked.
 */
export interface NativePaging {
  /** The parameter that takes the cursor, for example `starting_after`. */
  readonly cursor: string;
  /** The response field holding the next cursor, for example `next_starting_after`. */
  readonly next: string;
  /** The response field holding the page's records, for example `items`. */
  readonly items: string;
  /** The page size parameter and the most the vendor allows. */
  readonly size?: { readonly param: string; readonly most: number } | undefined;
}

export interface NativeRead {
  /** What the read answers, in one sentence. */
  readonly description: string;
  readonly method: "GET" | "POST";
  /** The vendor's path, with `{name}` for each path parameter. */
  readonly path: string;
  readonly params?: Readonly<Record<string, NativeParam>> | undefined;
  /** A rate lane declared in the adapter's limits. */
  readonly lane?: string | undefined;
  /** A different host, for a vendor's sister service. Defaults to the adapter's base URL. */
  readonly baseUrl?: string | undefined;
  /** The vendor's documentation page for the read. */
  readonly docs?: string | undefined;
  /**
   * `true` when the response can hold a credential, for example the headers a
   * webhook sends. The read stays available to code, and is left out of what
   * the `vendor_read` agent tool lists and runs.
   */
  readonly sensitive?: boolean | undefined;
  /** Names for a code on each list item, added next to the vendor's fields. */
  readonly names?: NativeNames | undefined;
  /** Present when the read pages by cursor: `native.readAll` follows it. */
  readonly paging?: NativePaging | undefined;
}

/** The reads by name. Names are camelCase, for example `inboxUnread`. */
export type NativeCatalog = Readonly<Record<string, NativeRead>>;

/** An adapter with no native reads. */
export type NoNative = Record<never, never>;

/** Keeps each read's name and parameters as literal types. */
export const defineNative = <const Catalog extends NativeCatalog>(
  catalog: Catalog
): Catalog => catalog;

// Builders for a catalog's parameters, so each one is a line. They keep the
// place and the type as literal types, which is what gives a native read its
// typed parameters.

/** A parameter and where it goes. Exported so a catalog's type can be named. */
export interface PlacedParam<
  Place extends NativeParam["in"],
  Type extends NativeParam["type"],
> {
  readonly description: string;
  readonly in: Place;
  readonly type: Type;
}

export interface NeededParam<
  Place extends NativeParam["in"],
  Type extends NativeParam["type"],
> extends PlacedParam<Place, Type> {
  readonly required: true;
}

export const inQuery = <const Type extends NativeParam["type"]>(
  type: Type,
  description: string
): PlacedParam<"query", Type> => ({ description, in: "query", type });

export const inQueryRequired = <const Type extends NativeParam["type"]>(
  type: Type,
  description: string
): NeededParam<"query", Type> => ({
  description,
  in: "query",
  required: true,
  type,
});

export const inBody = <const Type extends NativeParam["type"]>(
  type: Type,
  description: string
): PlacedParam<"body", Type> => ({ description, in: "body", type });

export const inBodyRequired = <const Type extends NativeParam["type"]>(
  type: Type,
  description: string
): NeededParam<"body", Type> => ({
  description,
  in: "body",
  required: true,
  type,
});

/** A path parameter. Ids are strings in the SDK, whatever the vendor uses. */
export const inPath = (description: string): PlacedParam<"path", "string"> => ({
  description,
  in: "path",
  type: "string",
});

interface ValueTypes {
  readonly boolean: boolean;
  readonly json: Json;
  readonly list: readonly (boolean | number | string)[];
  readonly number: number;
  readonly string: string;
}

type Declared<Read> = Read extends {
  readonly params: infer Params extends Readonly<Record<string, NativeParam>>;
}
  ? Params
  : NoNative;

type RequiredNames<Params> = {
  [Name in keyof Params]: Params[Name] extends
    | { readonly required: true }
    | { readonly in: "path" }
    ? Name
    : never;
}[keyof Params];

type ValueOf<Param> = Param extends { readonly type: infer Type }
  ? Type extends keyof ValueTypes
    ? ValueTypes[Type]
    : Json
  : Json;

type TypedParams<Params> = {
  readonly [Name in RequiredNames<Params>]: ValueOf<Params[Name]>;
} & {
  readonly [Name in Exclude<keyof Params, RequiredNames<Params>>]?:
    | ValueOf<Params[Name]>
    | undefined;
};

/** The parameters one catalogued read takes, as a typed object. */
export type NativeParamsOf<Read> = TypedParams<Declared<Read>>;

/** `true` when the read cannot be called without parameters. */
export type NeedsParams<Read> = [RequiredNames<Declared<Read>>] extends [never]
  ? false
  : true;
