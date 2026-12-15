// outbound.native: the vendor's own reads, by name. The catalog comes from the
// adapter; the request goes through the same engine as every other read, so
// it is throttled, retried and kept free of secrets like the rest.

import { requireCapability } from "../capabilities.ts";
import type { OperationOptions } from "../engine/engine.ts";
import { OutboundError } from "../errors.ts";
import type { NativeCatalog } from "../native.ts";
import type {
  NativeClient,
  NativeParams,
  NativeReads,
  NativeResult,
} from "./api.ts";
import { metaFor, perform } from "./core.ts";
import type { Core } from "./core.ts";
import { build, invalid, sendNative } from "./native-request.ts";
import type { Named } from "./native-request.ts";
import { walkNative } from "./native-walk.ts";

type Bound = (
  params?: NativeParams,
  options?: OperationOptions
) => Promise<NativeResult>;

export const makeNativeClient = <Native extends NativeCatalog>(
  core: Core
): NativeClient<Native> => {
  const { adapter } = core;
  // SAFETY: an adapter's catalog is a NativeCatalog; the default type only hides its names.
  const catalog = (adapter.native ?? {}) as NativeCatalog;

  // What a read and a walk check before anything else, with no request.
  const lookup = (name: string): Named => {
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

    return { name, read: entry };
  };

  // async, so a refusal rejects like every other failure.
  const read = async (
    name: string,
    params: NativeParams = {},
    options: OperationOptions = {}
  ): Promise<NativeResult> => {
    const named = lookup(name);
    const built = build(core, named, params);

    return await perform(core, `native.${name}`, options, async (state) => ({
      data: await sendNative(core, named, built, state),
      meta: metaFor(core, state, {
        complete: true,
        evidence: "exact",
        notes: built.notes,
      }),
    }));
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
    readAll: (name, params = {}, options = {}) =>
      walkNative(core, lookup(name), params, options),
    // SAFETY: one function per catalog name, each taking that read's parameters.
    reads: reads as NativeReads<Native>,
  };
};
