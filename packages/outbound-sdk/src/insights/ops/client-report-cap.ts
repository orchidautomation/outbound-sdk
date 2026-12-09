// The parts of client_report that say what a request cap stopped: the
// unusual-days read, the note naming the phase and the campaigns left out,
// and the sections left out with their reasons.

import { plural } from "../../internal/numbers.ts";
import type { InsightContext } from "../define.ts";
import { findAnomalies } from "./anomalies.ts";
import type { Anomaly } from "./anomalies.ts";
import { named, readDaily, shiftDay } from "./shared.ts";
import type { CampaignLabel, DayRange, ToolLeftOut } from "./shared.ts";

interface AnomalyOptions {
  readonly anomaly_threshold: number;
  readonly baseline_days: number;
  readonly days: number;
  readonly min_baseline_points: number;
}

export interface AnomaliesRead {
  /** `null` when the adapter cannot serve them, or a request cap stopped the read. */
  readonly anomalies: Anomaly[] | null;
  /** `true` when a request cap stopped the read. */
  readonly stopped: boolean;
}

export const readAnomalies = async (
  context: InsightContext,
  period: DayRange,
  options: AnomalyOptions
): Promise<AnomaliesRead> => {
  const { capabilities } = context.outbound;

  if (
    capabilities["stats.byDay"] === false ||
    capabilities["stats.workspace"] === false
  ) {
    return { anomalies: null, stopped: false };
  }

  // Through `each`, so a request cap that stops this read leaves the rest of
  // the report to be answered, not thrown away.
  const [series] = await context.each(
    [period],
    async () =>
      await readDaily(context, null, {
        from: shiftDay(period.from, -options.baseline_days),
        to: period.to,
      }),
    "workspace daily stats"
  );

  if (series === undefined) {
    return { anomalies: null, stopped: true };
  }

  const checkedRows = series.filter(
    (day) => day.date >= period.from && day.date <= period.to
  );

  const missingDays =
    options.days - new Set(checkedRows.map((day) => day.date)).size;

  if (missingDays > 0) {
    context.note(
      `The vendor returned no daily row for ${plural(missingDays, "day")} of ${options.days} checked days; these days are treated as zero only for metrics with at least ${options.min_baseline_points} earlier data points. A missing count in a returned row stays unknown, matching the runway pace assumption.`
    );
  }

  return {
    anomalies: [
      ...findAnomalies(series, {
        baselineDays: options.baseline_days,
        firstDay: period.from,
        lastDay: period.to,
        metrics: ["sent", "replied", "bounced"],
        minBaselinePoints: options.min_baseline_points,
        threshold: options.anomaly_threshold,
      }).anomalies,
    ],
    stopped: false,
  };
};

/** Tools whose workspace totals a request cap stopped: they can serve them, and have none. */
export const stoppedTools = (
  context: InsightContext,
  tools: readonly ToolLeftOut[]
): boolean =>
  tools.some(
    ({ counts, tool }) =>
      counts === null &&
      context.outbound.workspace(tool).capabilities["stats.workspace"] !== false
  );

/**
 * Whether a request cap stopped a section before its first campaign: its own
 * read came back at 0 of N, or the periods read 0 of the campaigns listed and
 * left it nothing to read. A section the adapter cannot serve keeps its own
 * reason.
 */
export const unreached = (
  served: boolean,
  phase: { readonly read: number; readonly of: number },
  periodsCut: boolean
): boolean => served && (periodsCut || (phase.of > 0 && phase.read === 0));

/**
 * One note when a request cap stopped the report: the first phase that came
 * back short, and the campaigns whose stats it left out of the totals.
 */
export const capNote = (
  context: InsightContext,
  stop: {
    readonly campaignsLeftOut: readonly CampaignLabel[];
    readonly listed: number;
    readonly phases: readonly string[];
  }
): void => {
  const [phase] = stop.phases;

  if (phase === undefined) {
    return;
  }

  const { campaignsLeftOut, listed } = stop;

  context.note(
    `A request cap stopped client_report at ${phase}.${
      campaignsLeftOut.length === 0
        ? ""
        : ` Totals, top, bottom and bounce problems cover the ${listed - campaignsLeftOut.length} of ${listed} campaigns listed. Left out: ${named(campaignsLeftOut.map((campaign) => campaign.campaignName))}.`
    }`
  );
};

const NOT_REACHED = "not read, a request cap stopped the run before them.";

const reasonOf = (stopped: boolean, cannot: string): string =>
  stopped ? NOT_REACHED : cannot;

/** The sections left out, each with its reason. */
export const leftOutOf = (parts: {
  readonly anomalies: unknown;
  readonly anomaliesStopped: boolean;
  readonly runways: unknown;
  readonly runwaysStopped: boolean;
  readonly skipped: unknown;
  readonly skippedStopped: boolean;
  readonly scoped: boolean;
}): string[] => [
  ...(parts.anomalies === null
    ? [
        `Unusual days: ${
          parts.scoped
            ? "they are workspace-wide, so a campaign scope leaves them out."
            : reasonOf(
                parts.anomaliesStopped,
                "the adapter has no workspace stats by day."
              )
        }`,
      ]
    : []),
  ...(parts.runways === null
    ? [
        `Campaigns running out of leads: ${reasonOf(parts.runwaysStopped, "the adapter cannot list a campaign's leads or has no stats by day.")}`,
      ]
    : []),
  ...(parts.skipped === null
    ? [
        `Campaigns with many skipped leads: ${reasonOf(parts.skippedStopped, "the adapter does not report how many of a campaign's leads were skipped.")}`,
      ]
    : []),
];
