// pipeline_forecast: the leads a campaign has left and what they should
// produce. An estimate, and it says so.

import { z } from "zod";

import type { Campaign, Lead, LeadStatus } from "../../internal/entities.ts";
import { plural } from "../../internal/numbers.ts";
import { noun } from "../../internal/plural.ts";
import {
  newLeadsPerDay,
  paceWindow,
  runwayOf,
  runwayStatus,
  splitActive,
} from "../../internal/runway.ts";
import type { Runway, RunwayState } from "../../internal/runway.ts";
import { readCapped } from "../capped.ts";
import type { Capped } from "../capped.ts";
import { defineInsight } from "../define.ts";
import type { InsightContext } from "../define.ts";
import { timezoneField } from "../fields.ts";
import { percent, round, spoken } from "../stats.ts";
import { labelOf, ratesOf, readDaily, readTotals } from "./shared.ts";
import type { CampaignLabel, Measured } from "./shared.ts";

const input = z.object({
  ...timezoneField,
  campaign: z.string().min(3).describe("The campaign's ref or name"),
  days: z
    .number()
    .int()
    .min(1)
    .max(60)
    .default(7)
    .describe("How many complete days, ending yesterday, set the daily pace"),
  max_leads: z
    .number()
    .int()
    .min(1)
    .max(50_000)
    .default(2000)
    .describe("The most leads to read. A page of leads is one request."),
});

/** A figure with the range the 95% interval of the rate gives. */
export interface Estimate {
  readonly expected: number | null;
  readonly low: number | null;
  readonly high: number | null;
}

export interface PipelineForecast extends CampaignLabel {
  /** Always `true`: every figure below `remaining` is a projection, not a count. */
  readonly estimate: true;
  readonly leadsRead: number;
  /** `false` when `max_leads` stopped the read, so `remaining` is a minimum. */
  readonly leadsComplete: boolean;
  readonly byStatus: Readonly<Record<LeadStatus, number>>;
  /** Leads still active in the campaign: not replied, bounced, unsubscribed, paused, skipped or finished. */
  readonly remaining: number;
  /**
   * Active leads whose sequence has not started: no step sent, no contact.
   * `null` when the vendor reports neither for any lead read.
   */
  readonly notStarted: number | null;
  /** Active leads partway through the sequence. `null` with `notStarted`. */
  readonly inSequence: number | null;
  /**
   * New leads started per day over the last `days`: the daily `contacted`
   * count, never emails sent. `null` when the vendor has no daily contacted count.
   */
  readonly dailyContactRate: number | null;
  /**
   * `draining`, `stalled` (leads left to start but no pace), `out_of_leads`
   * (none left to start) or `unknown` (the leads left were not all counted).
   * The `lead_runway` tool (an AI tool from `outbound-sdk/tools` and `outbound mcp`,
   * not an insight) returns the same state. Always set by the insight;
   * optional so a value built by hand stays valid.
   */
  readonly runwayState?: RunwayState;
  /**
   * `notStarted` (or `remaining` when that is `null`) divided by
   * `dailyContactRate`. `null` when the pace is `null` or 0, or the leads
   * left are unknown (the cap stopped the read, or a lead's status is
   * unknown). The `lead_runway` tool returns the same figure as `runwayDays`.
   */
  readonly daysLeft: number | null;
  /** The campaign's reply rate so far, over its whole history. */
  readonly replyRate: Measured;
  readonly positiveRate: Measured;
  readonly expectedReplies: Estimate;
  readonly expectedPositive: Estimate;
  readonly assumptions: readonly string[];
  readonly finding: string;
}

const countStatuses = (leads: readonly Lead[]): Record<LeadStatus, number> => {
  const counts: Record<LeadStatus, number> = {
    active: 0,
    bounced: 0,
    completed: 0,
    paused: 0,
    replied: 0,
    skipped: 0,
    unknown: 0,
    unsubscribed: 0,
  };

  for (const lead of leads) {
    counts[lead.status] += 1;
  }

  return counts;
};

