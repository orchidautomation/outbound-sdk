// period_comparison: the last N days against the N days before.

import { z } from "zod";

import type { Campaign } from "../../internal/entities.ts";
import { sumMeasured } from "../../internal/metrics.ts";
import type { MetricCounts } from "../../internal/metrics.ts";
import { campaignsReadOf, either, readCampaignsIn } from "../capped.ts";
import type { CampaignsRead, Capped } from "../capped.ts";
import { defineInsight } from "../define.ts";
import type { InsightContext } from "../define.ts";
import {
  compareRates,
  overOneHundred,
  percent,
  pText,
  round,
} from "../stats.ts";
import type { ProportionTest } from "../stats.ts";
import { OVER_ONE_HUNDRED, periodBasis, RATE_WORDS } from "./reply-basis.ts";
import {
  campaignsBasis,
  descending,
  labelOf,
  lastDays,
  listFields,
  baseIn,
  partialNote,
  ratesAcross,
  ratesOf,
  readTotals,
  toolsLeftOut,
  totalsOf,
  volumeOf,
  WORKSPACE_BASIS,
} from "./shared.ts";
import type {
  CampaignLabel,
  CountsBasis,
  DayRange,
  Rates,
  ReplyBasis,
  ToolLeftOut,
  Totals,
} from "./shared.ts";

const input = z.object({
  ...listFields("two stats requests"),
  alpha: z
    .number()
    .gt(0)
    .lt(1)
    .default(0.05)
    .describe("The p-value under which a change counts as more than chance"),
  days: z
    .number()
    .int()
    .min(1)
    .max(90)
    .default(7)
    .describe("The length of each period, in complete days ending yesterday"),
  min_sent: z
    .number()
    .int()
    .min(0)
    .default(50)
    .describe(
      "A campaign under this many sends in either period is listed apart"
    ),
});

/**
 * Counts and rates for one period, or the change between two. `null` is
 * unknown. The reply and positive reply rates are over `replyRateBasis`,
 * and `Comparison.rates` has the count and the denominator behind each.
 */
export interface PeriodNumbers extends Totals {
  /**
   * Meetings booked, where the vendor records them. `null` where it does
   * not, never opportunities or positive replies; a note says why.
   * Always set by the insight; optional so a value built by hand stays valid.
   */
  readonly meetingsBooked?: number | null;
  readonly replyRate: number | null;
  readonly positiveRate: number | null;
  readonly bounceRate: number | null;
}

export interface Comparison {
  readonly current: PeriodNumbers;
  readonly previous: PeriodNumbers;
  /**
   * What replies and positive replies are divided by, the same in both
   * periods: messages sent when both report them, since a period's replies
   * also answer leads contacted before it, and otherwise leads contacted.
   */
  readonly replyRateBasis: ReplyBasis;
  /** `current` minus `previous`, field by field. Rates change in points: 0.02 is two points. */
  readonly change: PeriodNumbers;
  /**
   * Each period's rates with the counts behind them. Over several campaigns
   * a rate counts only those that report both sides, so its `count` and
   * `of` can be less than the totals in `current` and `previous`.
   * Always set by the insight; optional so a value built by hand stays valid.
   */
  readonly rates?: { readonly current: Rates; readonly previous: Rates };
  /** The two-proportion test on the reply rate. `null` when it cannot be run. */
  readonly replyRateTest: ProportionTest | null;
  /** Whether the reply rate moved by more than chance. */
  readonly verdict: "down" | "no_real_change" | "unknown" | "up";
  readonly finding: string;
}

export interface CampaignComparison extends CampaignLabel, Comparison {}

export interface ThinCampaign extends CampaignLabel {
  readonly currentSent: number | null;
  readonly previousSent: number | null;
}

export interface PeriodComparison extends CampaignsRead {
  readonly days: number;
  readonly current: DayRange;
  readonly previous: DayRange;
  /** Largest change in reply rate first. */
  readonly campaigns: readonly CampaignComparison[];
  readonly tooFewSends: readonly ThinCampaign[];
  /** Every campaign read, added together. */
  readonly total: Comparison;
  /**
   * What `total` counts: the campaigns read, in the states asked for.
   * Always set by the insight, like `workspaceBasis` and `toolsLeftOut`;
   * optional so a value built by hand stays valid.
   */
  readonly totalBasis?: CountsBasis;
  /** The vendor's own workspace totals. `null` when the adapter has none. */
  readonly workspace: Comparison | null;
  /** What `workspace` counts: every campaign, whatever its state. `null` with `workspace`. */
  readonly workspaceBasis?: CountsBasis | null;
  /**
   * Tools of a combined instance none of whose campaigns is in `statuses`,
   * so `total` leaves them out, each with its own workspace totals for this
   * period.
   */
  readonly toolsLeftOut?: readonly ToolLeftOut[];
}

