import type { StatsQuery } from "../internal/adapter.ts";
import type { MetricRow } from "../internal/entities.ts";
import { emptyCounts, sumCounts } from "../internal/metrics.ts";
import type { MetricCounts } from "../internal/metrics.ts";
import type { Identity } from "../internal/record.ts";
import { toMetricRow } from "./data.ts";
import type { MemoryStats } from "./data.ts";

const matchesScope = (row: MemoryStats, query: StatsQuery): boolean => {
  switch (query.scope) {
    case "workspace": {
      return row.senderId === undefined && row.stepIndex === undefined;
    }

    case "campaign": {
      // With no campaign named, every campaign's rows, grouped below.
      return (
        (query.scopeId === undefined || row.campaignId === query.scopeId) &&
        row.senderId === undefined &&
        row.stepIndex === undefined
      );
    }

    case "step": {
      return row.campaignId === query.scopeId && row.stepIndex !== undefined;
    }

    case "sender": {
      return row.senderId === query.scopeId;
    }

    default: {
      const unreachable: never = query.scope;

      return unreachable;
    }
  }
};

const inRange = (row: MemoryStats, query: StatsQuery): boolean =>
  (query.from === undefined || row.date >= query.from) &&
  (query.to === undefined || row.date <= query.to);

const groupKey = (row: MemoryStats, query: StatsQuery): string =>
  [
    query.scope === "campaign" ? row.campaignId : "",
    query.by === "day" ? row.date : "",
    query.scope === "step" ? row.stepIndex : "",
    query.scope === "step" ? (row.variantKey ?? "") : "",
  ].join("|");

const DAY_MS = 86_400_000;

const dayAt = (time: number): string =>
  new Date(time).toISOString().slice(0, 10);

/** Each day from `from` to `to`, both included. */
const daysBetween = (from: string, to: string): string[] => {
  const start = Date.parse(`${from}T00:00:00Z`);

  const length = Math.max(
    0,
    (Date.parse(`${to}T00:00:00Z`) - start) / DAY_MS + 1
  );

  return Array.from({ length }, (_, index) => dayAt(start + index * DAY_MS));
};

/** Zero for each count some seeded row carries, `null` for the rest. */
const quietCounts = (seeds: readonly MemoryStats[]): MetricCounts => {
  const counts = emptyCounts();

  // SAFETY: the keys of `emptyCounts()` are exactly `keyof MetricCounts`.
  const keys = Object.keys(counts) as (keyof MetricCounts)[];

  for (const key of keys) {
    if (
      seeds.some(
        (seed) => seed.counts[key] !== undefined && seed.counts[key] !== null
      )
    ) {
      counts[key] = 0;
    }
  }

  return counts;
};

/**
 * Several senders: a row for each one asked about, the way a vendor that
 * read each of them would answer. A sender with nothing in the range has zeros
 * (a total, or a row for each day of the range), `derived` so it is never
 * mistaken for a seeded row.
 */
const sendersStats = (
  identity: Identity,
  seeds: readonly MemoryStats[],
  query: StatsQuery,
  scopeIds: readonly string[]
): MetricRow[] => {
  const dates = seeds.map((seed) => seed.date).toSorted();
  const quiet = quietCounts(seeds);

  const days = daysBetween(
    query.from ?? dates[0] ?? "",
    query.to ?? dates.at(-1) ?? ""
  );

  return [...new Set(scopeIds)].flatMap((scopeId) => {
    const own = seeds.filter(
      (seed) => seed.senderId === scopeId && inRange(seed, query)
    );

    const scope = {
      ...identity,
      scope: "sender" as const,
      scopeId,
      stepIndex: null,
      variantKey: null,
    };

    if (query.by === "total") {
      return [
        own.length === 0
          ? {
              ...toMetricRow({ ...scope, date: null }, quiet),
              evidence: "derived" as const,
            }
          : toMetricRow(
              { ...scope, date: null },
              sumCounts(
                own.map((seed) => ({ ...emptyCounts(), ...seed.counts }))
              )
            ),
      ];
    }

    return days.map((date) => {
      const ofDay = own.filter((seed) => seed.date === date);

      return ofDay.length === 0
        ? {
            ...toMetricRow({ ...scope, date }, quiet),
            evidence: "derived" as const,
          }
        : toMetricRow(
            { ...scope, date },
            sumCounts(
              ofDay.map((seed) => ({ ...emptyCounts(), ...seed.counts }))
            )
          );
    });
  });
};

/** Aggregates seeded rows the way a vendor's analytics endpoint would. */
export const queryStats = (
  identity: Identity,
  seeds: readonly MemoryStats[],
  query: StatsQuery
): MetricRow[] => {
  if (query.scope === "sender" && query.scopeIds !== undefined) {
    return sendersStats(identity, seeds, query, query.scopeIds);
  }

  const groups = new Map<string, MemoryStats[]>();

  for (const row of seeds) {
    if (matchesScope(row, query) && inRange(row, query)) {
      const key = groupKey(row, query);
      groups.set(key, [...(groups.get(key) ?? []), row]);
    }
  }

  return [...groups.values()]
    .map((rows) => {
      const [first] = rows;

      return toMetricRow(
        {
          ...identity,
          date: query.by === "day" ? (first?.date ?? null) : null,
          scope: query.scope,
          scopeId:
            query.scopeId ??
            (query.scope === "campaign" ? first?.campaignId : undefined) ??
            identity.workspaceId,
          stepIndex: query.scope === "step" ? (first?.stepIndex ?? null) : null,
          variantKey:
            query.scope === "step" ? (first?.variantKey ?? null) : null,
        },
        sumCounts(rows.map((row) => ({ ...emptyCounts(), ...row.counts })))
      );
    })
    .toSorted(
      (left, right) =>
        (left.date ?? "").localeCompare(right.date ?? "") ||
        (left.stepIndex ?? 0) - (right.stepIndex ?? 0) ||
        (left.variantKey ?? "").localeCompare(right.variantKey ?? "")
    );
};