const times = (leads: number, share: number | null): number | null =>
  share === null ? null : round(leads * share);

const project = (leads: number, measured: Measured): Estimate => ({
  expected: times(leads, measured.rate),
  high: times(leads, measured.high),
  low: times(leads, measured.low),
});

/** New leads contacted per day over the last `days`, or `null` when it cannot be known. */
const paceOf = async (
  context: InsightContext,
  campaign: string,
  days: number
): Promise<number | null> => {
  if (context.outbound.capabilities["stats.byDay"] === false) {
    context.note(
      "Days of sending left were not estimated: the adapter has no stats by day."
    );

    return null;
  }

  const window = paceWindow(context.now, days, await context.zone());
  await context.vendorDays(window);
  const series = await readDaily(context, campaign, window);

  return newLeadsPerDay(
    series.map((day) => day.counts),
    days
  );
};

const ASSUMPTIONS = [
  "Every remaining lead is contacted.",
  "Remaining leads reply at the rate the campaign has had so far; leads already partway through the sequence may reply less.",
  "The daily pace of new leads started stays what it was over the recent days. Days with no report count as none started.",
];

interface Left {
  readonly remaining: number;
  readonly complete: boolean;
  readonly runway: Runway;
}

const describe = (
  { complete, remaining, runway }: Left,
  forecast: Estimate
): string => {
  if (runway.state === "out_of_leads") {
    return remaining === 0
      ? "No leads are left to contact; add leads to keep the campaign sending."
      : `No new leads are left to start; ${plural(runway.inSequence ?? remaining, "lead")} ${noun(runway.inSequence ?? remaining, "is", "are")} finishing the sequence. Add leads to keep the campaign starting new ones.`;
  }

  const leads = `${complete ? "" : "At least "}${plural(remaining, "lead")} ${noun(remaining, "remains", "remain")}`;

  if (forecast.expected === null) {
    return `${leads}; replies cannot be estimated because the vendor reports no reply rate yet.`;
  }

  const [expected, low, high] = [
    forecast.expected,
    forecast.low,
    forecast.high,
  ].map((value) => spoken(value));

  // A range whose ends read the same says nothing, so it is left out.
  const range = complete && low !== high ? ` (between ${low} and ${high})` : "";

  const estimate = complete ? "about" : "at least about";

  return `${leads}; expect ${estimate} ${expected} ${noun(Number(expected), "reply", "replies")}${range}. This is an estimate.`;
};

export interface ForecastOptions {
  readonly days: number;
  readonly maxLeads: number;
  /** The input `maxLeads` came from, for the note when it stops the read. */
  readonly leadsInput: string;
  /** What `maxLeads` counts, for that note: `leads`, or `leads of a campaign`. */
  readonly leadsWhat: string;
  /**
   * Read only the active leads where the campaign's tool can list them
   * (`leads.byStatus`), since only they decide the runway. `byStatus` then
   * counts the active leads alone.
   */
  readonly activeOnly?: boolean | undefined;
}

/** The instance that owns a campaign: its own tool on a combined instance. */
const ownerOf = (context: InsightContext, campaign: Campaign) =>
  context.outbound.provider === "combined"
    ? context.outbound.workspace(`${campaign.provider}:${campaign.workspaceId}`)
    : context.outbound;

/** The leads a runway counts, and whether the read asked for the active leads alone. */
export interface RunwayLeads extends Capped<Lead> {
  /** `true` when the tool listed only the active leads (`leads.byStatus`). */
  readonly activeOnly: boolean;
}

/**
 * A campaign's leads for its runway, through the tool that owns it, up to
 * `maxLeads`: only the active ones when `activeOnly` is set and the tool can
 * list them alone. client_report, lead_runway and campaign_diagnosis read
 * through it, so they count the same leads.
 */
