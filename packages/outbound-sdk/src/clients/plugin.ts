// outbound-sdk/clients: which key, workspace or campaign belongs to which
// client. A key and a client do not always match one-to-one: one key can
// cover several clients as campaigns, and one client can span several keys.
//
// By default one workspace is one client. With rules, the first rule that
// matches decides; anything matching no rule is `unassigned`, never placed
// in a client by guesswork.

import { z } from "zod";

import { mapConcurrent } from "../internal/concurrency.ts";
import type { OperationOptions } from "../internal/engine/engine.ts";
import type { Campaign } from "../internal/entities.ts";
import { OutboundError } from "../internal/errors.ts";
import type { LocalTimezone, TimezoneValue } from "../internal/local-day.ts";
import { emptyCounts, sumMeasured } from "../internal/metrics.ts";
import type { MetricCounts } from "../internal/metrics.ts";
import type { OutboundApi } from "../internal/outbound/api.ts";
import type { OutboundRecord } from "../internal/outbound/operations.ts";
import { outboundNow } from "../internal/outbound/outbound.ts";
import type { OutboundPlugin } from "../internal/outbound/plugins.ts";
import { parseRef } from "../internal/ref.ts";
import { partialClientStats } from "./partial.ts";
import type { PartialClientStatsRead } from "./partial.ts";
import { resolveClientTimezones } from "./timezones.ts";

export type { ClientStatsFailure } from "./partial.ts";

export const UNASSIGNED = "unassigned";

export interface ClientRule {
  /** The client this rule assigns to. */
  readonly client: string;
  readonly provider?: string | undefined;
  readonly workspaceId?: string | undefined;
  /** Campaigns carrying this tag. */
  readonly campaignTag?: string | undefined;
  /** Campaigns by ref or by the vendor's own id. */
  readonly campaignIds?: readonly string[] | undefined;
  /** Campaigns whose name matches. The `g` and `y` flags make no difference. */
  readonly campaignName?: RegExp | undefined;
}

export interface ClientsOptions {
  readonly rules?: readonly ClientRule[] | undefined;
  /** One IANA timezone or whole-minute UTC offset for each client named by a rule. */
  readonly timezones?: Readonly<Record<string, TimezoneValue>> | undefined;
}

export interface ClientStats {
  readonly client: string;
  /** How many campaigns were added together. */
  readonly campaigns: number;
  readonly counts: MetricCounts;
}

export interface ClientStatsOptions extends OperationOptions {
  readonly from?: string | undefined;
  readonly partial?: boolean | undefined;
  readonly to?: string | undefined;
}

export type ClientStatsPartialRead = PartialClientStatsRead<ClientStats>;

type CompleteClientStatsOptions = ClientStatsOptions & {
  readonly partial?: false | undefined;
};

type PartialClientStatsOptions = ClientStatsOptions & {
  readonly partial: true;
};

interface StatsMethod {
  (options: PartialClientStatsOptions): Promise<ClientStatsPartialRead>;
  (options?: CompleteClientStatsOptions): Promise<ClientStats[]>;
  (
    options: ClientStatsOptions
  ): Promise<ClientStats[] | ClientStatsPartialRead>;
}

interface ReadMethod {
  (options: PartialClientStatsOptions): Promise<ClientStatsPartialRead>;
  (options?: CompleteClientStatsOptions): Promise<ClientStatsRead>;
  (
    options: ClientStatsOptions
  ): Promise<ClientStatsRead | ClientStatsPartialRead>;
}

export interface ClientsExtension {
  readonly clients: {
    /**
     * The client a record belongs to, by the rules records are tagged with. A
     * string is a campaign's ref; for anything else, pass the record. A tag or
     * name rule reads the campaign with `campaigns.get` once if it has not
     * been seen. Throws `Invalid` for a string that is not a ref.
     */
    readonly of: (
      recordOrRef: OutboundRecord | string,
      options?: OperationOptions
    ) => Promise<string>;
    /** The configured IANA timezone or UTC offset in minutes for a client, or undefined for UTC. */
    readonly timezoneOf: (client: string) => TimezoneValue | undefined;
    /** Every client named by a rule, in rule order. */
    readonly names: () => string[];
    /**
     * The same counts for every client, built by adding up each client's
     * campaigns. It costs one stats request per campaign.
     */
    readonly stats: StatsMethod;
    /** `stats()` with the vendor requests it made, listing included. */
    readonly read: ReadMethod;
  };
}

export interface ClientStatsRead {
  readonly clients: ClientStats[];
  /** Vendor requests made: the campaign listing and each campaign's stats. */
  readonly requests: number;
}

interface CampaignFacts {
  readonly ref: string;
  readonly name: string;
  readonly tags: readonly string[];
}

/** Reads one campaign, for a rule that needs its tags or name. */
type LoadCampaign = (ref: string) => Promise<readonly OutboundRecord[]>;

const isCampaign = (record: Assignable): record is Campaign =>
  "tags" in record && "channel" in record;

/** A campaign known only by its ref, as `clients.of` is given it. */
interface CampaignPointer {
  readonly provider: string;
  readonly workspaceId: string;
  readonly campaignRef: string;
}

