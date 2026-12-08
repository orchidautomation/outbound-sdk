import type { AdapterContext, StatsQuery } from "../internal/adapter.ts";
import { dayWindows } from "../internal/day-windows.ts";
import type { MetricRow } from "../internal/entities.ts";
import { OutboundError } from "../internal/errors.ts";
import { text } from "../internal/json.ts";
import type { JsonObject } from "../internal/json.ts";
import { applyTracking, ownTracking } from "../internal/tracking.ts";
import { STATS_WINDOW_DAYS } from "./capabilities.ts";
import type { InstantlyClient } from "./client.ts";
import {
  campaignRow,
  dailyRow,
  overviewRow,
  stepRow,
  summedRow,
} from "./map-stats.ts";
import type { RowScope } from "./map-stats.ts";
import {
  campaignFlags,
  everyCampaignFlags,
  reportTracking,
  workspaceTracking,
} from "./stats-tracking.ts";

const range = (query: StatsQuery) => ({
  end_date: query.to,
  start_date: query.from,
});

/**
 * `GET /accounts/analytics/daily` for these mailboxes (200 at most each read),
 * one list of days for each window of the range. Instantly refuses a range of
 * more than 31 days, so a longer one is read in windows that cover it once.
 * With no start or end the range is the caller's, as is.
 */
const dailyWindows = async (
  client: InstantlyClient,
  ctx: AdapterContext,
  query: StatsQuery,
  chunks: readonly (string | readonly string[])[]
): Promise<JsonObject[][]> => {
  const windows =
    query.from !== undefined && query.to !== undefined
      ? dayWindows(query.from, query.to, STATS_WINDOW_DAYS.sender)
      : [{ from: query.from, to: query.to }];

  return await Promise.all(
    windows.map(async (window) => {
      const batches = await Promise.all(
        chunks.map((emails) =>
          client.getRows(ctx, "/accounts/analytics/daily", {
            query: {
              end_date: window.to,
              emails,
              start_date: window.from,
            },
          })
        )
      );

      return batches.flat();
    })
  );
};

const senderStats = async (
  client: InstantlyClient,
  ctx: AdapterContext,
  scope: RowScope,
  query: StatsQuery
): Promise<MetricRow[]> => {
  const windows = await dailyWindows(client, ctx, query, [scope.scopeId]);

  const rows =
    query.by === "day"
      ? windows.flat().map((day) => dailyRow(scope, day))
      : [summedRow(scope, windows)];

  // A mailbox sends for many campaigns, so it is judged like the workspace.
  return applyTracking(
    rows,
    await workspaceTracking(client, ctx, range(query))
  );
};

/** The most mailboxes one `GET /accounts/analytics/daily` names. */
const EMAILS_AT_MOST = 200;

/**
 * Several mailboxes: one daily read for each 200, and the workspace's
 * tracking once for them all, since it is the same for every mailbox.
 */
const sendersStats = async (
  client: InstantlyClient,
  ctx: AdapterContext,
  query: StatsQuery,
  scopeIds: readonly string[]
): Promise<MetricRow[]> => {
  const chunks = Array.from(
    { length: Math.ceil(scopeIds.length / EMAILS_AT_MOST) },
    (_, index) =>
      scopeIds.slice(index * EMAILS_AT_MOST, (index + 1) * EMAILS_AT_MOST)
  );

  const windows = await dailyWindows(client, ctx, query, chunks);

  // Rows name the mailbox in Instantly's casing; the scope keeps the caller's.
  const byEmail = new Map(scopeIds.map((id) => [id.toLowerCase(), id]));

  const rows = scopeIds.flatMap((scopeId) => {
    const owned = windows.map((days) =>
      days.filter(
        (day) =>
          byEmail.get(text(day.email_account)?.toLowerCase() ?? "") === scopeId
      )
    );

    const scope: RowScope = { ...client.identity, scope: "sender", scopeId };

    if (query.by === "day") {
      return owned.flat().map((day) => dailyRow(scope, day));
    }

    return owned.every((days) => days.length === 0)
      ? []
      : [summedRow(scope, owned)];
  });

  return applyTracking(
    rows,
    await workspaceTracking(client, ctx, range(query))
  );
};

