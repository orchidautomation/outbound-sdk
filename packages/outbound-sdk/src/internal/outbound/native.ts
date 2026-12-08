// outbound.native: the vendor's own reads, by name. The catalog comes from the
// adapter; the request goes through the same engine as every other read, so
// it is throttled, retried and kept free of secrets like the rest.

import { requireCapability } from "../capabilities.ts";
import type { OperationOptions } from "../engine/engine.ts";
import { OutboundError } from "../errors.ts";
import { isJsonObject } from "../json.ts";
import type { Json, JsonObject } from "../json.ts";
import { applyNames } from "../native-names.ts";
import type { NativeCatalog, NativeParam, NativeRead } from "../native.ts";
import { buildUrl } from "../url.ts";
import type { QueryValue } from "../url.ts";
import type {
  NativeClient,
  NativeParams,
  NativeReads,
  NativeResult,
} from "./api.ts";
import { metaFor, perform } from "./core.ts";
import type { Core } from "./core.ts";
import { refuse, resolveTarget } from "./resolve.ts";
import type { Target } from "./resolve.ts";

const invalid = (core: Core, message: string): OutboundError =>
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

interface Built {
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

type Bound = (
  params?: NativeParams,
  options?: OperationOptions
) => Promise<NativeResult>;

interface Named {
  readonly name: string;
  readonly read: NativeRead;
}

/** Checks the parameters against the catalog entry and places each one. */
const build = (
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

export const makeNativeClient = <Native extends NativeCatalog>(
  core: Core
): NativeClient<Native> => {
  const { adapter } = core;
  // SAFETY: an adapter's catalog is a NativeCatalog; the default type only hides its names.
  const catalog = (adapter.native ?? {}) as NativeCatalog;

  // async, so a refusal rejects like every other failure.
  const read = async (
    name: string,
    params: NativeParams = {},
    options: OperationOptions = {}
  ): Promise<NativeResult> => {
    if (adapter.members !== undefined) {
      throw new OutboundError(
        "Unsupported",
        `native is not available on a combined instance: it belongs to one vendor. Use outbound.workspace("provider:workspace").native, for example ${adapter.members.map((member) => `"${member.name}:${member.workspaceId}"`).join(" or ")}`,
        { provider: adapter.name }
      );
    }

    requireCapability(core.gate, "native", "Reading the vendor's own data");
    const entry = Object.hasOwn(catalog, name) ? catalog[name] : undefined;

    if (entry === undefined) {
      throw invalid(
        core,
        `${adapter.name} has no native read "${name}". See outbound.native.catalog`
      );
    }

    const built = build(core, { name, read: entry }, params);

    return await perform(core, `native.${name}`, options, async (state) => {
      const baseUrl = entry.baseUrl ?? adapter.raw.baseUrl;
      const query = { ...built.query, ...built.lists };
      const target = resolveTarget(core, baseUrl, built.path, query);

      // The catalog's own host has the adapter's rules; a sister service's
      // paths are not written in them, so the segment checks above and the
      // resolution here are what guard it.
      if (entry.baseUrl === undefined) {
        guard(core, entry.method, target, built.body);
      }

      const spec = adapter.raw.authorize({
        body: built.body,
        lane: entry.lane,
        method: entry.method,
        // The catalog's own path, as written: a vendor can tell a trailing
        // slash apart. Its parameters are single segments, checked above.
        url: buildUrl(baseUrl, built.path, query),
      });

      const response = await core.engine
        .contextFor(adapter, state)
        .request(spec);

      return {
        data:
          entry.names === undefined
            ? response.body
            : applyNames(response.body, entry.names),
        meta: metaFor(core, state, {
          complete: true,
          evidence: "exact",
          notes: built.notes,
        }),
      };
    });
  };

  const reads: Partial<Record<keyof Native, Bound>> = {};

  for (const name of Object.keys(catalog)) {
    // SAFETY: the name was just read from the catalog, whose keys are keyof Native.
    reads[name as keyof Native] = (params, options) =>
      read(name, params, options);
  }

  return {
    // SAFETY: the catalog is the adapter's own, typed by the caller as Native.
    catalog: catalog as Native,
    provider: adapter.name,
    read,
    // SAFETY: one function per catalog name, each taking that read's parameters.
    reads: reads as NativeReads<Native>,
  };
};
