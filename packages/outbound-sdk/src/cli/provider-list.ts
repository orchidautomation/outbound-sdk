// The provider catalog the `providers` command prints.

import type { Json } from "../internal/json.ts";
import { providers } from "../providers/index.ts";

/** The provider catalog. Needs no adapter and no key. */
export const listProviders = (): Json =>
  providers.map((provider) => ({
    channels: [...provider.channels],
    envVars: provider.envVars.map((variable) => ({
      name: variable.name,
      required: variable.required,
    })),
    id: provider.id,
    maturity: provider.maturity,
    name: provider.name,
    note: provider.note,
  }));