/**
 * Says why the campaigns' total and the workspace totals give different
 * reply counts for the period, so neither reads as the wrong one.
 */
export const noteRepliesApart = (
  context: InsightContext,
  campaigns: Totals,
  workspace: Totals,
  read: { readonly campaigns: number; readonly statuses: readonly string[] }
): void => {
  if (
    campaigns.replied === null ||
    workspace.replied === null ||
    campaigns.replied === workspace.replied
  ) {
    return;
  }

  context.note(
    `This period has ${campaigns.replied} replied across the ${read.campaigns === 1 ? "campaign" : `${read.campaigns} campaigns`} read (${either(read.statuses)}) and ${workspace.replied} in the workspace totals, which count every campaign whatever its state. Both count leads who replied, not reply messages.`
  );
};

/** A period's totals with the meetings the vendor records, when it does. */
type PeriodCounts = Totals & Pick<MetricCounts, "meetingsBooked">;

const numbersOf = (counts: PeriodCounts, rates: Rates): PeriodNumbers => ({
  ...totalsOf(counts),
  bounceRate: rates.bounceRate.rate,
  meetingsBooked: counts.meetingsBooked ?? null,
  positiveRate: rates.positiveRate.rate,
  replyRate: rates.replyRate.rate,
});

const minus = (current: number | null, previous: number | null) =>
  current === null || previous === null ? null : round(current - previous);

const changeOf = (
  current: PeriodNumbers,
  previous: PeriodNumbers
): PeriodNumbers => ({
  bounceRate: minus(current.bounceRate, previous.bounceRate),
  bounced: minus(current.bounced, previous.bounced),
  contacted: minus(current.contacted, previous.contacted),
  meetingsBooked: minus(
    current.meetingsBooked ?? null,
    previous.meetingsBooked ?? null
  ),
  positive: minus(current.positive, previous.positive),
  positiveRate: minus(current.positiveRate, previous.positiveRate),
  replied: minus(current.replied, previous.replied),
  replyRate: minus(current.replyRate, previous.replyRate),
  sent: minus(current.sent, previous.sent),
});

const verdictOf = (test: ProportionTest | null): Comparison["verdict"] => {
  if (test === null) {
    return "unknown";
  }

  if (!test.significant) {
    return "no_real_change";
  }

  return test.z > 0 ? "up" : "down";
};

const findingOf = (
  test: ProportionTest | null,
  moved: string,
  untested: string
): string =>
  test === null
    ? untested
    : `${moved}; ${test.significant ? "more than chance" : "within what chance would give"} (${pText(test.pValue)}).`;

const compare = (
  current: { readonly counts: PeriodCounts; readonly rates: Rates },
  previous: { readonly counts: PeriodCounts; readonly rates: Rates },
  basis: ReplyBasis,
  alpha: number
): Comparison => {
  const now = current.rates.replyRate;
  const before = previous.rates.replyRate;

  const test = compareRates(
    { successes: now.count, trials: now.of },
    { successes: before.count, trials: before.of },
    alpha
  );

  const rateName = RATE_WORDS[basis];

  const over =
    overOneHundred({ successes: now.count, trials: now.of }) ||
    overOneHundred({ successes: before.count, trials: before.of });

  const untested = over
    ? `${rateName} went from ${percent(before.rate)} to ${percent(now.rate)}, but ${OVER_ONE_HUNDRED}.`
    : `${rateName} cannot be compared: a period has no reply count or nothing to divide it by, or neither has a reply.`;

  const moved = `${rateName} went from ${percent(before.rate)} to ${percent(now.rate)}`;
  const numbers = numbersOf(current.counts, current.rates);
  const earlier = numbersOf(previous.counts, previous.rates);

  return {
    change: changeOf(numbers, earlier),
    current: numbers,
    finding: findingOf(test, moved, untested),
    previous: earlier,
    rates: { current: current.rates, previous: previous.rates },
    replyRateBasis: basis,
    replyRateTest: test,
    verdict: verdictOf(test),
  };
};

/** Compares two periods of counts: both sides, the change, and whether the reply rate really moved. */
export const comparePeriods = (
  current: PeriodCounts,
  previous: PeriodCounts,
  alpha: number
): Comparison => {
  const basis = periodBasis(current, previous);

  return compare(
    { counts: current, rates: ratesOf(current, baseIn(basis)) },
    { counts: previous, rates: ratesOf(previous, baseIn(basis)) },
    basis,
    alpha
  );
};

export interface ComparedAcross {
  readonly comparison: Comparison;
  /** The rates that leave rows out, by period. Empty when every row is in every rate. */
  readonly partial: readonly string[];
}

