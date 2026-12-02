// anomalies: days whose counts broke from the days before them.

import { z } from "zod";

import { plural } from "../../internal/numbers.ts";
import type { StatsResult } from "../../internal/outbound/api.ts";
import { readCapped } from "../capped.ts";
import { defineInsight } from "../define.ts";
import type { InsightContext } from "../define.ts";
import { timezoneField } from "../fields.ts";
import { refOf } from "../ref.ts";
import { mean, round, spoken, zScore } from "../stats.ts";
import { daysOf, descending, lastDays, readDaily, shiftDay } from "./shared.ts";
import type { DayCounts, DayRange } from "./shared.ts";

const metricSchema = z.enum([
  "sent",
  "contacted",
  "replied",
  "positive",
  "bounced",
  "opened",
  "clicked",
  "unsubscribed",
]);

export type AnomalyMetric = z.infer<typeof metricSchema>;

/**
 * A day and its baseline both under this count are not judged: one LinkedIn
 * reply against an average of 0.1 a day is a z-score of 3.5 and no news.
 */
export const MIN_COUNT = 3;

/** The most campaigns added up for the workspace on an adapter without workspace stats. */
export const MAX_CAMPAIGNS = 500;

const input = z.object({
  ...timezoneField,
  baseline_days: z
    .number()
    .int()
    .min(5)
    .max(60)
    .default(14)
    .describe("How many days before a day form the baseline it is held to"),
  campaign: z
    .string()
    .min(3)
    .nullable()
    .default(null)
    .describe("A campaign ref; null for the workspace"),
  days: z
    .number()
    .int()
    .min(1)
    .max(90)
    .default(30)
    .describe("How many complete days, ending yesterday, are checked"),
  metrics: z
    .array(metricSchema)
    .min(1)
    .default(["sent", "replied", "bounced"])
    .describe("The daily counts to check"),
  min_count: z
    .number()
    .int()
    .min(0)
    .default(MIN_COUNT)
    .describe(
      "A day is judged only when its count or baseline mean reaches this, so one reply on a quiet day is not flagged. 0 judges all."
    ),
  min_baseline_points: z
    .number()
    .int()
    .min(2)
    .default(5)
    .describe("The fewest baseline days with data a day needs to be tested"),
  threshold: z
    .number()
    .positive()
    .default(2.5)
    .describe("How many standard deviations from the baseline mean is unusual"),
});

export interface Anomaly {
  /** `YYYY-MM-DD`. */
  readonly date: string;
  readonly metric: AnomalyMetric;
  readonly value: number;
  readonly baselineMean: number;
  /** Days with data the baseline was built from. */
  readonly baselinePoints: number;
  /** `null` when the baseline was flat: with no spread there is no z-score. */
  readonly zScore: number | null;
  /**
   * How the day was judged. `z_score`: it is `threshold` standard deviations
   * or more from the baseline mean. `flat_baseline`: every baseline day had
   * the same count and this day has another.
   */
  readonly judgedBy: "flat_baseline" | "z_score";
  readonly direction: "above" | "below";
  readonly finding: string;
}

export interface MetricCoverage {
  readonly metric: AnomalyMetric;
  /** Checked days the vendor reports this count for. */
  readonly daysWithData: number;
  /** Checked days, including inferred silent days, that had a usable baseline. */
  readonly daysTested: number;
  readonly testable: boolean;
  /** Why no day could be tested. `null` when at least one was. */
  readonly reason: string | null;
}

export interface AnomalyOptions {
  readonly metrics: readonly AnomalyMetric[];
  readonly threshold: number;
  readonly baselineDays: number;
  readonly minBaselinePoints: number;
  /** A day whose count and baseline mean are both under this is not judged. Defaults to `MIN_COUNT`. */
  readonly minCount?: number | undefined;
  /** The first day that is tested. Earlier days only feed baselines. */
  readonly firstDay: string;
  /** The last day that is tested, including a day with no row. */
  readonly lastDay: string;
}

export interface AnomalyScan {
  /** Newest first, then the largest break first. */
  readonly anomalies: readonly Anomaly[];
  readonly metrics: readonly MetricCoverage[];
}

export interface Anomalies extends AnomalyScan {
  /** The campaign's ref, or `workspace`. */
  readonly scope: string;
  /** The days checked. */
  readonly period: DayRange;
  readonly threshold: number;
}

interface Point {
  readonly date: string;
  readonly value: number;
}

interface MetricScan {
  readonly anomalies: Anomaly[];
  readonly coverage: MetricCoverage;
}

const reasonFor = (metric: AnomalyMetric, daysWithData: number): string =>
  daysWithData === 0
    ? `The vendor reports no ${metric} count for these days.`
    : "Too few earlier days with data to form a baseline.";

