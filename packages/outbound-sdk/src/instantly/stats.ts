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
  quietDay,
  quietTotal,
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

const DAY_MS = 86_400_000;

const dayOf = (time: number): string =>
  new Date(time).toISOString().slice(0, 10);

/**
 * The days a daily read covers. Instantly's own default is the 30 days ending
 * at `end_date`, so an open `to` is today (UTC) and an open `from` is 29 days
 * before `to`. Naming both dates makes the read and the fill cover the same
 * days.
 */
const dayRange = (query: StatsQuery, today: string = dayOf(Date.now())) => {
  const to = query.to ?? today;

  return {
    from: query.from ?? dayOf(Date.parse(`${to}T00:00:00Z`) - 29 * DAY_MS),
    to,
  };
};

/** What a read sends: the dates as given, or, by day, the whole range named. */
const range = (query: StatsQuery) => {
  const days = query.by === "day" ? dayRange(query) : query;

  return { end_date: days.to, start_date: days.from };
};

/**
 * One mailbox's daily rows, made dense: a row for every day of the range, with
 * zeros on the days Instantly's complete answer leaves out.
 */
const everyDay = (
  scope: RowScope,
  own: readonly JsonObject[],
  query: StatsQuery
): MetricRow[] => {
  const { from, to } = dayRange(query);

  const reported = new Map(own.map((day) => [text(day.date), day]));

  const length = Math.max(
    0,
    (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS +
      1
  );

  const days = Array.from({ length }, (_, index) =>
    dayOf(Date.parse(`${from}T00:00:00Z`) + index * DAY_MS)
  );

  // A day the vendor reported outside the range stays, so nothing it said is lost.
  const dates = [...new Set([...days, ...reported.keys()])]
    .filter((date): date is string => date !== null)
    .toSorted();

  return dates.map((date) => {
    const day = reported.get(date);

    return day === undefined ? quietDay(scope, date) : dailyRow(scope, day);
  });
};

/**
 * One mailbox's rows from its windows of daily rows: days made dense, or one
 * total (all zeros when it has no days in any window).
 */
const mailboxRows = (
  scope: RowScope,
  windows: readonly (readonly JsonObject[])[],
  query: StatsQuery
): MetricRow[] => {
  if (query.by === "day") {
    return everyDay(scope, windows.flat(), query);
  }

  return [
    windows.every((days) => days.length === 0)
      ? quietTotal(scope)
      : summedRow(scope, windows),
  ];
};

/**
 * `GET /accounts/analytics/daily` for these batches of mailboxes (200 at most
 * each), one read for each window of the range and batch: the outer list is
 * the windows, the inner one the batches. Instantly refuses a range of more
 * than 31 days, so a longer one is read in windows that cover it once. With no
 * start or end the range is the caller's, as is; by day, the range is named in
 * full (`dayRange`), so the read and the fill cover the same days. Each read
 * is settled alone, so a caller can leave out only the mailboxes it failed for.
 */
const dailyWindows = async (
  client: InstantlyClient,
  ctx: AdapterContext,
  query: StatsQuery,
  chunks: readonly (string | readonly string[])[]
): Promise<PromiseSettledResult<JsonObject[]>[][]> => {
  const days = query.by === "day" ? dayRange(query) : query;

  const windows =
    days.from !== undefined && days.to !== undefined
      ? dayWindows(days.from, days.to, STATS_WINDOW_DAYS.sender)
      : [{ from: days.from, to: days.to }];

  return await Promise.all(
    windows.map((window) =>
      Promise.allSettled(
        chunks.map((emails) =>
          client.getRows(ctx, "/accounts/analytics/daily", {
            query: { end_date: window.to, emails, start_date: window.from },
          })
        )
      )
    )
  );
};

const senderStats = async (
  client: InstantlyClient,
  ctx: AdapterContext,
  scope: RowScope,
  query: StatsQuery
): Promise<MetricRow[]> => {
  const settled = await dailyWindows(client, ctx, query, [scope.scopeId]);

  const windows = settled.map(([result]) => {
    if (result?.status === "rejected") {
      throw result.reason;
    }

    return result?.value ?? [];
  });

  // A mailbox sends for many campaigns, so it is judged like the workspace.
  return applyTracking(
    mailboxRows(scope, windows, query),
    await workspaceTracking(client, ctx, range(query))
  );
};

/** The most mailboxes one `GET /accounts/analytics/daily` names. */
const EMAILS_AT_MOST = 200;

/**
 * A batch that failed for a reason that may pass, or may be the batch's alone:
 * the vendor failed, or it or the call's deadline rate-limited us. Everything
 * else (a revoked key, a bad request, a cap the caller set) fails the call.
 */
const mayPass = (error: OutboundError): boolean =>
  !error.aborted &&
  (error.code === "Provider" ||
    (error.code === "RateLimited" &&
      (error.limit === "vendor" || error.limit === "deadline")));

/**
 * Several mailboxes: one daily read for each 200, and the workspace's
 * tracking once for them all, since it is the same for every mailbox. A batch
 * that fails for a reason that may pass is left out and noted: its mailboxes
 * have no row here, and the caller fills them with unknowns, never zeros.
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

  const settled = await dailyWindows(client, ctx, query, chunks);

  // A batch is lost when any window of it failed: no complete answer for its mailboxes.
  const failed = chunks.flatMap((emails, index) => {
    const reasons = settled.flatMap((window) => {
      const result = window[index];

      return result?.status === "rejected" ? [result.reason] : [];
    });

    return reasons.length === 0
      ? []
      : [{ emails, reason: reasons[0], reasons }];
  });

  // Every failed window is checked, so a fatal one is never hidden by one that may pass.
  for (const reason of failed.flatMap((batch) => batch.reasons)) {
    if (!OutboundError.is(reason) || !mayPass(reason)) {
      throw reason;
    }
  }

  const [first] = failed;

  // Every batch failing is a failed call, not a partial answer.
  if (first !== undefined && failed.length === chunks.length) {
    throw first.reason;
  }

  if (first !== undefined && OutboundError.is(first.reason)) {
    const lost = failed.reduce((sum, batch) => sum + batch.emails.length, 0);
    const { code, message } = first.reason;

    ctx.note(
      `Could not read the daily stats of ${lost} ${lost === 1 ? "sender" : "senders"} (${code}: ${message}).`
    );
  }

  const lostEmails = new Set(failed.flatMap((batch) => batch.emails));

  // One list of days for each window the range was read in, across the batches.
  const windows = settled.map((window) =>
    window.flatMap((result) =>
      result.status === "fulfilled" ? result.value : []
    )
  );

  // Rows name the mailbox in Instantly's casing; the scope keeps the caller's.
  const byEmail = new Map(scopeIds.map((id) => [id.toLowerCase(), id]));

  const rows = scopeIds.flatMap((scopeId) => {
    if (lostEmails.has(scopeId)) {
      return [];
    }

    const owned = windows.map((days) =>
      days.filter(
        (day) =>
          byEmail.get(text(day.email_account)?.toLowerCase() ?? "") === scopeId
      )
    );

    const scope: RowScope = { ...client.identity, scope: "sender", scopeId };

    return mailboxRows(scope, owned, query);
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
