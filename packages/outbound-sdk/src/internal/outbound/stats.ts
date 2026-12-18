import { requireCapability } from "../capabilities.ts";
import type { CapabilityKey } from "../capabilities.ts";
import { dayWindows } from "../day-windows.ts";
import type { CallState } from "../engine/request.ts";
import { metricRowSchema, senderSchema } from "../entities.ts";
import type { Evidence, MetricRow, MetricScope } from "../entities.ts";
import { OutboundError } from "../errors.ts";
import type { Json } from "../json.ts";
import { emptyCounts, metricRow } from "../metrics.ts";
import { plural } from "../numbers.ts";
import { makeRef, parseRef, sourceIdFor } from "../ref.ts";
import type { StatsResult, TopLevelStatsOptions } from "./api.ts";
import { checked, infoFor, metaFor, perform } from "./core.ts";
import type { Core } from "./core.ts";
import { assertDay, assertId } from "./validate.ts";

const SCOPE_CAPABILITY = {
  campaign: "stats.campaign",
  sender: "stats.bySender",
  step: "stats.byStep",
  workspace: "stats.workspace",
} as const satisfies Record<MetricScope, CapabilityKey>;

/** The senders of a read of several, checked. */
const sendersOf = (
  options: TopLevelStatsOptions
): readonly string[] | undefined => {
  if (options.scopeIds === undefined) {
    return undefined;
  }

  if (options.scope !== "sender" || options.scopeId !== undefined) {
    throw new OutboundError(
      "Invalid",
      "scopeIds is for the sender scope, in place of scopeId"
    );
  }

  if (options.scopeIds.length === 0) {
    throw new OutboundError("Invalid", "scopeIds needs at least one sender");
  }

  return options.scopeIds.map((id) => assertId(id, "Sender"));
};

/** Every sender's ref, page by page, counted in the stats call's own requests and budget. */
const everySenderId = async (
  core: Core,
  state: CallState
): Promise<string[]> => {
  const ids = new Set<string>();
  let next: Json | undefined;

  do {
    // oxlint-disable-next-line no-await-in-loop -- each page needs the previous page's continuation.
    const output = await core.run(
      { kind: "senders.list", query: { limit: undefined, next } },
      infoFor(core, state)
    );

    for (const sender of checked(
      core,
      senderSchema,
      output.items,
      "senders.list"
    )) {
      ids.add(sender.ref);
    }

    ({ next } = output);
  } while (next !== undefined);

  return [...ids];
};

/**
 * A row of unknowns for each sender asked about that the read gave no row
 * for: its adapter could not read it, so its counts are `null`, never 0. An
 * adapter that read a sender and found nothing returns a row of zeros, so a
 * missing row is always "could not read".
 */
const unreadRows = (
  core: Core,
  asked: readonly string[],
  rows: readonly MetricRow[],
  evidence: Evidence
): MetricRow[] => {
  const { adapter } = core;
  const read = new Set(rows.map((row) => row.scopeRef));
  const unread = new Map<string, MetricRow>();

  for (const id of asked) {
    // A combined adapter routes by ref, so the ref says which member it is.
    const parts =
      adapter.members === undefined
        ? {
            provider: adapter.name,
            sourceId: sourceIdFor(id, adapter.name, adapter.workspaceId),
            workspaceId: adapter.workspaceId,
          }
        : parseRef(id);

    if (parts === null) {
      continue;
    }

    const scopeRef = makeRef(parts.provider, parts.workspaceId, parts.sourceId);

    if (!read.has(scopeRef) && !unread.has(scopeRef)) {
      unread.set(
        scopeRef,
        metricRow(
          {
            provider: parts.provider,
            scope: "sender",
            scopeId: parts.sourceId,
            workspaceId: parts.workspaceId,
          },
          emptyCounts(),
          { evidence }
        )
      );
    }
  }

  return [...unread.values()];
};

/** Rows by day need `stats.byDay`, and a step's need `stats.byStepDay` as well. */
const requireDays = (core: Core, scope: MetricScope): void => {
  requireCapability(core.gate, "stats.byDay", "Reading stats by day");

  if (scope === "step") {
    requireCapability(
      core.gate,
      "stats.byStepDay",
      "Reading a step's stats by day"
    );
  }
};

/**
 * Refuses a read the scope's ids or the adapter's capabilities rule out, and
 * says whether it reads every sender.
 */
const requireStats = (
  core: Core,
  scope: MetricScope,
  scopeId: string | undefined,
  scopeIds: readonly string[] | undefined
): boolean => {
  // The campaign scope with no campaign named is a row per campaign.
  const everyCampaign = scope === "campaign" && scopeId === undefined;

  // The sender scope with no sender named is a row per sender, read in the
  // batches `scopeIds` reads in.
  const everySender =
    scope === "sender" && scopeId === undefined && scopeIds === undefined;

  // Every other scope reads all of its kind without an id; a step does not.
  if (scope === "step" && scopeId === undefined) {
    throw new OutboundError(
      "Invalid",
      "stats for the step scope need a scopeId"
    );
  }

  if (everySender) {
    requireCapability(core.gate, "senders.list", "Listing senders");
  }

  requireCapability(
    core.gate,
    everyCampaign ? "stats.allCampaigns" : SCOPE_CAPABILITY[scope],
    everyCampaign
      ? "Reading stats for every campaign in one call"
      : `Reading stats for the ${scope} scope`
  );

  if (scopeIds !== undefined || everySender) {
    requireCapability(
      core.gate,
      "stats.bySenders",
      everySender
        ? "Reading stats for every sender in one call (pass scopeId to read one sender)"
        : "Reading stats for several senders in one call"
    );
  }

  return everySender;
};

