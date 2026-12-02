// Plugins compose as an ordered onion: plugins[0] is the outermost layer.
// A plugin can wrap operations, narrow what the instance advertises, add
// namespaced methods and rewrite webhook events. It can never widen what the
// adapter declared.

import type { Adapter } from "../adapter.ts";
import { CAPABILITY_KEYS, intersectCapabilities } from "../capabilities.ts";
import type { Capabilities, CapabilityKey } from "../capabilities.ts";
import type { CallState } from "../engine/request.ts";
import type { OutboundEvent } from "../entities.ts";
import { OutboundError } from "../errors.ts";
import type { OutboundHooks } from "../hooks.ts";
import type { OutboundApi } from "./api.ts";
import type {
  Operation,
  OperationOutput,
  OutboundRecord,
} from "./operations.ts";

export interface OperationInfo {
  readonly provider: string;
  readonly workspaceId: string;
  /**
   * A non-secret fingerprint of the credential behind the adapter, `undefined`
   * when it holds none. Stores key on it so two accounts that share a
   * workspace label never share an entry.
   */
  readonly credential: string | undefined;
  /**
   * What the plugins on this instance change in an answer, from their
   * `keyScope`. Stores key on it so an entry masked one way is never served
   * to an instance that masks another. `undefined` when no plugin declares one.
   */
  readonly variant: string | undefined;
  readonly adapter: Adapter;
  /** What the call has used so far. Plugins may read it and may add to it. */
  readonly state: CallState;
  /**
   * The client a record belongs to. `clients()` sets it before it passes an
   * operation inward, so a layer inside it, which sees records not yet tagged,
   * can still name their client. `undefined` where no such layer is outside.
   */
  clientOf?: ((record: OutboundRecord) => Promise<string>) | undefined;
}

export type NextOperation = (operation: Operation) => Promise<OperationOutput>;

export interface OutboundPlugin<Extension = unknown> {
  /** Names the plugin in errors and diagnostics. */
  readonly name: string;
  /**
   * A non-secret string that says what this plugin changes in an answer, for
   * example what it masks. A store plugin mixes every plugin's scope into its
   * keys, so instances that change answers differently keep separate entries.
   */
  readonly keyScope?: string | undefined;
  /** Intercepts an operation. Call `next` to continue inward. */
  readonly wrap?: (
    operation: Operation,
    next: NextOperation,
    info: OperationInfo
  ) => Promise<OperationOutput>;
  /** Configures each new call state before any operation or raw/native request runs. */
  readonly onCall?: ((info: OperationInfo) => void) | undefined;
  /** Returns the capabilities to advertise. Anything it widens is ignored. */
  readonly capabilities?: (capabilities: Capabilities) => Capabilities;
  /** Adds methods to the instance. A name that already exists is an error. */
  readonly extend?: (outbound: OutboundApi) => Extension;
  /** Observes calls and HTTP requests, alongside the instance's own hooks. */
  readonly hooks?: OutboundHooks | undefined;
  /** Rewrites a webhook event, or returns `null` to drop it. */
  readonly event?: (event: OutboundEvent) => OutboundEvent | null;
}

export interface NarrowedCapabilities {
  readonly capabilities: Capabilities;
  readonly narrowedBy: ReadonlyMap<CapabilityKey, string>;
}

/** Applies each plugin's `capabilities` hook, recording who turned what off. */
export const narrowCapabilities = (
  declared: Capabilities,
  plugins: readonly OutboundPlugin[]
): NarrowedCapabilities => {
  const narrowedBy = new Map<CapabilityKey, string>();
  let current = declared;

  for (const plugin of plugins) {
    if (plugin.capabilities !== undefined) {
      // Intersecting with the input means a plugin can only take away.
      const next = intersectCapabilities(
        current,
        plugin.capabilities({ ...current })
      );

      for (const key of CAPABILITY_KEYS) {
        if (next[key] === false && current[key] !== false) {
          narrowedBy.set(key, plugin.name);
        }
      }

      current = next;
    }
  }

  return { capabilities: current, narrowedBy };
};

/** Folds the plugins' `wrap` functions around the innermost step. */
export const composeOperations = (
  plugins: readonly OutboundPlugin[],
  innermost: (
    operation: Operation,
    info: OperationInfo
  ) => Promise<OperationOutput>
): ((
  operation: Operation,
  info: OperationInfo
) => Promise<OperationOutput>) => {
  const wraps = plugins.flatMap((plugin) =>
    plugin.wrap === undefined ? [] : [plugin.wrap]
  );

  return (operation, info) => {
    const run = (
      index: number,
      current: Operation
    ): Promise<OperationOutput> => {
      const wrap = wraps[index];

      return wrap === undefined
        ? innermost(current, info)
        : wrap(current, (inner) => run(index + 1, inner), info);
    };

    return run(0, operation);
  };
};

/** What the plugins change in an answer, in order, or `undefined` when none says. */
export const variantOf = (
  plugins: readonly OutboundPlugin[]
): string | undefined => {
  const scopes = plugins.flatMap((plugin) =>
    plugin.keyScope === undefined ? [] : [`${plugin.name}=${plugin.keyScope}`]
  );

  return scopes.length === 0 ? undefined : scopes.join(";");
};

export const assertUniquePluginNames = (
  plugins: readonly OutboundPlugin[]
): void => {
  const seen = new Set<string>();

  for (const plugin of plugins) {
    if (seen.has(plugin.name)) {
      throw new OutboundError(
        "Invalid",
        `The ${plugin.name} plugin is listed twice`
      );
    }

    seen.add(plugin.name);
  }
};

const isExtension = (value: unknown): value is object =>
  typeof value === "object" && value !== null;

/** Defines on the instance what each plugin's `extend` returns. */
export const installExtensions = (
  outbound: OutboundApi,
  plugins: readonly OutboundPlugin[]
): void => {
  for (const plugin of plugins) {
    const extension = plugin.extend?.(outbound);

    for (const [name, value] of Object.entries(
      isExtension(extension) ? extension : {}
    )) {
      if (name in outbound) {
        throw new OutboundError(
          "Invalid",
          `The ${plugin.name} plugin adds "${name}", which already exists on the instance`
        );
      }

      Object.defineProperty(outbound, name, { enumerable: true, value });
    }
  }
};
