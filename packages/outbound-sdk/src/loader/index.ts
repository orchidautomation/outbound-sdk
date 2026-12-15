// outbound-sdk/loader: picks the adapter from the environment, so the same
// code runs against any vendor. Each adapter is imported only when chosen.
//
// With no provider named it behaves as `all`: someone who sets an Instantly
// and a HeyReach key gets both, behind one instance, without choosing.

import type { Adapter } from "../internal/adapter.ts";
import { readEnv } from "../internal/env.ts";
import type { LeadFieldMap } from "../internal/lead-fields.ts";
import { configuredIn, loadAdapter } from "./load.ts";

export { ALL_PROVIDERS, loadableProviders } from "./load.ts";

export interface FromEnvOptions {
  /** Overrides `OUTBOUND_SDK_PROVIDER`. A provider id, or `all`, which is also the default. */
  readonly provider?: string | undefined;
  /**
   * Every adapter's `leadFields`: the custom fields to read a lead field
   * from where the vendor's own is empty. Overrides `OUTBOUND_LEAD_FIELDS`.
   */
  readonly leadFields?: LeadFieldMap | undefined;
}

/**
 * The providers whose every required variable is set, in catalog order. A
 * provider that needs no key, such as `memory`, is never among them.
 */
export const configuredProviders = (): string[] => configuredIn(readEnv);

/**
 * Builds the adapter named by `OUTBOUND_SDK_PROVIDER`, reading its key from
 * that adapter's own environment variables. `all` builds every provider whose
 * key is set: one adapter alone, or several combined. With no provider named,
 * it does the same as `all`.
 */
export const fromEnv = async (options: FromEnvOptions = {}): Promise<Adapter> =>
  await loadAdapter({ ...options, read: readEnv });