/** What a client can be assigned to. */
type Assignable = CampaignPointer | OutboundRecord;

const campaignRefOf = (record: Assignable): string | null => {
  if (isCampaign(record)) {
    return record.ref;
  }

  if ("campaignRef" in record) {
    return record.campaignRef;
  }

  return "scope" in record &&
    record.scope !== "workspace" &&
    record.scope !== "sender"
    ? record.scopeRef
    : null;
};

const needsCampaign = (rule: ClientRule): boolean =>
  rule.campaignTag !== undefined || rule.campaignName !== undefined;

const namesCampaign = (
  ids: readonly string[],
  campaign: CampaignFacts
): boolean =>
  ids.includes(campaign.ref) ||
  ids.includes(parseRef(campaign.ref)?.sourceId ?? campaign.ref);

// `test` on a `g` or `y` regex starts at the `lastIndex` the last match left,
// so one rule would match a campaign and miss the next.
const withoutState = (rule: ClientRule): ClientRule =>
  rule.campaignName === undefined
    ? rule
    : {
        ...rule,
        campaignName: new RegExp(
          rule.campaignName.source,
          rule.campaignName.flags.replaceAll(/[gy]/gu, "")
        ),
      };

const matches = (
  rule: ClientRule,
  record: Assignable,
  campaign: CampaignFacts | null
): boolean =>
  (rule.provider === undefined || rule.provider === record.provider) &&
  (rule.workspaceId === undefined || rule.workspaceId === record.workspaceId) &&
  (rule.campaignIds === undefined ||
    (campaign !== null && namesCampaign(rule.campaignIds, campaign))) &&
  (rule.campaignTag === undefined ||
    (campaign !== null && campaign.tags.includes(rule.campaignTag))) &&
  (rule.campaignName === undefined ||
    (campaign !== null && rule.campaignName.test(campaign.name)));

class Assigner {
  readonly #rules: readonly ClientRule[];
  /** Campaigns seen so far, so a lead can be matched by its campaign's tag. */
  readonly #campaigns = new Map<string, CampaignFacts>();

  constructor(rules: readonly ClientRule[]) {
    this.#rules = rules.map(withoutState);
  }

  names(): string[] {
    return [...new Set(this.#rules.map((rule) => rule.client))];
  }

  remember(record: OutboundRecord): void {
    if (isCampaign(record)) {
      this.#campaigns.set(record.ref, {
        name: record.name,
        ref: record.ref,
        tags: record.tags,
      });
    }
  }

  async #campaignFor(
    record: Assignable,
    load: LoadCampaign
  ): Promise<CampaignFacts | null> {
    // A campaign says what it is itself. Looking it up would read it again,
    // and an inner layer asking about that read would never finish.
    if (isCampaign(record)) {
      return record;
    }

    const ref = campaignRefOf(record);

    if (ref === null) {
      return null;
    }

    const known = this.#campaigns.get(ref);

    if (known !== undefined || !this.#rules.some(needsCampaign)) {
      return known ?? { name: "", ref, tags: [] };
    }

    // A tag or name rule needs the campaign itself. It is fetched once.
    for (const item of await load(ref)) {
      // A read through every plugin has been remembered on its way past this
      // one, before an outer layer such as `redact` could change it.
      if (isCampaign(item) && !this.#campaigns.has(item.ref)) {
        this.remember(item);
      }
    }

    return this.#campaigns.get(ref) ?? { name: "", ref, tags: [] };
  }

  async assign(record: Assignable, load: LoadCampaign): Promise<string> {
    if (this.#rules.length === 0) {
      // One workspace is one client.
      return record.workspaceId;
    }

    const campaign = await this.#campaignFor(record, load);

    return (
      this.#rules.find((rule) => matches(rule, record, campaign))?.client ??
      UNASSIGNED
    );
  }
}

const campaignAt = (ref: string): CampaignPointer => {
  const parts = parseRef(ref);

  if (parts === null) {
    throw new OutboundError(
      "Invalid",
      `${ref} is not a ref. Pass a campaign's provider:workspaceId:id ref, or a record`
    );
  }

  return {
    campaignRef: ref,
    provider: parts.provider,
    workspaceId: parts.workspaceId,
  };
};

const isRef = (recordOrRef: OutboundRecord | string): recordOrRef is string =>
  z.string().safeParse(recordOrRef).success;

const clientFor = async (
  assigner: Assigner,
  outbound: OutboundApi,
  recordOrRef: OutboundRecord | string,
  options: OperationOptions
): Promise<string> =>
  await assigner.assign(
    isRef(recordOrRef) ? campaignAt(recordOrRef) : recordOrRef,
    // Through every plugin, as any read of the caller's would go.
    async (ref) => [await outbound.campaigns.get(ref, options)]
  );

