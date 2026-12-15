// The Outbound class: one instance wraps one adapter. The wrapper, not the
// adapter, owns capability gating, retries, throttling, hooks and plugins.

import type { Adapter } from "../adapter.ts";
import { resolveCapabilities } from "../capabilities.ts";
import type { Capabilities } from "../capabilities.ts";
import type { CountUnits } from "../count-units.ts";
import { credentialFingerprint } from "../credential.ts";
import { RequestEngine } from "../engine/engine.ts";
import type { LimitsSnapshot, OperationOptions } from "../engine/engine.ts";
import type { RateLimitStore } from "../engine/rate-store.ts";
import type { Runtime } from "../engine/runtime.ts";
import type {
  BlockEntry,
  LeadList,
  PlacementTest,
  CampaignSettings,
  SenderHealth,
  Tag,
  WebhookSubscription,
} from "../entities-account.ts";
import type {
  Campaign,
  Lead,
  Message,
  Reply,
  Sender,
  Workspace,
} from "../entities.ts";
import { OutboundError } from "../errors.ts";
import { resolveFields } from "../fields.ts";
import type { FieldCoverage } from "../fields.ts";
import { mergeHooks } from "../hooks.ts";
import type { OutboundHooks } from "../hooks.ts";
import type { NativeCatalog, NoNative } from "../native.ts";
import { plural } from "../plural.ts";
import { CAPPED } from "../request-cap.ts";
import type { CappedAccess } from "../request-cap.ts";
import type {
  CampaignFilters,
  CampaignHandle,
  Collection,
  Estimate,
  EstimateQuery,
  LeadFilters,
  LeadHandle,
  ListHandle,
  MessageFilters,
  NativeClient,
  OutboundApi,
  RawClient,
  ReadCollection,
  ReplyFilters,
  SenderFilters,
  SenderHandle,
  StatsResult,
  ThreadHandle,
  TopLevelStatsOptions,
  WebhookFilters,
} from "./api.ts";
import { makeCollection, makeReadCollection } from "./collections.ts";
import type { Core } from "./core.ts";
import {
  makeCampaignHandle,
  makeLeadHandle,
  makeListHandle,
  makeSenderHandle,
  makeThreadHandle,
} from "./handles.ts";
import { makeNativeClient } from "./native.ts";
import { dispatch } from "./operations.ts";
import {
  assertUniquePluginNames,
  composeOperations,
  installExtensions,
  narrowCapabilities,
  variantOf,
} from "./plugins.ts";
import type { OutboundPlugin } from "./plugins.ts";
import { makeRawClient } from "./raw.ts";
import {
  blocklistList,
  healthList,
  settingsList,
  listGet,
  listList,
  placementTestList,
  tagList,
  webhookGet,
  webhookList,
} from "./specs-account.ts";
import {
  campaignGet,
  campaignList,
  leadGet,
  leadList,
  messageList,
  replyList,
  senderGet,
  senderList,
  workspaceList,
} from "./specs.ts";
import { readStats } from "./stats.ts";

export interface OutboundOptions<
  Native extends NativeCatalog = NoNative,
> extends Omit<OperationOptions, "maxRequests"> {
  readonly adapter: Adapter<Native>;
  /**
   * The most vendor requests each SDK call may send, retries included. It is
   * not a total for the instance: for that, use `budget({ maxRequests })`.
   * A `maxRequests` on one call replaces it for that call.
   */
  readonly maxRequestsPerCall?: number | undefined;
  /**
   * @deprecated Use `maxRequestsPerCall`. On `createOutbound` this caps each
   * call, not the whole run. It keeps working, with a warning, until a later
   * minor version removes it.
   */
  readonly maxRequests?: number | undefined;
  /** `plugins[0]` is the outermost layer. */
  readonly plugins?: readonly OutboundPlugin[] | undefined;
  readonly hooks?: OutboundHooks | undefined;
  /** Where rate budgets are counted. Defaults to this process's memory. */
  readonly rateLimitStore?: RateLimitStore | undefined;
  /** The fraction of each vendor's published limit to use. Defaults to 0.5. */
  readonly share?: number | undefined;
  /** Lets `raw` send requests that are not reads. Off by default. */
  readonly allowWrites?: boolean | undefined;
  /** A replacement for the global `fetch`. */
  readonly fetch?: typeof fetch | undefined;
  /** Replaces the clock, timers and randomness. Meant for tests. */
  readonly runtime?: Partial<Runtime> | undefined;
}

let warnedMaxRequests = false;

// Plugins can use the same injectable clock as the request engine without
// adding a clock method to the public Outbound API.
const engines = new WeakMap<OutboundApi, RequestEngine>();

export const outboundNow = (outbound: OutboundApi): number =>
  engines.get(outbound)?.now() ?? Date.now();

