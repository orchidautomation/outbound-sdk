// segment_signals: which kinds of leads in one campaign reply. It groups the
// campaign's leads by the value of each usable custom field, by the list they
// came from and by company domain, and counts each person once.

import { z } from "zod";

import type { Lead } from "../../internal/entities.ts";
import { confirmCampaign } from "../campaign.ts";
import { maskingOf } from "../checks.ts";
import { defineInsight } from "../define.ts";
import type { InsightContext } from "../define.ts";
import { refOf } from "../ref.ts";
import { groupLeads } from "../senders/recipient-domains.ts";
import { hasReplied, positiveLabelsField, readCappedFlag } from "./read.ts";
import { analyseFields, domainOf } from "./segment-fields.ts";
import type { DomainSources, SkippedField } from "./segment-fields.ts";
import { dimensionOf, groupOf, outcomesOf } from "./segment-groups.ts";
import type {
  Outcome,
  SegmentDimension,
  SegmentGroup,
} from "./segment-groups.ts";
import { readReplies } from "./segment-read.ts";

const input = z.object({
  campaign: z
    .string()
    .min(1)
    .describe("The campaign's ref (provider:workspace:id) or name"),
  limit: z
    .number()
    .int()
    .min(1)
    .max(500)
    .default(20)
    .describe(
      "How many groups to list for each field, the lists and the domains. The counts cover all of them."
    ),
  max_leads: z
    .number()
    .int()
    .min(1)
    .max(20_000)
    .default(2000)
    .describe(
      "The most leads to read. A vendor request returns about 50 to 100 leads. A read stopped here covers part of the campaign, and the answer says so."
    ),
  max_replies: z
    .number()
    .int()
    .min(1)
    .max(20_000)
    .default(2000)
    .describe(
      "The most replies to read, to tell an automatic reply from a person's and to find who left the company"
    ),
  max_values: z
    .number()
    .int()
    .min(2)
    .max(500)
    .default(25)
    .describe(
      "A custom field with more different values than this is skipped: free text, names and ids are not segments"
    ),
  min_coverage: z
    .number()
    .min(0)
    .max(1)
    .default(0.3)
    .describe(
      "A custom field set on a smaller share of the leads than this is skipped, from 0 to 1"
    ),
  min_group_size: z
    .number()
    .int()
    .min(1)
    .default(20)
    .describe(
      "A group with fewer leads than this (leads contacted, where the tool says who was) is too small to judge and is listed with counts and no rates"
    ),
  positive_labels: positiveLabelsField,
});

type Input = z.infer<typeof input>;

export interface SegmentField extends SegmentDimension {
  readonly key: string;
  /** Leads with a value for the field, over leads read. */
  readonly coverage: {
    readonly count: number;
    readonly of: number;
    readonly rate: number | null;
  };
}

export interface SegmentSignals {
  /** Always the campaign's ref. */
  readonly campaign: string;
  /** Custom fields that could be grouped by, best covered first. */
  readonly fields: readonly SegmentField[];
  /** Custom fields not grouped by, each with its reason. */
  readonly skippedFields: readonly SkippedField[];
  /** `null` when the tool names no list on a lead. */
  readonly lists: SegmentDimension | null;
  /** `null` when no lead field the redact plugin leaves readable holds a company domain. */
  readonly domains: SegmentDimension | null;
  readonly totals: {
    readonly leadsRead: number;
    readonly moreLeadsExist: boolean;
    /** `null` when replies were not read. */
    readonly repliesRead: number | null;
    /** Leads whose only replies were automatic: not counted as replied. */
    readonly autoOnly: number;
    readonly replied: number | null;
    readonly positive: number | null;
    readonly wrongPerson: number | null;
    readonly leftCompany: number | null;
  };
  readonly minGroupSize: number;
  readonly minCoverage: number;
  readonly maxValues: number;
}

interface Read {
  readonly leads: readonly Lead[];
  readonly outcomes: ReadonlyMap<string, Outcome>;
  readonly options: { readonly min: number; readonly sampled: boolean };
  readonly limit: number;
}

const fieldGroups = (read: Read, values: Input): SegmentField[] =>
  analyseFields(read.leads, {
    maxValues: values.max_values,
    minCoverage: values.min_coverage,
  }).usable.map((usable) => ({
    coverage: {
      count: usable.leadsWithValue,
      of: read.leads.length,
      rate: usable.coverage,
    },
    key: usable.key,
    ...dimensionOf(
      [...usable.byValue].map(([folded, own]) =>
        groupOf(
          usable.spelling.get(folded) ?? folded,
          own,
          read.outcomes,
          read.options
        )
      ),
      usable.without,
      read.limit
    ),
  }));

/** Names of the account's lists by ref, when the tool lists them. */
const listNames = async (
  context: InsightContext
): Promise<ReadonlyMap<string, string>> => {
  const { outbound } = context;

  if (!outbound.capabilities["lists.list"]) {
    return new Map();
  }

  const lists = await context.all(
    outbound.lists.listAll({ max: 500 }),
    "500 lists"
  );

  return new Map(lists.map((list) => [list.ref, list.name]));
};