/** Judges one day against its baseline. `null` when the day is not unusual. */
const judge = (
  metric: AnomalyMetric,
  point: Point,
  baseline: readonly number[],
  threshold: number
): Anomaly | null => {
  const center = round(mean(baseline)) ?? 0;
  const score = zScore(point.value, baseline);

  const shared = {
    baselineMean: center,
    baselinePoints: baseline.length,
    date: point.date,
    direction: point.value > center ? ("above" as const) : ("below" as const),
    metric,
    value: point.value,
  };

  // A flat baseline has no standard deviation, so z is undefined. A day that
  // differs from it is still a break, and is said to be judged that way.
  if (score === null) {
    return point.value === baseline[0]
      ? null
      : {
          ...shared,
          finding: `${metric} was ${point.value} on ${point.date}, against ${spoken(center)} on each of the ${baseline.length} earlier baseline points (a flat baseline has no z-score: any other count is flagged).`,
          judgedBy: "flat_baseline",
          zScore: null,
        };
  }

  return Math.abs(score) < threshold
    ? null
    : {
        ...shared,
        finding: `${metric} was ${point.value} on ${point.date}, against an average of ${spoken(center)} over the ${baseline.length} earlier baseline points (z = ${spoken(score)}).`,
        judgedBy: "z_score",
        zScore: round(score) ?? 0,
      };
};

const scanMetric = (
  series: readonly DayCounts[],
  metric: AnomalyMetric,
  options: AnomalyOptions
): MetricScan => {
  const byDay = new Map(series.map((day) => [day.date, day]));

  const points: Point[] = series.flatMap((day) => {
    if (day.date >= options.firstDay) {
      return [];
    }

    const value = day.counts[metric];

    return value === null ? [] : [{ date: day.date, value }];
  });

  const daysWithData = series.filter(
    (day) =>
      day.date >= options.firstDay &&
      day.date <= options.lastDay &&
      day.counts[metric] !== null
  ).length;

  const anomalies: Anomaly[] = [];
  let tested = 0;
  let stableBaseline: readonly Point[] | null = null;

  for (
    let date = options.firstDay;
    date <= options.lastDay;
    date = shiftDay(date, 1)
  ) {
    const start = shiftDay(date, -options.baselineDays);
    const recent = points.filter((point) => point.date >= start);

    // When consecutive outliers outlast the rolling window, keep the last
    // usable baseline until a normal point is observed.
    const baseline: readonly Point[] =
      recent.length >= options.minBaselinePoints
        ? recent
        : (stableBaseline ?? recent);

    const day = byDay.get(date);
    const value = day?.counts[metric];
    const missingDay = day === undefined;

    const inferredZero =
      missingDay && baseline.length >= options.minBaselinePoints;

    let point: Point | null = null;

    if (value !== undefined && value !== null) {
      point = { date, value };
    } else if (inferredZero) {
      point = { date, value: 0 };
    }

    if (point === null) {
      continue;
    }

    const minCount = options.minCount ?? MIN_COUNT;
    const baselineValues = baseline.map((earlier) => earlier.value);

    // Too few to tell a break from noise: tested, never flagged.
    const tooSmall =
      point.value < minCount && (mean(baselineValues) ?? 0) < minCount;

    if (baselineValues.length >= options.minBaselinePoints) {
      tested += 1;

      const anomaly = tooSmall
        ? null
        : judge(metric, point, baselineValues, options.threshold);

      if (anomaly === null) {
        points.push(point);
        stableBaseline = null;
      } else {
        anomalies.push(anomaly);
        stableBaseline ??= baseline;
      }
    } else {
      points.push(point);
    }
  }

  return {
    anomalies,
    coverage: {
      daysTested: tested,
      daysWithData,
      metric,
      reason: tested > 0 ? null : reasonFor(metric, daysWithData),
      testable: tested > 0,
    },
  };
};

/**
 * The workspace's days on an adapter with no workspace stats: every campaign
 * listed, up to `MAX_CAMPAIGNS`, each read by day, added up. The answer is `derived`,
 * and its requests are the listing's and each campaign's.
 */