/** `maxRequestsPerCall`, or the deprecated `maxRequests` with a warning, once per process. */
const perCallCap = (options: OutboundOptions): number | undefined => {
  if (options.maxRequests === undefined) {
    return options.maxRequestsPerCall;
  }

  if (options.maxRequestsPerCall !== undefined) {
    throw new OutboundError(
      "Invalid",
      "Set maxRequestsPerCall or maxRequests on createOutbound, not both. maxRequests is the old name."
    );
  }

  if (!warnedMaxRequests) {
    warnedMaxRequests = true;
    // oxlint-disable-next-line no-console -- a deprecation must reach the developer, and the SDK has no logger.
    console.warn(
      "outbound-sdk: maxRequests on createOutbound is deprecated. Rename it to maxRequestsPerCall: it caps each call, not the whole run. For a total, use budget({ maxRequests })."
    );
  }

  return options.maxRequests;
};

const engineFor = (options: OutboundOptions): RequestEngine =>
  new RequestEngine({
    defaults: {
      deadline: options.deadline,
      maxRequests: perCallCap(options),
      retries: options.retries,
      signal: options.signal,
      timeout: options.timeout,
    },
    hooks: mergeHooks([
      options.hooks,
      ...(options.plugins ?? []).map((plugin) => plugin.hooks),
    ]),
    runtime:
      options.fetch === undefined
        ? options.runtime
        : { ...options.runtime, fetch: options.fetch },
    share: options.share,
    store: options.rateLimitStore,
  });

export class Outbound<
  Native extends NativeCatalog = NoNative,