/** A day, `YYYY-MM-DD`, of an epoch-millisecond instant, in UTC. */
const utcDay = (instant: number): string =>
  new Date(instant).toISOString().slice(0, 10);

interface Split {
  readonly maxDays: number;
  readonly to: string;
  readonly windows: number;
}

/**
 * The windows an adapter will read a range in, for a scope it limits, and the
 * range's end. A range with a `from` and no `to` runs to today in UTC, so the
 * adapter and this check split the same days. `undefined` when the scope has
 * no limit, or the range has no start.
 */
const splitOf = (
  core: Core,
  scope: MetricScope,
  from: string | undefined,
  to: string | undefined
): Split | undefined => {
  const maxDays = core.adapter.statsWindowDays?.[scope];
  const end = to ?? utcDay(core.engine.now());

  if (maxDays === undefined || from === undefined || from > end) {
    return undefined;
  }

  return { maxDays, to: end, windows: dayWindows(from, end, maxDays).length };
};

/**
 * Refuses a read whose windows the call's request cap can't cover, before any
 * request: a window is at least one request, and listing every sender is one
 * more. A cap that lasts a whole run, or the tracking and 200-sender batches
 * on top, still stop the call partway with the engine's own error.
 */
const assertWindowsFit = (
  core: Core,
  state: CallState,
  split: Split,
  listing: boolean
): void => {
  if (state.maxRequests === undefined) {
    return;
  }

  const { maxDays, windows } = split;
  const needed = windows + (listing ? 1 : 0);
  const left = state.maxRequests - state.requests;

  if (needed > left) {
    throw new OutboundError(
      "RateLimited",
      `Reading this range takes at least ${plural(needed, "request")} to ${core.adapter.name}: ${plural(windows, "window")} of ${plural(maxDays, "day")} at most${listing ? ", and one to list the senders" : ""}. The call's budget is ${plural(left, "request")}. Raise ${state.maxRequestsSetBy ?? "maxRequests"} or ask for a shorter range.`,
      { limit: "call", provider: core.adapter.name }
    );
  }
};

/**
 * Counts for a scope, as totals or one row per day. Async, so a refused
 * input or capability rejects like every other failure of the call.
 */
export const readStats = async (
  core: Core,
  options: TopLevelStatsOptions = {}
): Promise<StatsResult> => {
  const scope = options.scope ?? "workspace";
  const by = options.by ?? "total";
  const from = assertDay(options.from, "from");
  const to = assertDay(options.to, "to");

  if (from !== undefined && to !== undefined && from > to) {
    throw new OutboundError("Invalid", "from must not be after to");
  }

  const scopeIds = sendersOf(options);
  const everySender = requireStats(core, scope, options.scopeId, scopeIds);

  if (by === "day") {
    requireDays(core, scope);
  }

  const split = splitOf(core, scope, from, to);

  return await perform(core, "stats", options, async (state) => {
    if (split !== undefined) {
      assertWindowsFit(core, state, split, everySender);
    }

    const senders = everySender ? await everySenderId(core, state) : scopeIds;

    const listed = everySender
      ? [`Read every sender: ${plural(senders?.length ?? 0, "sender")} listed.`]
      : [];

    // `windows` is 1 when the range fits one read: nothing to say.
    const splitNote =
      split !== undefined && split.windows > 1 && from !== undefined
        ? [
            `${core.adapter.name} reads at most ${plural(split.maxDays, "day")} of ${scope} stats at a time, so ${from} to ${split.to} was read in ${split.windows} windows and merged.`,
          ]
        : [];

    if (senders !== undefined && senders.length === 0) {
      return {
        meta: metaFor(core, state, {
          complete: true,
          evidence: "exact",
          notes: listed,
        }),
        rows: [],
      };
    }

    const output = await core.run(
      {
        kind: "stats",
        query: {
          by,
          from,
          scope,
          scopeId: options.scopeId,
          scopeIds: senders,
          to: split?.to ?? to,
        },
      },
      infoFor(core, state)
    );

    const rows = checked(core, metricRowSchema, output.items, "stats");

    // A sender asked about with no row was not read: say so, with unknowns.
    const unread =
      senders === undefined
        ? []
        : unreadRows(core, senders, rows, output.evidence);

    const unreadNote =
      unread.length === 0
        ? []
        : [
            `Could not read stats for ${unread.length} of ${plural(new Set(senders).size, "sender")}; their rows have null counts.`,
          ];

    return {
      meta: metaFor(core, state, {
        complete: unread.length === 0,
        evidence: output.evidence,
        fetchedAt: output.fetchedAt,
        notes: [
          ...listed,
          ...splitNote,
          ...(output.notes ?? []),
          ...unreadNote,
        ],
        stale: output.stale,
      }),
      rows: [...rows, ...unread],
    };
  });
};