export const readRunwayLeads = async (
  context: InsightContext,
  campaign: Campaign,
  options: Omit<ForecastOptions, "days">
): Promise<RunwayLeads> => {
  const owner = ownerOf(context, campaign);

  const status =
    options.activeOnly === true ? runwayStatus(owner.capabilities) : undefined;

  const read = await readCapped(
    context,
    (max) => owner.campaign(campaign.ref).leads.listAll({ max, status }),
    {
      input: options.leadsInput,
      max: options.maxLeads,
      what: options.leadsWhat,
    }
  );

  return { ...read, activeOnly: status !== undefined };
};

/** How long a campaign's leads last: its leads by status and the recent pace of new leads started. */
export const readRunway = async (
  context: InsightContext,
  campaign: Campaign,
  options: ForecastOptions
) => {
  const { capped, items: leads } = await readRunwayLeads(
    context,
    campaign,
    options
  );

  const complete = !capped;
  const byStatus = countStatuses(leads);
  const split = splitActive(leads);
  const pace = await paceOf(context, campaign.ref, options.days);

  return {
    active: byStatus.active,
    byStatus,
    complete,
    leadsRead: leads.length,
    runway: runwayOf(split, byStatus, complete, pace),
    split,
  };
};

export const forecastCampaign = async (
  context: InsightContext,
  campaign: Campaign,
  options: ForecastOptions
): Promise<PipelineForecast> => {
  const {
    active: remaining,
    byStatus,
    complete,
    leadsRead,
    runway,
    split,
  } = await readRunway(context, campaign, options);

  const rates = ratesOf(
    await readTotals(context, campaign.ref, { from: null, to: null })
  );

  const replies = project(remaining, rates.replyRate);
  const positives = project(remaining, rates.positiveRate);

  const expectedReplies = complete ? replies : { ...replies, high: null };

  const expectedPositive = complete ? positives : { ...positives, high: null };

  return {
    ...labelOf(campaign),
    assumptions: [
      ...ASSUMPTIONS,
      `The reply rate so far is ${percent(rates.replyRate.rate)}, from ${rates.replyRate.count === null ? "an unknown number of replies" : plural(rates.replyRate.count, "reply", "replies")} over ${rates.replyRate.of ?? "unknown"}.`,
    ],
    byStatus,
    dailyContactRate: runway.pace,
    daysLeft: runway.daysLeft,
    estimate: true,
    expectedPositive,
    expectedReplies,
    finding: describe({ complete, remaining, runway }, expectedReplies),
    inSequence: split.inSequence,
    leadsComplete: complete,
    leadsRead,
    notStarted: split.notStarted,
    positiveRate: rates.positiveRate,
    remaining,
    replyRate: rates.replyRate,
    runwayState: runway.state,
  };
};

export const pipelineForecast = defineInsight({
  description:
    "The leads one campaign has left and what they should produce: leads by status, the active leads split into not yet started and partway through the sequence, the days until none is left to start at the recent pace (the figure lead_runway gives), and the replies and positive replies to expect at the campaign's reply rate so far, each with a low and a high figure from the 95% interval. Use it to decide when to load more leads. Costs one request per page of leads, plus two stats requests.",
  inputSchema: input,
  key: "pipelineForecast",
  cost: (values, price) =>
    price.one("campaigns.get") +
    price.list("leads.list", values.max_leads) +
    price.one("stats") +
    (price.capabilities["stats.byDay"] === false ? 0 : price.one("stats")),
  scales: "max_leads",
  name: "pipeline_forecast",
  needs: ["leads.byCampaign", "stats.campaign"],
  next: "Use client_report to see every campaign that is running out of leads.",
  run: async (context, options) => {
    const campaign = context.one(
      await context.outbound.campaigns.get(options.campaign)
    );

    return await forecastCampaign(context, campaign, {
      days: options.days,
      leadsInput: "max_leads",
      leadsWhat: "leads",
      maxLeads: options.max_leads,
    });
  },
});
