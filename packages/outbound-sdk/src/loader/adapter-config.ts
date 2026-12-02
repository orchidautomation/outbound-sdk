import { combine } from "../combine/index.ts";
import type { Adapter } from "../internal/adapter.ts";
import { OutboundError } from "../internal/errors.ts";

interface AdapterCandidate {
  readonly name?: unknown;
  readonly workspaceId?: unknown;
  readonly maturity?: unknown;
  readonly secrets?: unknown;
  readonly limits?: unknown;
  readonly raw?: unknown;
  readonly mapError?: unknown;
  readonly listCampaigns?: unknown;
  readonly getCampaign?: unknown;
}

const isObject = (value: unknown): value is AdapterCandidate =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isAdapter = (value: unknown): value is Adapter => {
  if (!isObject(value)) {
    return false;
  }

  return (
    typeof value.name === "string" &&
    typeof value.workspaceId === "string" &&
    (value.maturity === "unverified" ||
      value.maturity === "beta" ||
      value.maturity === "stable") &&
    Array.isArray(value.secrets) &&
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- Imported adapter objects must contain string secrets for error redaction.
    value.secrets.every((secret) => typeof secret === "string") &&
    isObject(value.limits) &&
    isObject(value.raw) &&
    typeof value.mapError === "function" &&
    typeof value.listCampaigns === "function" &&
    typeof value.getCampaign === "function"
  );
};

const isAdapterList = (value: unknown): value is readonly Adapter[] =>
  Array.isArray(value) && value.every(isAdapter);

interface ConfiguredAdapterKeys {
  readonly adapter?: unknown;
  readonly adapters?: unknown;
}

/** Select and validate the adapter keys a config file exports. */
export const adapterFromConfig = (
  file: string,
  config: ConfiguredAdapterKeys
): Adapter | undefined => {
  if (Object.hasOwn(config, "adapter") && Object.hasOwn(config, "adapters")) {
    throw new OutboundError(
      "Invalid",
      `The config file ${file} cannot export both adapter and adapters. Choose one`
    );
  }

  const { adapter: configuredAdapter, adapters: configuredAdapters } = config;

  if (configuredAdapter !== undefined) {
    // oxlint-disable-next-line anti-slop/no-known-value-widening -- The imported value must be checked by the adapter shape guard.
    if (!isAdapter(configuredAdapter)) {
      throw new OutboundError(
        "Invalid",
        `The config file ${file} must export adapter as an adapter, such as instantly({ apiKey })`
      );
    }

    return configuredAdapter;
  }

  if (configuredAdapters === undefined) {
    return undefined;
  }

  // oxlint-disable-next-line anti-slop/no-known-value-widening -- The imported list must be checked by the adapter shape guard.
  if (!isAdapterList(configuredAdapters)) {
    throw new OutboundError(
      "Invalid",
      `The config file ${file} must export adapters as a list of adapters, such as [instantly({ apiKey }), heyreach({ apiKey })]`
    );
  }

  return combine(configuredAdapters);
};