/**
 * Compares two periods that are each several rows added up (campaigns, or
 * the tools of a combined instance). Counts are every row's; each rate is
 * over the rows that report both sides of it.
 */
export const compareAcross = (
  current: readonly MetricCounts[],
  previous: readonly MetricCounts[],
  alpha: number
): ComparedAcross => {
  const counts = [sumMeasured(current), sumMeasured(previous)] as const;
  const basis = periodBasis(...counts);
  const now = ratesAcross(current, basis);
  const before = ratesAcross(previous, basis);

  return {
    comparison: compare(
      { counts: counts[0], rates: now.rates },
      { counts: counts[1], rates: before.rates },
      basis,
      alpha
    ),
    partial: [
      ...now.partial.map((each) => `this period's ${each}`),
      ...before.partial.map((each) => `the earlier period's ${each}`),
    ],
  };
};

export interface CampaignPeriods {
  readonly campaign: Campaign;
  readonly current: MetricCounts;
  readonly previous: MetricCounts;
}

export interface Periods {
  readonly current: DayRange;
  readonly previous: DayRange;
  readonly campaigns: readonly CampaignPeriods[];
  readonly read: CampaignsRead;
}

/**
 * The campaigns listed, each with its totals for the last `days` and the
 * `days` before: two stats requests per campaign.
 */
export const readPeriods = async (
  context: InsightContext,
  listed: Capped<Campaign>,
  days: number
): Promise<Periods> => {
  const current = lastDays(context.now, days);
  const previous = lastDays(context.now, days, 1);

  const campaigns = await context.each(
    listed.items,
    async (campaign): Promise<CampaignPeriods> => {
      const [now, before] = await Promise.all([
        readTotals(context, campaign.ref, current),
        readTotals(context, campaign.ref, previous),
      ]);

      return { campaign, current: now, previous: before };
    },
    "campaigns"
  );

  return { campaigns, current, previous, read: campaignsReadOf(listed) };
};

/** Every campaign's two periods added together. */
export const totalOf = (
  campaigns: readonly CampaignPeriods[],
  alpha: number
): ComparedAcross =>
  compareAcross(
    campaigns.map((entry) => entry.current),
    campaigns.map((entry) => entry.previous),
    alpha
  );

const counted = (flags: readonly boolean[]): number =>
  flags.filter(Boolean).length;

/**
 * Says why the total's meetingsBooked is null, or which campaigns it leaves
 * out, so a missing meetings count is never read as no meetings and never
 * replaced by opportunities or positive replies. When the two periods count
 * different campaigns, the change is null: it would set unlike totals
 * against each other. Returns the total.
 */
export const noteMeetings = (
  context: InsightContext,
  campaigns: readonly CampaignPeriods[],
  total: Comparison
): Comparison => {
  const reports = (side: "current" | "previous") =>
    campaigns.map((entry) => (entry[side].meetingsBooked ?? null) !== null);

  const now = reports("current");
  const before = reports("previous");
  const same = now.every((flag, index) => flag === before[index]);

  if (campaigns.length === 0 || (same && counted(now) === campaigns.length)) {
    return total;
  }

  if (same) {
    context.note(
      counted(now) === 0
        ? `meetingsBooked is null: no campaign read reports a count of meetings booked, and the tool's fields.metricRow.meetingsBooked says whether it records one at all. Opportunities and positive replies are not meetings, so neither stands in for it.`
        : `meetingsBooked counts only the ${counted(now)} of ${campaigns.length} campaigns that report meetings booked; the others are left out, not counted as 0.`
    );

    return total;
  }

  context.note(
    `meetingsBooked counts different campaigns in the two periods: ${counted(now)} of ${campaigns.length} this period and ${counted(before)} of ${campaigns.length} the period before, so change.meetingsBooked is null rather than a difference between unlike totals. Campaigns that do not report meetings are left out, not counted as 0.`
  );

  return { ...total, change: { ...total.change, meetingsBooked: null } };
};

/** Says why reply rates divide by leads contacted when a comparison falls back to them. */
const noteContactedBasis = (
  context: InsightContext,
  comparisons: readonly Comparison[]
): void => {
  if (
    comparisons.some((comparison) => comparison.replyRateBasis === "contacted")
  ) {
    context.note(
      "Some reply rates divide by leads contacted, since a period does not report messages sent. A period's replies also answer leads contacted before it, so those rates can run high."
    );
  }
};

/** Says in a note which rates of a total leave rows out. Returns the comparison. */
export const noted = (
  context: InsightContext,
  where: string,
  across: ComparedAcross,
  rows?: string
): Comparison => {
  if (across.partial.length > 0) {
    context.note(partialNote(where, across.partial, rows));
  }

  return across.comparison;
};