/** One campaign's rows, judged on that campaign's settings. */
const ownRows = async (
  client: InstantlyClient,
  ctx: AdapterContext,
  campaignId: string,
  rows: MetricRow[]
): Promise<MetricRow[]> => {
  const flags = await campaignFlags(client, ctx, campaignId);

  return applyTracking(
    rows,
    flags === null ? null : [ownTracking(flags, rows)]
  );
};

/** A campaign's rows, or the workspace's when no campaign is named. */
const judged = async (
  client: InstantlyClient,
  ctx: AdapterContext,
  query: StatsQuery,
  rows: MetricRow[]
): Promise<MetricRow[]> =>
  query.scopeId === undefined
    ? applyTracking(rows, await workspaceTracking(client, ctx, range(query)))
    : await ownRows(client, ctx, query.scopeId, rows);

/** Reads the analytics endpoint that matches the scope and grouping. */
export const readStats = async (
  client: InstantlyClient,
  ctx: AdapterContext,
  query: StatsQuery
): Promise<MetricRow[]> => {
  const { identity } = client;

  const scope: RowScope = {
    ...identity,
    scope: query.scope,
    scopeId: query.scopeId ?? identity.workspaceId,
  };

  if (query.scope === "sender" && query.scopeIds !== undefined) {
    return await sendersStats(client, ctx, query, query.scopeIds);
  }

  if (query.scope === "sender") {
    return await senderStats(client, ctx, scope, query);
  }

  if (query.scope === "campaign" && query.scopeId === undefined) {
    if (query.by === "day") {
      throw new OutboundError(
        "Unsupported",
        "Instantly reports every campaign in one call as totals only; read one campaign for its days",
        { provider: identity.provider }
      );
    }

    // With no `id` the endpoint answers for every campaign, a row each.
    const campaigns = await client.getRows(ctx, "/campaigns/analytics", {
      query: range(query),
    });

    // Each campaign is judged on its own settings, from the listing.
    const flags = await everyCampaignFlags(client, ctx);

    return campaigns.flatMap((campaign) => {
      const scopeId = text(campaign.campaign_id);

      if (scopeId === null) {
        return [];
      }

      const row = campaignRow({ ...scope, scopeId }, campaign);

      return applyTracking(
        [row],
        flags === null
          ? null
          : [{ ...reportTracking(campaign, flags.get(scopeId)), sent: null }]
      );
    });
  }

  if (query.scope === "step") {
    const steps = await client.getRows(ctx, "/campaigns/analytics/steps", {
      query: { ...range(query), campaign_id: query.scopeId },
    });

    const rows = steps.map((step) => stepRow(scope, step));
    const keyed = rows.filter((row) => row.stepIndex !== null);
    const unkeyed = rows.filter((row) => row.stepIndex === null);

    // A row Instantly could not tie to a step has no key, so it is not a step.
    if (unkeyed.length > 0) {
      const sent = unkeyed.reduce((sum, row) => sum + (row.sent ?? 0), 0);

      ctx.note(
        `Instantly reported ${sent} sends it could not tie to a step (step null), so that row was left out of the step rows. They stay in the campaign's totals.`
      );
    }

    return await judged(client, ctx, query, keyed);
  }

  if (query.by === "day") {
    const days = await client.getRows(ctx, "/campaigns/analytics/daily", {
      query: { ...range(query), campaign_id: query.scopeId },
    });

    return await judged(
      client,
      ctx,
      query,
      days.map((day) => dailyRow(scope, day))
    );
  }

  const overview = await client.getObject(
    ctx,
    "/campaigns/analytics/overview",
    {
      query: { ...range(query), id: query.scopeId },
    }
  );

  return await judged(client, ctx, query, [overviewRow(scope, overview)]);
};
