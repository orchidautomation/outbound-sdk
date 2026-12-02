// The plugins a CLI command runs with: those a config file lists, and those
// the flags ask for. `outbound mcp` hands records to a model, so it masks
// personal fields unless told not to.

import path from "node:path";
import { pathToFileURL } from "node:url";

import type { Adapter } from "../internal/adapter.ts";
import type { RateLimitStore } from "../internal/engine/rate-store.ts";
import { OutboundError } from "../internal/errors.ts";
import {
  leadFieldMapSchema,
  leadFieldsInvalid,
} from "../internal/lead-fields.ts";
import type { LeadFieldMap } from "../internal/lead-fields.ts";
import type { OutboundPlugin } from "../internal/outbound/plugins.ts";
import { adapterFromConfig } from "../loader/adapter-config.ts";
import { didYouMean } from "./suggest.ts";

/** What a file passed to `--config` exports as its default. */
export interface CliConfig {
  /** One adapter for every command, instead of choosing one from the environment. */
  readonly adapter?: Adapter | undefined;
  /** Adapters to combine for every command, instead of choosing from the environment. */
  readonly adapters?: readonly Adapter[] | undefined;
  /** Plugins for the instance, outermost first, as in `createOutbound`. */
  readonly plugins?: readonly OutboundPlugin[] | undefined;
  /**
   * Where the rate budget is counted, as in `createOutbound`. A vendor's
   * limit covers the whole workspace, so two terminals, or the CLI and an
   * MCP server, on one key slow each other down unless they share a store
   * such as `redisRateLimitStore()`. Defaults to this process alone.
   */
  readonly rateLimitStore?: RateLimitStore | undefined;
  /**
   * Custom fields to read a lead field from where the vendor's own is empty,
   * for every tool, as each adapter's `leadFields` option takes them. An
   * Instantly account that keeps LinkedIn profiles in a custom field links
   * to HeyReach through `{ linkedinUrl: ["linkedin_profile", "linkedin_url"] }`.
   * Overrides `OUTBOUND_LEAD_FIELDS`.
   */
  readonly leadFields?: LeadFieldMap | undefined;
}

/** Returns the config unchanged. It exists so an editor can check its shape. */
export const defineConfig = (config: CliConfig): CliConfig => config;

export interface PluginFlags {
  readonly config?: string | undefined;
  readonly redact?: boolean | undefined;
  readonly "no-redact"?: boolean | undefined;
  readonly "max-requests"?: string | undefined;
  readonly cache?: string | undefined;
}

const isPlugin = (value: unknown): value is OutboundPlugin =>
  typeof value === "object" &&
  value !== null &&
  "name" in value &&
  typeof value.name === "string";

interface ConfigModule {
  readonly default: {
    readonly adapter?: unknown;
    readonly adapters?: unknown;
    readonly leadFields?: unknown;
    readonly plugins?: unknown;
    readonly rateLimitStore?: unknown;
  };
}

/** Every key a config file may export, as `CliConfig` lists them. */
const CONFIG_KEYS: readonly string[] = [
  "adapter",
  "adapters",
  "leadFields",
  "plugins",
  "rateLimitStore",
];

const hasDefault = (value: unknown): value is { readonly default: unknown } =>
  typeof value === "object" && value !== null && "default" in value;

const isConfigModule = (value: {
  readonly default: unknown;
}): value is ConfigModule =>
  typeof value.default === "object" &&
  value.default !== null &&
  !Array.isArray(value.default);

const kindOf = (value: { readonly default: unknown }): string => {
  if (value.default === null) {
    return "null";
  }

  // oxlint-disable-next-line anti-slop/no-runtime-typeof -- only names the wrong kind of default export in the message
  return Array.isArray(value.default) ? "a list" : `a ${typeof value.default}`;
};

const isPluginList = (value: unknown): value is readonly OutboundPlugin[] =>
  Array.isArray(value) && value.every(isPlugin);

const isStore = (value: unknown): value is RateLimitStore =>
  typeof value === "object" &&
  value !== null &&
  "reserve" in value &&
  typeof value.reserve === "function" &&
  "pause" in value &&
  typeof value.pause === "function" &&
  "usage" in value &&
  typeof value.usage === "function";

interface LoadedConfig {
  readonly adapter: Adapter | undefined;
  readonly leadFields: LeadFieldMap | undefined;
  readonly plugins: readonly OutboundPlugin[];
  readonly rateLimitStore: RateLimitStore | undefined;
}

const loadConfig = async (file: string): Promise<LoadedConfig> => {
  let loaded: unknown;

  try {
    loaded = await import(pathToFileURL(path.resolve(file)).href);
  } catch (error) {
    throw new OutboundError(
      "Invalid",
      `Could not load the config file ${file}: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error }
    );
  }

  if (!hasDefault(loaded)) {
    throw new OutboundError(
      "Invalid",
      `The config file ${file} has no default export. Export defineConfig({ plugins: [...] })`
    );
  }

  if (!isConfigModule(loaded)) {
    throw new OutboundError(
      "Invalid",
      `The default export of the config file ${file} must be an object, not ${kindOf(loaded)}. Export defineConfig({ plugins: [...] })`
    );
  }

  // A key the CLI does not read is refused, since ignoring a misspelt
  // `plugin` would run with no plugins, redact included, and print what it
  // should have masked.
  const stray = Object.keys(loaded.default).find(
    (key) => !CONFIG_KEYS.includes(key)
  );

  if (stray !== undefined) {
    throw new OutboundError(
      "Invalid",
      `${stray} is not a config key in ${file}.${didYouMean(stray, CONFIG_KEYS)} A config takes ${CONFIG_KEYS.join(", ")}`
    );
  }

  const adapter = adapterFromConfig(file, loaded.default);

  const plugins = loaded.default.plugins ?? [];

  if (!isPluginList(plugins)) {
    throw new OutboundError(
      "Invalid",
      `The config file ${file} must export plugins as a list of plugins, such as [redact(), cache({ ttl: 300 })]`
    );
  }

  const { rateLimitStore } = loaded.default;

  if (rateLimitStore !== undefined && !isStore(rateLimitStore)) {
    throw new OutboundError(
      "Invalid",
      `The config file ${file} must export rateLimitStore with reserve, pause and usage methods, such as redisRateLimitStore({ evaluate })`
    );
  }

  const leadFields =
    loaded.default.leadFields === undefined
      ? undefined
      : leadFieldMapSchema.safeParse(loaded.default.leadFields);

  if (leadFields?.success === false) {
    throw leadFieldsInvalid(
      `The config file ${file}'s leadFields`,
      leadFields.error
    );
  }

  return { adapter, leadFields: leadFields?.data, plugins, rateLimitStore };
};

