// Which adapter a CLI run uses, and the check that --provider and a config
// file's adapter don't both pick one.

import path from "node:path";

import type { Adapter } from "../internal/adapter.ts";
import { readEnv } from "../internal/env.ts";
import { OutboundError } from "../internal/errors.ts";
import type { LeadFieldMap } from "../internal/lead-fields.ts";
import { loadAdapter } from "../loader/load.ts";
import { PROVIDER_ENV } from "../providers/index.ts";
import type { KeyLookup } from "./key-file.ts";

const checkConfiguredAdapterSelection = (
  configuredAdapter: Adapter | undefined,
  flags: {
    readonly config?: string | undefined;
    readonly provider?: string | undefined;
  },
  note: (text: string) => void
): void => {
  if (configuredAdapter === undefined) {
    return;
  }

  const file = path.basename(flags.config ?? "outbound.config");

  if (flags.provider !== undefined) {
    throw new OutboundError(
      "Invalid",
      `--provider cannot be combined with a config that sets adapter or adapters (${file}); remove one of them`
    );
  }

  if (readEnv(PROVIDER_ENV) !== undefined) {
    note(
      `${PROVIDER_ENV} is ignored because the config file ${file} sets adapter or adapters.`
    );
  }
};

/**
 * The adapter a run reads: a test's, then the config file's, then the one
 * the environment and the key file describe.
 */
export const chooseAdapter = async (
  injected: Adapter | undefined,
  configuredAdapter: Adapter | undefined,
  flags: {
    readonly config?: string | undefined;
    readonly provider?: string | undefined;
  },
  leadFields: LeadFieldMap | undefined,
  keys: KeyLookup,
  note: (text: string) => void
): Promise<Adapter> => {
  checkConfiguredAdapterSelection(configuredAdapter, flags, note);

  return (
    injected ??
    configuredAdapter ??
    (await loadAdapter({
      leadFields,
      provider: flags.provider,
      read: keys.read,
    }))
  );
};
