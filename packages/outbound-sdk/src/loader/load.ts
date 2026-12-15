// The loader's engine: builds an adapter from variables handed over by a
// `read` function. `fromEnv` hands it the process environment; the CLI hands
// it a lookup that also consults a private key file. No Node built-ins here,
// so it runs on Workers.
//
// With no provider named it behaves as `all`: someone who sets an Instantly
// and a HeyReach key gets both, behind one instance, without choosing.

import type { Adapter } from "../internal/adapter.ts";
import { readEnv } from "../internal/env.ts";
import { OutboundError } from "../internal/errors.ts";
import {
  leadFieldMapSchema,
  leadFieldsInvalid,
} from "../internal/lead-fields.ts";
import type { LeadFieldMap } from "../internal/lead-fields.ts";
import {
  LEAD_FIELDS_ENV,
  PROVIDER_ENV,
  providers,
} from "../providers/index.ts";

/** A variable's value, or `undefined` when it is unset or empty. */
export type ReadVariable = (name: string) => string | undefined;

interface LoadOptions {
  readonly leadFields: LeadFieldMap | undefined;
  readonly read: ReadVariable;
}

const LOADERS = new Map<string, (options: LoadOptions) => Promise<Adapter>>([
  [
    "instantly",
    async ({ leadFields, read }) => {
      const { instantly } = await import("../instantly/index.ts");

      return instantly({
        apiKey: read("INSTANTLY_API_KEY"),
        leadFields,
        workspaceId: read("INSTANTLY_WORKSPACE_ID"),
      });
    },
  ],
  [
    "smartlead",
    async ({ leadFields, read }) => {
      const { smartlead } = await import("../smartlead/index.ts");

      return smartlead({
        apiKey: read("SMARTLEAD_API_KEY"),
        leadFields,
        workspaceId: read("SMARTLEAD_WORKSPACE_ID"),
      });
    },
  ],
  [
    "heyreach",
    async ({ leadFields, read }) => {
      const { heyreach } = await import("../heyreach/index.ts");

      return heyreach({
        apiKey: read("HEYREACH_API_KEY"),
        leadFields,
        workspaceId: read("HEYREACH_WORKSPACE_ID"),
      });
    },
  ],
  [
    "emailbison",
    async ({ leadFields, read }) => {
      const { emailbison } = await import("../emailbison/index.ts");

      return emailbison({
        apiKey: read("EMAILBISON_API_KEY"),
        baseUrl: read("EMAILBISON_BASE_URL"),
        leadFields,
        workspaceId: read("EMAILBISON_WORKSPACE_ID"),
      });
    },
  ],
  [
    "memory",
    async () => {
      const { demoData, memory } = await import("../memory/index.ts");

      return memory({ data: demoData() });
    },
  ],
]);

/** The provider ids `fromEnv` can load. */
export const loadableProviders = (): string[] => [...LOADERS.keys()].toSorted();

/**
 * In place of a provider id: every provider whose key is set, behind one
 * instance. A key added to the environment adds its tool; no code changes.
 */
export const ALL_PROVIDERS = "all";

/**
 * The providers whose every required variable `read` finds, in catalog order.
 * A provider that needs no key, such as `memory`, is never among them.
 */
export const configuredIn = (read: ReadVariable): string[] =>
  providers
    .filter((provider) => {
      const required = provider.envVars.filter((variable) => variable.required);

      return (
        LOADERS.has(provider.id) &&
        required.length > 0 &&
        required.every((variable) => read(variable.name) !== undefined)
      );
    })
    .map((provider) => provider.id);

const keyNames = (): string[] =>
  providers.flatMap((provider) =>
    provider.envVars
      .filter((variable) => variable.required)
      .map((variable) => variable.name)
  );

/** `OUTBOUND_LEAD_FIELDS`, parsed and checked; `undefined` when unset. */
const envLeadFields = (): LeadFieldMap | undefined => {
  const text = readEnv(LEAD_FIELDS_ENV);

  if (text === undefined) {
    return undefined;
  }

  let parsed: unknown;

  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new OutboundError(
      "Invalid",
      `${LEAD_FIELDS_ENV} is not JSON. Set it like {"linkedinUrl":["linkedin_profile","linkedin_url"]}`,
      { cause: error }
    );
  }

  const checked = leadFieldMapSchema.safeParse(parsed);

  if (!checked.success) {
    throw leadFieldsInvalid(LEAD_FIELDS_ENV, checked.error);
  }

  return checked.data;
};

const loadEvery = async (
  named: boolean,
  options: LoadOptions
): Promise<Adapter> => {
  const adapters = await Promise.all(
    configuredIn(options.read).flatMap((id) => {
      const load = LOADERS.get(id);

      return load === undefined ? [] : [load(options)];
    })
  );

  const [only] = adapters;

  if (only === undefined) {
    throw new OutboundError(
      "Invalid",
      named
        ? `No provider key is set, so "${ALL_PROVIDERS}" has nothing to build. Set at least one of: ${keyNames().join(", ")}`
        : `No provider key is set. Set at least one of: ${keyNames().join(", ")}, or set ${PROVIDER_ENV} to one of: ${providers.map((provider) => provider.id).join(", ")}`
    );
  }

  if (adapters.length === 1) {
    return only;
  }

  const { combine } = await import("../combine/index.ts");

  return combine(adapters);
};

export interface LoadAdapterOptions {
  readonly provider?: string | undefined;
  readonly leadFields?: LeadFieldMap | undefined;
  /** Where each variable comes from. */
  readonly read: ReadVariable;
}

/**
 * Builds the adapter named by `provider`, else by `OUTBOUND_SDK_PROVIDER`,
 * taking each variable from `read`. `all` builds every provider whose key is
 * found: one adapter alone, or several combined. With no provider named, it
 * does the same as `all`.
 */
export const loadAdapter = async (
  options: LoadAdapterOptions
): Promise<Adapter> => {
  const { read } = options;
  const id = options.provider ?? read(PROVIDER_ENV);
  const load = { leadFields: options.leadFields ?? envLeadFields(), read };

  if (id === undefined || id === ALL_PROVIDERS) {
    return await loadEvery(id !== undefined, load);
  }

  const loader = LOADERS.get(id);

  if (loader === undefined) {
    throw new OutboundError(
      "Invalid",
      `Unknown provider "${id}". Known providers: ${loadableProviders().join(", ")}, or ${ALL_PROVIDERS}`
    );
  }

  return await loader(load);
};
