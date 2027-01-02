// One native read's request: the parameters checked against the catalog and
// placed, and the call through the engine. `read` and `readAll` both send
// through here, so a walk is guarded and throttled exactly like one read.

import type { CallState } from "../engine/request.ts";
import { OutboundError } from "../errors.ts";
import { isJsonObject } from "../json.ts";
import type { Json, JsonObject } from "../json.ts";
import { applyNames } from "../native-names.ts";
import type { NativeParam, NativeRead } from "../native.ts";
import { buildUrl } from "../url.ts";
import type { QueryValue } from "../url.ts";
import type { NativeParams } from "./api.ts";
import type { Core } from "./core.ts";
import { refuse, resolveTarget } from "./resolve.ts";
import type { Target } from "./resolve.ts";

export const invalid = (core: Core, message: string): OutboundError =>
  new OutboundError("Invalid", message, { provider: core.adapter.name });

const TYPE_CHECKS: Readonly<
  Record<NativeParam["type"], (value: Json) => boolean>
> = {
  boolean: (value) => value === true || value === false,
  json: () => true,
  list: (value) =>
    Array.isArray(value) &&
    value.every((item) => !isJsonObject(item) && !Array.isArray(item)),
  number: (value) => Number.isFinite(value),
  string: (value) => String(value) === value,
};

// Path values that are not one segment of the path they are put in.
const PATH_STEPS: ReadonlySet<string> = new Set(["", ".", ".."]);

export interface Built {
  readonly path: string;
  readonly query: Record<string, QueryValue>;
  /** Query keys sent once per value, after the single-valued ones. */
  readonly lists: Record<string, readonly string[]>;
  readonly body: JsonObject | undefined;
  /** The `note` of each parameter that was passed. */
  readonly notes: readonly string[];
}

const scalar = (value: Json): QueryValue =>
  isJsonObject(value) || Array.isArray(value) ? JSON.stringify(value) : value;

const place = (
  built: Built,
  name: string,
  param: NativeParam,
  value: Json
): Built => {
  if (param.in === "path") {
    return {
      ...built,
      path: built.path.replace(`{${name}}`, encodeURIComponent(String(value))),
    };
  }

  if (param.in === "query" && param.type === "list" && Array.isArray(value)) {
    return {
      ...built,
      lists: { ...built.lists, [name]: value.map(String) },
    };
  }

  return param.in === "query"
    ? { ...built, query: { ...built.query, [name]: scalar(value) } }
    : { ...built, body: { ...built.body, [name]: value } };
};

export interface Named {
  readonly name: string;
  readonly read: NativeRead;
}

/** Checks the parameters against the catalog entry and places each one. */
export const build = (
  core: Core,
  { name, read }: Named,
  params: NativeParams
): Built => {
  const declared = Object.entries(read.params ?? {});
  const known = new Set(declared.map(([param]) => param));
  const unknown = Object.keys(params).find((param) => !known.has(param));

  if (unknown !== undefined) {
    throw invalid(
      core,
      `${name} has no parameter "${unknown}". It takes: ${[...known].join(", ") || "nothing"}`
    );
  }

  let built: Built = {
    body: read.method === "POST" ? {} : undefined,
    path: read.path,
    query: {},
    lists: {},
    notes: [],
  };

  for (const [param, spec] of declared) {
    const value = params[param];

    if (value === undefined || value === null) {
      if (spec.required === true || spec.in === "path") {
        throw invalid(core, `${name} needs "${param}"`);
      }

      continue;
    }

    if (!TYPE_CHECKS[spec.type](value)) {
      throw invalid(core, `${name}: "${param}" must be a ${spec.type}`);
    }

    // The URL parser resolves "." and ".." and drops an empty segment, so
    // these name a different endpoint than the one the read is catalogued as.
    if (spec.in === "path" && PATH_STEPS.has(String(value))) {
      throw invalid(
        core,
        `${name}: "${param}" must be a value, not ${JSON.stringify(value)}`
      );
    }

    built = place(built, param, spec, value);

    if (spec.note !== undefined) {
      built = { ...built, notes: [...built.notes, spec.note] };
    }
  }

  return built;
};

/**
 * A native read is a catalogued read, but its path parameters are the
 * caller's: refuse a request whose resolved path the adapter's raw rules
 * would refuse, so a parameter cannot steer it to a secret or a write.
 */
const guard = (
  core: Core,
  method: NativeRead["method"],
  target: Target,
  body: JsonObject | undefined
): void => {
  const { raw } = core.adapter;

  if (raw.isSecret?.(target.path, target.query, body) === true) {
    throw refuse(
      core,
      `${method} ${target.path} returns secrets (keys or passwords) on ${core.adapter.name}, so native never reads it`
    );
  }

  if (!raw.isRead(method, target.path)) {
    throw refuse(
      core,
      `${method} ${target.path} is not a known read on ${core.adapter.name}`
    );
  }
};

/** Sends one checked read and returns the vendor's body, with names added when the entry has them. */
export const sendNative = async (
  core: Core,
  { read }: Named,
  built: Built,
  state: CallState
): Promise<Json> => {
  const { adapter } = core;
  const baseUrl = read.baseUrl ?? adapter.raw.baseUrl;
  const query = { ...built.query, ...built.lists };
  const target = resolveTarget(core, baseUrl, built.path, query);

  // The catalog's own host has the adapter's rules; a sister service's
  // paths are not written in them, so the segment checks above and the
  // resolution here are what guard it.
  if (read.baseUrl === undefined) {
    guard(core, read.method, target, built.body);
  }

  const spec = adapter.raw.authorize({
    body: built.body,
    lane: read.lane,
    method: read.method,
    // The catalog's own path, as written: a vendor can tell a trailing
    // slash apart. Its parameters are single segments, checked above.
    url: buildUrl(baseUrl, built.path, query),
  });

  const response = await core.engine.contextFor(adapter, state).request(spec);

  return read.names === undefined
    ? response.body
    : applyNames(response.body, read.names);
};
