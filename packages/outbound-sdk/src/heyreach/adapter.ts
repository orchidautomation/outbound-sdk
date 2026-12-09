// The HeyReach adapter's read methods. One page per call; the wrapper
// loops, throttles and retries.

import type {
  Adapter,
  AdapterContext,
  StatsQuery,
} from "../internal/adapter.ts";
import type { MetricRow } from "../internal/entities.ts";
import { OutboundError } from "../internal/errors.ts";
import { text } from "../internal/json.ts";
import type { JsonObject } from "../internal/json.ts";
import { mapPage } from "../internal/page.ts";
import { makeRef } from "../internal/ref.ts";
import { unlessFailed } from "../internal/tracking.ts";
import { accountReaders, campaignSenders } from "./account.ts";
import { PAGE_SIZE } from "./capabilities.ts";
import type { HeyReachClient } from "./client.ts";
import { inboxReaders } from "./inbox.ts";
import { leadReaders } from "./leads.ts";
import { toCampaignProgress } from "./map-account.ts";
import { toSequence } from "./map-sequence.ts";
import { campaignRows, dailyRows, totalRow } from "./map-stats.ts";
import { listEnvelope, toCampaign, toSender, vendorStatuses } from "./map.ts";
import { numericId, offsetOf, pageSize } from "./paging.ts";

type Readers = Pick<
  Adapter,
  | "getCampaign"
  | "getCampaignProgress"
  | "getLead"
  | "getList"
  | "getSender"
  | "getSenderHealth"
  | "getSequence"
  | "getWebhook"
  | "listBlocklist"
  | "listCampaigns"
  | "listLeads"
  | "listLists"
  | "listMessages"
  | "listReplies"
  | "listSenders"
  | "listWebhooks"
  | "stats"
>;

const statsBody = (
  client: HeyReachClient,
  ctx: AdapterContext,
  query: StatsQuery
): JsonObject => {
  const { provider } = client.identity;

  if (query.scope === "step") {
    throw new OutboundError("Unsupported", "HeyReach has no step analytics", {
      provider,
    });
  }

  if (query.from === undefined && query.to !== undefined) {
    throw new OutboundError(
      "Invalid",
      "HeyReach stats need a from date with to; give from alone to read up to today",
      { provider }
    );
  }

  const id = query.scopeId;

  // Empty arrays mean every account and every campaign.
  const body: JsonObject = {
    accountIds:
      query.scope === "sender" ? [numericId(client, id ?? "", "account")] : [],
    campaignIds:
      query.scope === "campaign" && id !== undefined
        ? [numericId(client, id, "campaign")]
        : [],
  };

  if (query.from !== undefined) {
    // HeyReach takes a range with both ends or none, so from alone runs to
    // the end of today, as it does on the vendors that take one end.
    const to = query.to ?? new Date().toISOString().slice(0, 10);

    if (query.to === undefined) {
      ctx.note(
        `HeyReach stats take a whole range, so from ${query.from} was read up to today, ${to} (UTC).`
      );
    }

    // The documented example bounds a range with these two times of day.
    body.startDate = `${query.from}T00:00:00.000Z`;
    body.endDate = `${to}T23:59:59.999Z`;
  }

  return body;
};

// The stats endpoints carry no count of leads not started, so a campaign's
// total takes `progressStats.totalUsersPending` from the campaign record,
// through the mapping `campaigns.progress` uses. A count of now, not of the
// range. A failed read leaves the counts as they are and the count `null`.
const notStartedByCampaign = async (
  client: HeyReachClient,
  ctx: AdapterContext,
  campaignId: string | undefined
): Promise<Map<string, number | null> | null> => {
  const { identity } = client;
  const found = new Map<string, number | null>();

  const read = async (): Promise<Map<string, number | null>> => {
    if (campaignId !== undefined) {
      const path = "/campaign/GetById";

      const raw = client.object(
        await client.get(ctx, path, {
          query: { campaignId },
        }),
        path
      );

      found.set(
        makeRef(identity.provider, identity.workspaceId, campaignId),
        toCampaignProgress(identity, campaignId, raw).notStarted
      );

      return found;
    }

    for (let offset: number | undefined = 0; offset !== undefined;) {
      const envelope = listEnvelope(
        await client.post(ctx, "/campaign/GetAll", {
          limit: PAGE_SIZE,
          offset,
        }),
        offset,
        identity.provider,
        "/campaign/GetAll"
      );

      for (const item of envelope.items) {
        const id = text(item.id);

        if (id !== null) {
          found.set(
            makeRef(identity.provider, identity.workspaceId, id),
            toCampaignProgress(identity, id, item).notStarted
          );
        }
      }

      offset = envelope.next;
    }

    return found;
  };

  const result = await unlessFailed(read);

  if (result === null) {
    ctx.note(
      "HeyReach's campaign read failed, so notStarted is null on these rows."
    );
  }

  return result;
};