/** Every campaign added together, with the notes that say what its counts and rates leave out. */
export const notedTotal = (
  context: InsightContext,
  campaigns: readonly CampaignPeriods[],
  alpha: number,
  where = "Totals"
): Comparison => {
  const total = noteMeetings(
    context,
    campaigns,
    noted(context, where, totalOf(campaigns, alpha))
  );

  noteContactedBasis(context, [total]);

  return total;
};

interface WorkspaceRows {
  readonly current: readonly MetricCounts[];
  readonly previous: readonly MetricCounts[];
}

const readWorkspace = async (
  context: InsightContext,
  days: number
): Promise<WorkspaceRows | null> => {
  const { outbound } = context;

  if (outbound.capabilities["stats.workspace"] === false) {
    return null;
  }

  return {
    current: context.rows(await outbound.stats(lastDays(context.now, days))),
    previous: context.rows(
      await outbound.stats(lastDays(context.now, days, 1))
    ),
  };
};

const workspaceOf = (
  context: InsightContext,
  rows: WorkspaceRows | null,
  alpha: number
): Comparison | null => {
  if (rows === null) {
    context.note(
      "Workspace totals were left out: the adapter has no workspace stats. `total` adds up the campaigns read."
    );

    return null;
  }

  // A combined instance returns one row per tool, and the tools need not report the same counts.
  return noted(
    context,
    "Workspace totals",
    compareAcross(rows.current, rows.previous, alpha),
    "tools"
  );
};

export const periodComparison = defineInsight({
  description:
    "This period against the last: for each campaign, counts and rates for the last `days` complete days and the `days` before, the change in each, and whether the change in the reply rate is more than chance (a two-proportion test), sorted by the size of that change. Also the same for every campaign added together and, where the adapter has them, for the vendor's workspace totals. Use it for a weekly review. Costs two stats requests per campaign plus two for the workspace, and one for each tool left out.",
  inputSchema: input,
  key: "periodComparison",
  cost: (values, price) =>
    price.campaignsIn(new Set(values.statuses).size, values.max_campaigns) +
    2 * price.campaigns(values.max_campaigns) * price.one("stats") +
    (price.capabilities["stats.workspace"] === false
      ? 0
      : 2 * price.one("stats")),
  scales: "max_campaigns",
  name: "period_comparison",
  needs: ["stats.campaign"],
  partialOnCap: true,
  next: "Use campaign_diagnosis on the campaign whose reply rate fell the most.",
  run: async (context, options) => {
    const listed = await readCampaignsIn(
      context,
      options.statuses,
      options.max_campaigns
    );

    // Read before the campaigns, so a request cap that stops them part way leaves the workspace's totals in the answer.
    const workspace = await readWorkspace(context, options.days);
    const periods = await readPeriods(context, listed, options.days);

    const leftOut = await toolsLeftOut(
      context,
      listed.skipped,
      periods.current
    );

    const campaigns: CampaignComparison[] = [];
    const tooFewSends: ThinCampaign[] = [];

    for (const { campaign, current, previous } of periods.campaigns) {
      const sent = [volumeOf(current), volumeOf(previous)] as const;

      if (sent.some((volume) => (volume ?? -1) < options.min_sent)) {
        tooFewSends.push({
          ...labelOf(campaign),
          currentSent: sent[0],
          previousSent: sent[1],
        });
      } else {
        campaigns.push({
          ...labelOf(campaign),
          ...comparePeriods(current, previous, options.alpha),
        });
      }
    }

    const total = notedTotal(
      context,
      periods.campaigns,
      options.alpha,
      "Every campaign added together"
    );

    noteContactedBasis(context, campaigns);

    const workspaceTotals = workspaceOf(context, workspace, options.alpha);

    if (workspaceTotals !== null) {
      noteRepliesApart(context, total.current, workspaceTotals.current, {
        campaigns: periods.campaigns.length,
        statuses: options.statuses,
      });
    }

    const comparison: PeriodComparison = {
      ...periods.read,
      campaigns: campaigns.toSorted(
        (left, right) =>
          descending(
            left.change.replyRate === null
              ? null
              : Math.abs(left.change.replyRate),
            right.change.replyRate === null
              ? null
              : Math.abs(right.change.replyRate)
          ) || left.campaignName.localeCompare(right.campaignName)
      ),
      current: periods.current,
      days: options.days,
      previous: periods.previous,
      tooFewSends,
      toolsLeftOut: leftOut,
      total,
      totalBasis: campaignsBasis(periods.campaigns.length, options.statuses),
      workspace: workspaceTotals,
      workspaceBasis: workspaceTotals === null ? null : WORKSPACE_BASIS,
    };

    return comparison;
  },
});