> implements OutboundApi {
  readonly #core: Core;
  readonly #options: OutboundOptions;
  readonly #plugins: readonly OutboundPlugin[];
  // Innermost layers a shared request cap adds; never listed in `plugins`.
  readonly #layers: readonly OutboundPlugin[];
  readonly campaigns: Collection<Campaign, CampaignFilters>;
  readonly senders: Collection<Sender, SenderFilters>;
  readonly senderHealth: ReadCollection<SenderHealth, SenderFilters>;
  readonly campaignSettings: ReadCollection<
    CampaignSettings,
    Record<never, never>
  >;
  readonly leads: Collection<Lead, LeadFilters>;
  readonly messages: ReadCollection<Message, MessageFilters>;
  readonly replies: ReadCollection<Reply, ReplyFilters>;
  readonly workspaces: ReadCollection<Workspace, Record<never, never>>;
  readonly lists: Collection<LeadList, Record<never, never>>;
  readonly blocklist: ReadCollection<BlockEntry, Record<never, never>>;
  readonly tags: ReadCollection<Tag, Record<never, never>>;
  readonly placementTests: ReadCollection<PlacementTest, Record<never, never>>;
  readonly webhooks: Collection<WebhookSubscription, WebhookFilters>;
  readonly raw: RawClient;
  readonly native: NativeClient<Native>;

  constructor(
    options: OutboundOptions<Native>,
    engine: RequestEngine = engineFor(options),
    layers: readonly OutboundPlugin[] = []
  ) {
    const { adapter } = options;
    const plugins = options.plugins ?? [];
    assertUniquePluginNames(plugins);
    const declared = resolveCapabilities(adapter.capabilities);
    const narrowed = narrowCapabilities(declared, plugins);
    const all = [...plugins, ...layers];

    // The notes travel on the output, so a plugin that stores the output,
    // such as cache or failover, replays them with it.
    const run = composeOperations(all, async (operation, info) => {
      const notes: string[] = [];

      const output = await dispatch(
        {
          adapter,
          capabilities: declared,
          ctx: engine.contextFor(adapter, info.state, notes),
        },
        operation
      );

      return notes.length === 0 ? output : { ...output, notes };
    });

    this.#options = options;
    this.#plugins = plugins;
    this.#layers = layers;
    this.#core = {
      adapter,
      allowWrites: options.allowWrites ?? false,
      credential: credentialFingerprint(adapter.secrets, adapter.accountScope),
      engine,
      gate: { ...narrowed, provider: adapter.name },
      onCall: (info) => {
        for (const plugin of all) {
          plugin.onCall?.(info);
        }
      },
      run,
      variant: variantOf(all),
    };
    engines.set(this, engine);
    this.campaigns = makeCollection(
      this.#core,
      campaignList(this.#core),
      campaignGet()
    );
    this.senders = makeCollection(
      this.#core,
      senderList(this.#core),
      senderGet(this.#core)
    );
    this.senderHealth = makeReadCollection(this.#core, healthList(this.#core));
    this.campaignSettings = makeReadCollection(
      this.#core,
      settingsList(this.#core)
    );
    this.leads = makeCollection(
      this.#core,
      leadList(this.#core),
      leadGet(this.#core)
    );
    this.messages = makeReadCollection(this.#core, messageList(this.#core));
    this.replies = makeReadCollection(this.#core, replyList(this.#core));
    this.workspaces = makeReadCollection(this.#core, workspaceList(this.#core));
    this.lists = makeCollection(
      this.#core,
      listList(this.#core),
      listGet(this.#core)
    );
    this.blocklist = makeReadCollection(this.#core, blocklistList(this.#core));
    this.tags = makeReadCollection(this.#core, tagList(this.#core));
    this.placementTests = makeReadCollection(
      this.#core,
      placementTestList(this.#core)
    );
    this.webhooks = makeCollection(
      this.#core,
      webhookList(this.#core),
      webhookGet(this.#core)
    );
    this.raw = makeRawClient(
      this.#core,
      // Asked as if the adapter had native reads: a plugin that would turn
      // them off must stop raw on an adapter that has none, too.
      narrowCapabilities({ ...declared, native: true }, plugins).narrowedBy.get(
        "native"
      )
    );
    this.native = makeNativeClient<Native>(this.#core);
  }

  get provider(): string {
    return this.#core.adapter.name;
  }

  get workspaceId(): string {
    return this.#core.adapter.workspaceId;
  }

  get credential(): string | undefined {
    return this.#core.credential;
  }

  get capabilities(): Capabilities {
    return { ...this.#core.gate.capabilities };
  }

  get maturity(): Adapter["maturity"] {
    return this.#core.adapter.maturity;
  }

  get caveats(): readonly string[] {
    return this.#core.adapter.caveats ?? [];
  }

  get fields(): FieldCoverage {
    const { adapter } = this.#core;

    return adapter.fieldCoverage ?? resolveFields(adapter.fields);
  }

  get countUnits(): Readonly<Record<string, CountUnits | null>> {
    const { adapter } = this.#core;

    return Object.fromEntries(
      (adapter.members ?? [adapter]).map((member) => [
        member.name,
        member.countUnits ?? null,
      ])
    );
  }

  /** The plugins on this instance, outermost first. */
  get plugins(): readonly OutboundPlugin[] {
    return this.#plugins;
  }

  campaign(id: string): CampaignHandle {
    return makeCampaignHandle(this.#core, id);
  }

  sender(id: string): SenderHandle {
    return makeSenderHandle(this.#core, id);
  }

  lead(id: string): LeadHandle {
    return makeLeadHandle(this.#core, id);
  }

  list(id: string): ListHandle {
    return makeListHandle(this.#core, id);
  }

  thread(id: string): ThreadHandle {
    return makeThreadHandle(this.#core, id);
  }

  /**
   * The same instance scoped to one client or workspace. It keeps the
   * plugins and what they add, so `outbound.workspace(id).insights` works.
   */
  workspace(id: string): this {
    const { adapter, engine } = this.#core;

    if (adapter.members === undefined && adapter.workspaceId === id) {
      return this;
    }

    const member = adapter.scope?.(id);

    if (member === undefined) {
      throw new OutboundError(
        "NotFound",
        `Workspace ${id} is not on this instance`,
        {
          provider: adapter.name,
        }
      );
    }

    const scoped = new Outbound(
      { ...this.#options, adapter: member },
      engine,
      this.#layers
    );

    installExtensions(scoped, this.#plugins);

    // SAFETY: the scoped instance has this one's class, options and plugins, and so everything they add.
    return scoped as this;
  }

  /** For a cap shared across calls, as insights and tools use. Not public. */
  get [CAPPED](): CappedAccess {
    return {
      costs: this.#core.adapter.costs,
      guarded: (layer) => {
        const copy = new Outbound(this.#options, this.#core.engine, [
          ...this.#layers,
          layer,
        ]);

        installExtensions(copy, this.#plugins);

        return copy;
      },
    };
  }

  stats(options?: TopLevelStatsOptions): Promise<StatsResult> {
    return readStats(this.#core, options);
  }

  limits(): Promise<LimitsSnapshot[]> {
    const { adapter, engine } = this.#core;

    return Promise.all(
      (adapter.members ?? [adapter]).map((member) => engine.limits(member))
    );
  }

  estimate(query: EstimateQuery): Estimate {
    const cost = this.#core.adapter.costs?.[query.action];

    if (cost === undefined) {
      return {
        basis: `${this.provider} declares no cost for ${query.action}`,
        requests: null,
      };
    }

    const pageSize = query.limit ?? cost.pageSize;

    if (query.records === undefined || pageSize === undefined) {
      return {
        basis: `${plural(cost.perPage, "request")} per page`,
        requests: null,
      };
    }

    const pages = Math.max(1, Math.ceil(query.records / pageSize));

    const requests =
      pages * cost.perPage + query.records * (cost.perRecord ?? 0);

    return {
      basis: `${plural(pages, "page")} of ${pageSize} at ${plural(cost.perPage, "request")} each, plus ${cost.perRecord ?? 0} per record`,
      requests,
    };
  }
}