const positiveInteger = (flag: string, value: string): number => {
  const parsed = Number(value);

  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new OutboundError(
      "Invalid",
      `--${flag} takes a positive whole number, not "${value}"`
    );
  }

  return parsed;
};

const wantsRedact = (
  flags: PluginFlags,
  fromConfig: boolean,
  mcp: boolean
): boolean => {
  if (flags["no-redact"] === true) {
    if (flags.redact === true) {
      throw new OutboundError(
        "Invalid",
        "--redact and --no-redact cannot both be set"
      );
    }

    if (fromConfig) {
      throw new OutboundError(
        "Invalid",
        "--no-redact conflicts with redact() in the config file. Remove one of them"
      );
    }

    return false;
  }

  // A redact() in the config file wins, with its own options.
  return !fromConfig && (flags.redact === true || mcp);
};

/** What a cap message tells a CLI user to raise. */
export const capSetting = (mcp: boolean): string =>
  mcp ? "--max-requests on outbound mcp" : "--max-requests";

/**
 * The cap an insight runs under from the CLI: `--max-requests` when set,
 * which replaces the insight's default cap as `budget()` caps the whole
 * command, and messages that name the flag.
 */
export interface InsightCaps {
  readonly maxRequests: number | undefined;
  readonly capSetting: string;
}

export const insightCaps = (flags: PluginFlags, mcp: boolean): InsightCaps => ({
  capSetting: capSetting(mcp),
  maxRequests:
    flags["max-requests"] === undefined
      ? undefined
      : positiveInteger("max-requests", flags["max-requests"]),
});

/** The same caps, as `insightTools` takes them. */
export interface InsightToolCaps {
  readonly capSetting: string;
  readonly maxRequestsPerToolCall: number | undefined;
}

export const insightToolCaps = (
  flags: PluginFlags,
  mcp: boolean
): InsightToolCaps => {
  const caps = insightCaps(flags, mcp);

  return {
    capSetting: caps.capSetting,
    maxRequestsPerToolCall: caps.maxRequests,
  };
};

/**
 * The plugins for one command, outermost first: redact, then the config
 * file's plugins, then cache, then budget, then identity, next to the
 * request engine, and the config file's rate limit store and lead fields.
 * `mcp` turns redact on unless `--no-redact` is set. `note` gets a line for
 * stderr when a flag will not do what its name suggests.
 */
export const setupFor = async (
  flags: PluginFlags,
  mcp: boolean,
  note: (text: string) => void
): Promise<{
  adapter: Adapter | undefined;
  leadFields: LeadFieldMap | undefined;
  plugins: OutboundPlugin[];
  rateLimitStore: RateLimitStore | undefined;
}> => {
  const loaded =
    flags.config === undefined
      ? {
          adapter: undefined,
          leadFields: undefined,
          plugins: [],
          rateLimitStore: undefined,
        }
      : await loadConfig(flags.config);

  const configured = loaded.plugins;

  const fromConfig = configured.some((plugin) => plugin.name === "redact");
  const plugins: OutboundPlugin[] = [];

  // Each plugin is loaded only when asked for, so other commands do not pay
  // for it. redact reads OUTBOUND_REDACT_KEY itself, here and in a config file.
  if (wantsRedact(flags, fromConfig, mcp)) {
    const { redact } = await import("../redact/index.ts");
    plugins.push(redact());
  }

  plugins.push(...configured);

  if (flags.cache !== undefined) {
    const ttl = positiveInteger("cache", flags.cache);
    const { cache } = await import("../cache/index.ts");
    plugins.push(cache({ ttl }));

    if (!mcp) {
      // The cache lives in memory, and a one-shot command ends after one answer.
      note(
        "--cache lasts one process, so the next run reads from the vendor again. It helps outbound mcp; to persist, list cache({ ttl, store }) in a --config file."
      );
    }
  }

  if (flags["max-requests"] !== undefined) {
    const maxRequests = positiveInteger("max-requests", flags["max-requests"]);
    const { budget } = await import("../budget/index.ts");
    // A run is reset before each MCP tool call, so this caps one tool call.
    // Outside the MCP server a command is one run.
    plugins.push(budget({ maxRequests, per: "run", setting: capSetting(mcp) }));
  }

  // identity links one person's records across tools, for `outbound person`
  // and cross_channel_lead. It sits inside redact, which masks the keys it adds.
  if (!plugins.some((plugin) => plugin.name === "identity")) {
    const { identity } = await import("../identity/index.ts");
    plugins.push(identity());
  }

  return {
    adapter: loaded.adapter,
    leadFields: loaded.leadFields,
    plugins,
    rateLimitStore: loaded.rateLimitStore,
  };
};