const listGroups = async (
  context: InsightContext,
  read: Read
): Promise<SegmentDimension | null> => {
  const { outbound } = context;

  if (outbound.fields.lead["listRef"] === false) {
    context.note(
      `${outbound.provider} names no list on a campaign's lead, so leads are not grouped by list.`
    );

    return null;
  }

  const { groups, ungrouped } = groupLeads(
    read.leads,
    (lead) => lead.listRef ?? null
  );

  if (groups.size === 0) {
    context.note("No lead read names the list it came from.");

    return dimensionOf([], ungrouped.length, read.limit);
  }

  const names = await listNames(context);

  const found: SegmentGroup[] = [...groups].map(([ref, own]) =>
    groupOf(ref, own, read.outcomes, read.options, names.get(ref) ?? null)
  );

  return dimensionOf(found, ungrouped.length, read.limit);
};

/** The lead fields the redact plugin leaves readable, for the company domain. */
const sourcesOf = (context: InsightContext): DomainSources => {
  const masked = maskingOf(context.outbound)?.fields ?? [];

  return {
    email: !masked.includes("email"),
    website: !masked.includes("company"),
  };
};

const domainGroups = (
  context: InsightContext,
  read: Read
): SegmentDimension | null => {
  const sources = sourcesOf(context);

  if (!sources.email && !sources.website) {
    context.note(
      "The redact plugin masks email addresses and company fields, so leads are not grouped by domain."
    );

    return null;
  }

  if (!sources.email || !sources.website) {
    context.note(
      `The redact plugin masks ${sources.email ? "company fields" : "email addresses"}, so a lead's domain comes from ${sources.email ? "its email address" : "its website"} alone.`
    );
  }

  const { groups, ungrouped } = groupLeads(read.leads, (lead) =>
    domainOf(lead, sources)
  );

  return dimensionOf(
    [...groups].map(([domain, own]) =>
      groupOf(domain, own, read.outcomes, read.options)
    ),
    ungrouped.length,
    read.limit
  );
};

export const segmentSignals = defineInsight({
  description:
    "Which kinds of leads in one campaign reply. Groups the campaign's leads by the value of each usable custom field, by the list they came from and by company domain. Each group has its leads, the people who replied (an automatic reply is not a person replying), positive replies, wrong-person and left-company outcomes, and reply and positive rates with a 95% interval, or insufficient with counts and no rates when too small. Custom fields that are objects or arrays, set on few leads or unique per lead are listed as skipped with the reason. Costs one request per page of leads and of replies, and one for the lists.",
  inputSchema: input,
  key: "segmentSignals",
  // A masked custom value cannot be grouped on; a hash still tells values apart.
  maskedOut: ({ fields, strategy }) =>
    strategy === "mask" && fields.includes("custom")
      ? "custom fields, whose values it groups leads by"
      : null,
  cost: (values, price) =>
    price.list("leads.list", values.max_leads) +
    price.upTo(1) * price.one("campaigns.get") +
    price.upTo(1) * price.list("replies.list", values.max_replies) +
    price.upTo(1) * price.list("lists.list", 500),
  scales: "max_leads",
  name: "segment_signals",
  needs: ["leads.byCampaign"],
  next: "Use hot_leads for who to call first, and personalization_gaps for the leads with an empty field.",
  run: async (context, values) => {
    const { outbound } = context;

    const read = await readCappedFlag(
      context,
      (cap) => outbound.campaign(values.campaign).leads.listAll({ max: cap }),
      values.max_leads,
      "leads of a campaign",
      "max_leads"
    );

    // An empty read may be an unknown campaign, which is refused rather than answered with nothing.
    if (read.items.length === 0) {
      await confirmCampaign(context, values.campaign);
    }

    const replies = await readReplies(context, values);

    const outcomes = outcomesOf(read.items, {
      interestKnown: outbound.fields.lead["interest"] !== false,
      labels: values.positive_labels,
      replies,
    });

    const state: Read = {
      leads: read.items,
      limit: values.limit,
      options: { min: values.min_group_size, sampled: read.capped },
      outcomes,
    };

    const total = groupOf("all", read.items, outcomes, state.options);

    const answer: SegmentSignals = {
      campaign: refOf(outbound, values.campaign),
      domains: domainGroups(context, state),
      fields: fieldGroups(state, values),
      lists: await listGroups(context, state),
      maxValues: values.max_values,
      minCoverage: values.min_coverage,
      minGroupSize: values.min_group_size,
      skippedFields: analyseFields(read.items, {
        maxValues: values.max_values,
        minCoverage: values.min_coverage,
      }).skipped,
      totals: {
        autoOnly: read.items.filter(
          (lead) =>
            hasReplied(lead) && outcomes.get(lead.ref)?.replied === false
        ).length,
        leadsRead: read.items.length,
        leftCompany: total.leftCompany,
        moreLeadsExist: read.capped,
        positive: total.positive,
        repliesRead: replies?.length ?? null,
        replied: total.replied,
        wrongPerson: total.wrongPerson,
      },
    };

    return answer;
  },
});