const campaignDays = async (
  context: InsightContext,
  range: DayRange
): Promise<DayCounts[]> => {
  const { outbound } = context;

  const listed = await readCapped(
    context,
    (room) => outbound.campaigns.listAll({ max: room }),
    { input: null, max: MAX_CAMPAIGNS, what: "campaigns" }
  );

  const results = await context.each(
    listed.items,
    async (campaign) =>
      await outbound
        .campaign(campaign.ref)
        .stats({ by: "day", from: range.from, to: range.to }),
    "campaigns"
  );

  const metas = results.map((result) => result.meta);

  const added: StatsResult = {
    meta: {
      complete: metas.every((meta) => meta.complete),
      evidence: "derived",
      fetchedAt: metas[0]?.fetchedAt ?? new Date(context.now).toISOString(),
      notes: [...new Set(metas.flatMap((meta) => meta.notes))],
      provider: outbound.provider,
      requests: metas.reduce((sum, meta) => sum + meta.requests, 0),
      stale: metas.some((meta) => meta.stale),
      throttledMs: metas.reduce((sum, meta) => sum + meta.throttledMs, 0),
      workspaceId: outbound.workspaceId,
    },
    rows: results.flatMap((result) => result.rows),
  };

  context.note(
    `The adapter has no workspace stats, so each day is the ${plural(results.length, "campaign")} read added up, a lead in two of them counted in both${listed.capped ? ", not every campaign" : ""}.`
  );

  return daysOf(context.rows(added));
};

/** How far a day broke, for sorting. A break from a flat baseline has no z-score and sorts first. */
const sizeOf = (anomaly: Anomaly): number =>
  anomaly.zScore === null ? Number.POSITIVE_INFINITY : Math.abs(anomaly.zScore);

/** Holds each day's count to the days before it. `series` is oldest first and includes the baseline days. */
export const findAnomalies = (
  series: readonly DayCounts[],
  options: AnomalyOptions
): AnomalyScan => {
  const scans = [...new Set(options.metrics)].map((metric) =>
    scanMetric(series, metric, options)
  );

  return {
    anomalies: scans
      .flatMap((scan) => scan.anomalies)
      .toSorted(
        (left, right) =>
          right.date.localeCompare(left.date) ||
          descending(sizeOf(left), sizeOf(right))
      ),
    metrics: scans.map((scan) => scan.coverage),
  };
};

export const anomalies = defineInsight({
  description:
    "Days that broke from trend, for one campaign or the whole workspace: each of the last `days` complete days is held to the `baseline_days` before it, and a daily count `threshold` standard deviations or more from the baseline mean is returned, newest first, with its value, the baseline mean, the z-score, the direction and how it was judged. Use it to spot an outage, a bounce spike or a reply surge. Missing rows are zero with a usable baseline; null counts stay unknown. Costs a stats request; without workspace stats, one per campaign.",
  inputSchema: input,
  key: "anomalies",
  cost: (values, price) =>
    values.campaign === null && price.capabilities["stats.workspace"] === false
      ? price.list("campaigns.list", MAX_CAMPAIGNS) +
        price.campaigns(MAX_CAMPAIGNS) * price.one("stats")
      : price.one("stats"),
  name: "anomalies",
  needs: ["stats.byDay"],
  // The whole workspace is read from workspace stats where the adapter has
  // them, otherwise from every campaign's; a campaign from its own.
  needsFor: (options, capabilities) =>
    options.campaign === null && capabilities["stats.workspace"] !== false
      ? ["stats.workspace"]
      : ["stats.campaign"],
  next: "Use campaign_diagnosis on the campaign, or bounce_watch when the break is in bounces.",
  run: async (context, options) => {
    const zone = await context.zone();
    const period = lastDays(context.now, options.days, 0, zone);
    await context.vendorDays(period);

    const range = {
      from: shiftDay(period.from, -options.baseline_days),
      to: period.to,
    };

    // Under a campaign scope the workspace's stats are already the scope's
    // campaigns added up.
    const series =
      options.campaign === null &&
      context.scope === null &&
      context.outbound.capabilities["stats.workspace"] === false
        ? await campaignDays(context, range)
        : await readDaily(context, options.campaign, range);

    const checkedRows = series.filter(
      (day) => day.date >= period.from && day.date <= period.to
    );

    const missingDays =
      options.days - new Set(checkedRows.map((day) => day.date)).size;

    if (missingDays > 0) {
      context.note(
        `The vendor returned no daily row for ${plural(missingDays, "checked day")} of ${options.days}; these days are treated as zero only for metrics with at least ${options.min_baseline_points} earlier data points. A missing count in a returned row stays unknown, matching the runway pace assumption.`
      );
    }

    const answer: Anomalies = {
      ...findAnomalies(series, {
        baselineDays: options.baseline_days,
        firstDay: period.from,
        metrics: options.metrics,
        minBaselinePoints: options.min_baseline_points,
        minCount: options.min_count,
        threshold: options.threshold,
        lastDay: period.to,
      }),
      period,
      scope:
        options.campaign === null
          ? "workspace"
          : refOf(context.outbound, options.campaign),
      threshold: options.threshold,
    };

    return answer;
  },
});