const clientStats = async (
  outbound: OutboundApi,
  options: ClientStatsOptions,
  timezones: ReadonlyMap<string, LocalTimezone>,
  reportRequests?: (requests: number) => void
): Promise<ClientStatsRead> => {
  // `from` and `to` are for the stats reads, not the campaign listing.
  const { deadline, from, maxRequests, retries, signal, timeout, to } = options;

  const statsOptions = {
    deadline,
    from,
    maxRequests,
    retries,
    signal,
    timeout,
    to,
  };

  const localTodayAt =
    options.from !== undefined && options.to === undefined && timezones.size > 0
      ? outboundNow(outbound)
      : undefined;

  const walk = outbound.campaigns.listAll({
    deadline,
    maxRequests,
    retries,
    signal,
    timeout,
  });

  const campaigns = await walk.toArray();
  const byClient = new Map<string, MetricCounts[]>();
  let requests = walk.meta?.requests ?? 0;
  reportRequests?.(requests);

  const read = await mapConcurrent(campaigns, async (campaign) => {
    // SAFETY: `client` is added to every listed campaign by this plugin.
    const { client } = campaign as Campaign & { readonly client: string };
    const timezone = timezones.get(client);

    const until =
      options.from !== undefined &&
      options.to === undefined &&
      timezone !== undefined &&
      localTodayAt !== undefined
        ? timezone.dayAt(localTodayAt)
        : statsOptions.to;

    const stats = await outbound
      .campaign(campaign.ref)
      .stats({ ...statsOptions, to: until });

    requests += stats.meta.requests;
    reportRequests?.(requests);

    return { campaign, stats };
  });

  for (const { campaign, stats } of read) {
    // SAFETY: this plugin's wrap adds `client` to every record, campaigns included.
    const { client } = campaign as typeof campaign & {
      readonly client: string;
    };

    byClient.set(client, [...(byClient.get(client) ?? []), ...stats.rows]);
  }

  const clientsRead = [...byClient.entries()]
    .map(([client, rows]) => ({
      campaigns: rows.length,
      client,
      counts: rows.length === 0 ? emptyCounts() : sumMeasured(rows),
    }))
    .toSorted((left, right) => left.client.localeCompare(right.client));

  return { clients: clientsRead, requests };
};

/** Tags every record with the client it belongs to. */
export const clients = (
  options: ClientsOptions = {}
): OutboundPlugin<ClientsExtension> => {
  const rules = options.rules ?? [];

  const timezones = resolveClientTimezones(
    rules.map((rule) => rule.client),
    options.timezones ?? {}
  );

  const assigner = new Assigner(rules);

  // One member's read, for a partial rollup of a combined instance.
  const readWhole = (
    member: OutboundApi,
    statsOptions: ClientStatsOptions,
    reportRequests?: (requests: number) => void
  ): Promise<ClientStatsRead> =>
    clientStats(member, statsOptions, timezones, reportRequests);

  return {
    extend: (outbound) => {
      function read(
        statsOptions: PartialClientStatsOptions
      ): Promise<ClientStatsPartialRead>;
      function read(
        statsOptions?: CompleteClientStatsOptions
      ): Promise<ClientStatsRead>;
      function read(
        statsOptions: ClientStatsOptions
      ): Promise<ClientStatsRead | ClientStatsPartialRead>;
      async function read(
        statsOptions: ClientStatsOptions = {}
      ): Promise<ClientStatsRead | ClientStatsPartialRead> {
        return statsOptions.partial === true
          ? await partialClientStats(outbound, statsOptions, readWhole)
          : await clientStats(outbound, statsOptions, timezones);
      }

      function stats(
        statsOptions: PartialClientStatsOptions
      ): Promise<ClientStatsPartialRead>;
      function stats(
        statsOptions?: CompleteClientStatsOptions
      ): Promise<ClientStats[]>;
      function stats(
        statsOptions: ClientStatsOptions
      ): Promise<ClientStats[] | ClientStatsPartialRead>;
      async function stats(
        statsOptions: ClientStatsOptions = {}
      ): Promise<ClientStats[] | ClientStatsPartialRead> {
        if (statsOptions.partial === true) {
          return await partialClientStats(outbound, statsOptions, readWhole);
        }

        const result = await clientStats(outbound, statsOptions, timezones);

        return result.clients;
      }

      return {
        clients: {
          names: () => assigner.names(),
          of: (recordOrRef, ofOptions = {}) =>
            clientFor(assigner, outbound, recordOrRef, ofOptions),
          read,
          stats,
          timezoneOf: (client) => timezones.get(client)?.value,
        },
      };
    },
    name: "clients",
    wrap: async (operation, next, info) => {
      const load: LoadCampaign = async (ref) => {
        const found = await next({ id: ref, kind: "campaigns.get" });

        return found.items;
      };

      info.clientOf = (record) => assigner.assign(record, load);

      const output = await next(operation);

      for (const item of output.items) {
        assigner.remember(item);
      }

      const items: OutboundRecord[] = [];

      for (const item of output.items) {
        // oxlint-disable-next-line no-await-in-loop -- a campaign lookup is memoised, so later records reuse it.
        const client = await assigner.assign(item, load);

        const tagged: OutboundRecord & { readonly client: string } = {
          ...item,
          client,
        };

        items.push(tagged);
      }

      return { ...output, items };
    },
  };
};