const withNotStarted = async (
  client: HeyReachClient,
  ctx: AdapterContext,
  query: StatsQuery,
  rows: MetricRow[]
): Promise<MetricRow[]> => {
  if (query.scope !== "campaign" || query.by === "day") {
    return rows;
  }

  const counts = await notStartedByCampaign(client, ctx, query.scopeId);

  return rows.map((row) => ({
    ...row,
    notStarted: counts?.get(row.scopeRef) ?? null,
  }));
};

const readStats = async (
  client: HeyReachClient,
  ctx: AdapterContext,
  query: StatsQuery
): Promise<MetricRow[]> => {
  if (query.scope === "campaign" && query.scopeId === undefined) {
    // The same filters as GetOverallStats, answered with a row per campaign.
    const rows = campaignRows(
      client.identity,
      await client.post(
        ctx,
        "/stats/GetOverallStatsByCampaign",
        statsBody(client, ctx, query)
      ),
      query.by
    );

    return await withNotStarted(client, ctx, query, rows);
  }

  const body = await client.post(
    ctx,
    "/stats/GetOverallStats",
    statsBody(client, ctx, query)
  );

  const scope = {
    ...client.identity,
    scope: query.scope,
    scopeId: query.scopeId ?? client.identity.workspaceId,
  };

  return query.by === "day"
    ? dailyRows(scope, body)
    : await withNotStarted(client, ctx, query, [totalRow(scope, body)]);
};

export const readers = (client: HeyReachClient): Readers => {
  const { identity } = client;

  return {
    ...accountReaders(client),
    ...inboxReaders(client),
    ...leadReaders(client),
    getCampaign: async (id, ctx) => {
      const path = "/campaign/GetById";

      return toCampaign(
        identity,
        client.object(
          await client.get(ctx, path, { query: { campaignId: id } }),
          path
        )
      );
    },
    getSender: async (id, ctx) => {
      const path = "/li_account/GetById";

      return toSender(
        identity,
        client.object(
          await client.get(ctx, path, { query: { accountId: id } }),
          path
        )
      );
    },
    getSequence: async (id, ctx) =>
      toSequence(
        identity,
        id,
        await client.get(ctx, "/campaign/GetCampaignSequence", {
          query: { campaignId: id },
        })
      ),
    listCampaigns: async (query, ctx) => {
      const offset = offsetOf(query.next);
      const body: JsonObject = { limit: pageSize(query.limit), offset };

      if (query.status !== undefined) {
        const statuses = vendorStatuses(query.status);

        if (statuses.length === 0) {
          // HeyReach has no archived campaigns.
          return { items: [] };
        }

        body.statuses = statuses;
      }

      if (query.senderId !== undefined) {
        // `accountIds` narrows the list to the campaigns of those accounts.
        body.accountIds = [numericId(client, query.senderId, "account")];
      }

      if (query.name !== undefined) {
        body.keyword = query.name;
      }

      const envelope = listEnvelope(
        await client.post(ctx, "/campaign/GetAll", body),
        offset,
        identity.provider,
        "/campaign/GetAll"
      );

      return mapPage(envelope, (item) => toCampaign(identity, item));
    },
    listSenders: async (query, ctx) => {
      const { campaignId } = query;

      if (campaignId !== undefined) {
        return await campaignSenders(client, ctx, { ...query, campaignId });
      }

      const offset = offsetOf(query.next);

      const envelope = listEnvelope(
        await client.post(ctx, "/li_account/GetAll", {
          limit: pageSize(query.limit),
          offset,
        }),
        offset,
        identity.provider,
        "/li_account/GetAll"
      );

      return mapPage(envelope, (item) => toSender(identity, item));
    },
    stats: (query, ctx) => readStats(client, ctx, query),
  };
};
