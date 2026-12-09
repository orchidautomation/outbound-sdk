// What hot_leads reads before it scores: the replies within the window, the
// leads labelled positive, the leads behind those replies, and, where the
// vendor cannot filter by interest or the caller asks, the lead list itself.

import type {
  Lead,
  LeadEngagement,
  Reply,
  ReplyCategory,
} from "../../internal/entities.ts";
import { OutboundError } from "../../internal/errors.ts";
import { emailAddress } from "../../internal/json.ts";
import type { ListAll } from "../../internal/outbound/api.ts";
import { makeRef, parseRef } from "../../internal/ref.ts";
import { confirmCampaign } from "../campaign.ts";
import { maskingOf } from "../define.ts";
import type { InsightContext } from "../define.ts";
import { wasCutShort } from "../tracked-reads.ts";
import { ADDRESSES_MASKED, addressesMasked, refsOf } from "./auto-replies.ts";

const DAY = 86_400_000;

/** The most addresses one lookup of many asks for. */
const LOOKUP_BATCH = 100;

/** Reply categories that do not make a lead worth calling. */
const NOT_ENGAGED: ReadonlySet<ReplyCategory> = new Set<ReplyCategory>([
  "bounce",
  "ooo",
  "unsubscribe",
]);

/** The labels the vendor's positive filter returns (`leads.byInterest`), lowercased. */
const VENDOR_POSITIVE: ReadonlySet<string> = new Set([
  "interested",
  "meeting booked",
  "meeting completed",
  "won",
]);

/** What the reads take from the input. */
export interface ReadInput {
  readonly campaign: string | null;
  readonly include_engagement_only: boolean;
  readonly limit: number;
  readonly max_leads: number;
  readonly max_replies: number;
  readonly positive_labels: readonly string[];
  readonly recency_days: number;
}

/**
 * Whether a reply is the lead's: it names the lead, and when both say which
 * campaign, the same one. One person is one record per campaign, so a reply
 * in one campaign says nothing about the record in another.
 */
const belongs = (lead: Lead, reply: Reply): boolean =>
  reply.leadRef !== null &&
  refsOf(lead).includes(reply.leadRef) &&
  (reply.campaignRef === null ||
    lead.campaignRef === null ||
    reply.campaignRef === lead.campaignRef);

export interface Candidates {
  /** Every lead read, each once. */
  readonly leads: readonly Lead[];
  /** The replies read within `recency_days`, `null` when none could be read. */
  readonly replies: readonly Reply[] | null;
  /** Leads read because they replied within `recency_days`. */
  readonly fromReplies: number;
  /** Leads that replied within `recency_days` and could not be read, probably deleted. */
  readonly unreadable: number;
  /** `true` when `max_leads` stopped a lead listing with more leads left. */
  readonly moreLeadsExist: boolean;
}

/** The replies within `recency_days`, newest first, read to the window's start or `max_replies`. */
const windowReplies = async (
  context: InsightContext,
  values: ReadInput
): Promise<Reply[] | null> => {
  const { outbound } = context;

  if (!outbound.capabilities["replies.list"]) {
    context.note(
      "This tool cannot list replies, so leads were ranked from the lead records alone."
    );

    return null;
  }

  const since = context.now - values.recency_days * DAY;

  const range =
    outbound.capabilities["replies.since"] === false
      ? {}
      : { since: new Date(since).toISOString() };

  const read = await context.all(
    values.campaign === null
      ? outbound.replies.listAll({ max: values.max_replies, ...range })
      : outbound
          .campaign(values.campaign)
          .replies.listAll({ max: values.max_replies, ...range }),
    {
      input: "max_replies",
      max: values.max_replies,
      what: "replies within recency_days",
    }
  );

  return read
    .filter(
      (reply) => reply.sentAt !== null && Date.parse(reply.sentAt) >= since
    )
    .toSorted((left, right) =>
      (right.sentAt ?? "").localeCompare(left.sentAt ?? "")
    );
};

/** The leads the vendor labels positive, by its own filter. */
const positiveLeads = async (
  context: InsightContext,
  { campaign, max_leads: max }: ReadInput
) => {
  const { outbound } = context;

  const walk =
    campaign === null
      ? outbound.leads.listAll({ interest: "positive", max })
      : outbound
          .campaign(campaign)
          .leads.listAll({ interest: "positive", max });

  const leads = await context.all(walk, {
    input: "max_leads",
    max,
    what: "leads labelled positive",
  });

  return { capped: walk.truncated || wasCutShort(leads), leads };
};

/** The leads that clicked a link, up to `max_leads`, where the vendor can list them. */
const clickedLeads = async (
  context: InsightContext,
  { campaign, max_leads: max }: ReadInput
) => {
  const { outbound } = context;

  const walk =
    campaign === null
      ? outbound.leads.listAll({ clicked: true, max })
      : outbound.campaign(campaign).leads.listAll({ clicked: true, max });

  const leads = await context.all(walk, {
    input: "max_leads",
    max,
    what: "leads that clicked a link",
  });

  return { capped: walk.truncated || wasCutShort(leads), leads };
};

/** The lead list in the vendor's order, up to `max_leads`. */
const listedLeads = async (
  context: InsightContext,
  { campaign, max_leads: max }: ReadInput
) => {
  const { outbound } = context;

  const walk =
    campaign === null
      ? outbound.leads.listAll({ max })
      : outbound.campaign(campaign).leads.listAll({ max });

  const leads = await context.all(walk, {
    input: "max_leads",
    max,
    what: campaign === null ? "leads" : "leads of a campaign",
  });

  return { capped: walk.truncated || wasCutShort(leads), leads };
};

/**
 * The ref a reply names its lead by: its leadRef, or, where the vendor found
 * no lead for it (a lead deleted since), a ref made of the address it names,
 * so the lead is still looked for and counted as unreadable when it is gone.
 */
const leadOfReply = (reply: Reply): string | null =>
  reply.leadRef ??
  (reply.leadEmail === null || reply.leadEmail === undefined
    ? null
    : makeRef(reply.provider, reply.workspaceId, reply.leadEmail));

/** The ref each engaged reply names, newest first, with the campaign of its newest reply. */
const repliedRefs = (
  replies: readonly Reply[],
  campaign: string | null,
  listed: readonly Lead[]
): Map<string, string | null> => {
  const refs = new Map<string, string | null>();

  for (const reply of replies) {
    const ref = leadOfReply(reply);

    if (
      ref !== null &&
      reply.isAuto !== true &&
      !NOT_ENGAGED.has(reply.category) &&
      (campaign === null || reply.campaignRef === campaign) &&
      !refs.has(ref) &&
      !listed.some((lead) => belongs(lead, reply))
    ) {
      refs.set(ref, reply.campaignRef);
    }
  }

  return refs;
};

/**
 * One record per person: the one in the campaign of the person's newest
 * reply, else the first. A lookup returns one record per campaign, and a
 * person is told apart by the ref the replies name them by, which carries
 * the tool and the workspace.
 */
const byAddress = (
  found: readonly Lead[],
  campaigns: ReadonlyMap<string, string | null>
): Lead[] => {
  const chosen = new Map<string, Lead>();

  for (const lead of found) {
    const ref = refsOf(lead).find((each) => campaigns.has(each));

    if (ref !== undefined) {
      const wanted = campaigns.get(ref);
      const kept = chosen.get(ref);

      if (
        kept === undefined ||
        (kept.campaignRef !== wanted && lead.campaignRef === wanted)
      ) {
        chosen.set(ref, lead);
      }
    }
  }

  return [...chosen.values()];
};

type Resolves = (token: string) => "email" | "linkedin" | null;

const isToken = (value: string | undefined): boolean =>
  value?.startsWith("redacted:") ?? false;

/**
 * The address a lead is looked up by: the one its replies name in
 * `leadEmail`, or the ref's own id where that is an address, or the redact
 * plugin's token for one, which the plugin puts back on the call to the
 * vendor; `null` when there is none.
 */
const address = (
  ref: string,
  resolves: Resolves,
  emails: ReadonlyMap<string, string>
): string | null => {
  for (const value of [emails.get(ref), parseRef(ref)?.sourceId]) {
    const found =
      emailAddress(value) ??
      (value !== undefined && resolves(value) === "email" ? value : null);

    if (found !== null) {
      return found;
    }
  }

  return null;
};

/** Where a redact token stands in for an address, whether the plugin can put it back. */
const readable = (
  ref: string,
  resolves: Resolves,
  emails: ReadonlyMap<string, string>
): boolean => {
  const id = parseRef(ref)?.sourceId ?? ref;

  return (
    (!isToken(id) || resolves(id) !== null) &&
    (!isToken(emails.get(ref)) || address(ref, resolves, emails) !== null)
  );
};

/** The address each reply names its lead by, by the reply's leadRef. */
const emailsOf = (replies: readonly Reply[]): Map<string, string> =>
  new Map(
    replies.flatMap((reply) => {
      const ref = leadOfReply(reply);

      return ref === null ||
        reply.leadEmail === null ||
        reply.leadEmail === undefined
        ? []
        : [[ref, reply.leadEmail] as const];
    })
  );

/** Reads the leads named by address in batches. */
const lookUp = async (
  context: InsightContext,
  addresses: readonly string[],
  campaign: string | null
): Promise<Lead[]> => {
  const found: Lead[] = [];

  const byToken = addressesMasked(context)
    ? maskingOf(context.outbound)?.leadsByToken
    : undefined;

  // A masked address is read through redact, which holds its value.
  const list = (emails: readonly string[]): ListAll<Lead> => {
    if (byToken !== undefined) {
      return byToken(emails, campaign);
    }

    return campaign === null
      ? context.outbound.leads.listAll({ emails })
      : context.outbound.campaign(campaign).leads.listAll({ emails });
  };

  for (let at = 0; at < addresses.length; at += LOOKUP_BATCH) {
    // oxlint-disable-next-line no-await-in-loop -- one batch at a time keeps the rate budget even.
    const page = await context.all(
      list(addresses.slice(at, at + LOOKUP_BATCH))
    );

    found.push(...page);
  }

  return found;
};

/**
 * The leads behind replies within the window that no listing read. A reply
 * that names its lead by address is looked up with many others at once where
 * the tool can (`leads.lookupMany`); any other is read by ref, the newest
 * `limit` of them.
 */
const repliedLeads = async (
  context: InsightContext,
  values: ReadInput,
  replies: readonly Reply[],
  listed: readonly Lead[]
): Promise<{ leads: Lead[]; unreadable: number }> => {
  const { outbound } = context;
  const masking = maskingOf(outbound);
  const resolves: Resolves = masking?.resolves ?? (() => null);
  const replied = repliedRefs(replies, values.campaign, listed);
  const emails = emailsOf(replies);

  // A masked address redact cannot put back would reach the vendor as a token.
  const wanted = addressesMasked(context)
    ? new Map([...replied].filter(([ref]) => readable(ref, resolves, emails)))
    : replied;

  if (wanted.size < replied.size) {
    context.partial(
      `${ADDRESSES_MASKED} leads that replied within recency_days and were not otherwise listed were not looked for.`
    );
  }

  if (wanted.size === 0) {
    return { leads: [], unreadable: 0 };
  }

  const many = outbound.capabilities["leads.lookupMany"] === true;

  const byAddressRefs = many
    ? [...wanted.keys()].filter(
        (ref) => address(ref, resolves, emails) !== null
      )
    : [];

  const addresses = [
    ...new Set(
      byAddressRefs.flatMap((ref) => address(ref, resolves, emails) ?? [])
    ),
  ];

  const byRef = [...wanted.keys()].filter(
    (ref) => !many || address(ref, resolves, emails) === null
  );

  if (!outbound.capabilities["leads.get"] && byRef.length > 0) {
    context.partial(
      "This tool cannot read one lead, so leads that replied and were not listed were not scored."
    );
  }

  const read = outbound.capabilities["leads.get"]
    ? byRef.slice(0, values.limit)
    : [];

  if (byRef.length > read.length && read.length > 0) {
    context.partial(
      `Read the ${read.length} leads that replied most recently and were not listed (limit); ${byRef.length - read.length} more were not scored.`
    );
  }

  const found = byAddress(
    await lookUp(context, addresses, values.campaign),
    wanted
  );

  const one =
    read.length === 0
      ? { errors: [], results: [] }
      : await outbound.leads.getMany(read);

  const [costliest] = one.results.toSorted(
    (left, right) => right.value.meta.requests - left.value.meta.requests
  );

  if (costliest !== undefined) {
    context.one(costliest.value);
  }

  return {
    leads: [...found, ...one.results.map(({ value }) => value)],
    unreadable:
      byAddressRefs.filter(
        (ref) => !found.some((lead) => refsOf(lead).includes(ref))
      ).length + one.errors.length,
  };
};

const NO_ENGAGEMENT: LeadEngagement = {
  clicks: null,
  lastContactedAt: null,
  lastOpenedAt: null,
  lastRepliedAt: null,
  opens: null,
  replies: null,
  repliedStepIndex: null,
  stepIndex: null,
};

/**
 * The lead with what its replies in the window say: at least that many
 * replies, and the newest of them as its last reply when its record reports
 * none or an older one. A vendor whose lead records carry no counts
 * (HeyReach) gets recency and a count this way, and its interest class
 * where the vendor keeps one on the lead and the record has none.
 */
const withReplies = (lead: Lead, replies: readonly Reply[]): Lead => {
  const all = replies.filter((reply) => belongs(lead, reply));

  // A category the vendor keeps on the lead, not on one reply (HeyReach's
  // auto-tag), is the lead's when its record carries no label.
  const labelled =
    lead.interest === null && lead.interestCategory === null
      ? all.find(
          (reply) =>
            reply.categorySource === "lead" && reply.category !== "unknown"
        )
      : undefined;

  const classed =
    labelled === undefined
      ? lead
      : { ...lead, interestCategory: labelled.category };

  const mine = all.filter(
    (reply) => reply.isAuto !== true && !NOT_ENGAGED.has(reply.category)
  );

  const [newest] = mine;

  if (newest === undefined) {
    return classed;
  }

  const engagement = lead.engagement ?? NO_ENGAGEMENT;
  const last = engagement.lastRepliedAt;

  return {
    ...classed,
    engagement: {
      ...engagement,
      lastRepliedAt:
        last === null || (newest.sentAt ?? "") > last ? newest.sentAt : last,
      replies: Math.max(engagement.replies ?? 0, mine.length),
    },
  };
};

const distinct = (leads: readonly Lead[]): Lead[] => [
  ...new Map(leads.map((lead) => [lead.ref, lead])).values(),
];

// Only a walk finds a label the vendor's positive filter does not return.
const walksList = (filtered: boolean, values: ReadInput): boolean =>
  !filtered ||
  values.include_engagement_only ||
  values.positive_labels.some(
    (label) => !VENDOR_POSITIVE.has(label.trim().toLowerCase())
  );

// A walk that was not cut short already saw every lead, clickers included.
const readsClicked = (
  { capabilities }: InsightContext["outbound"],
  { campaign }: ReadInput,
  fullWalk: boolean
): boolean =>
  capabilities["leads.byClick"] === true &&
  (campaign !== null || capabilities["leads.list"]) &&
  !fullWalk;

/**
 * Every lead hot_leads scores. Candidates come from the signal: the replies
 * within `recency_days`, the leads the vendor labels positive and, where the
 * vendor can filter by clicks, the leads that clicked a link. The lead list is
 * walked as well where the vendor cannot filter by interest, or when
 * `include_engagement_only` asks for leads with only opens or clicks.
 */
export const readCandidates = async (
  context: InsightContext,
  values: ReadInput
): Promise<Candidates> => {
  const { outbound } = context;
  const filtered = outbound.capabilities["leads.byInterest"] === true;
  const walk = walksList(filtered, values);

  // Refused before any read, so an unsupported call costs nothing.
  if (
    walk &&
    values.campaign === null &&
    !outbound.capabilities["leads.list"]
  ) {
    throw new OutboundError(
      "Unsupported",
      `hot_leads needs a campaign here: the ${outbound.provider} adapter cannot list every lead (leads.list)`,
      { provider: outbound.provider }
    );
  }

  const replies = await windowReplies(context, values);

  // An unknown campaign has no replies either, which would read as nobody
  // engaged; it is told apart before any other read.
  const confirmed =
    values.campaign !== null && (replies === null || replies.length === 0);

  if (confirmed && values.campaign !== null) {
    await confirmCampaign(context, values.campaign);
  }

  const positive = filtered
    ? await positiveLeads(context, values)
    : { capped: false, leads: [] };

  const walked = walk
    ? await listedLeads(context, values)
    : { capped: false, leads: [] };

  const clicked = readsClicked(outbound, values, walk && !walked.capped)
    ? await clickedLeads(context, values)
    : { capped: false, leads: [] };

  const listed = distinct([
    ...positive.leads,
    ...clicked.leads,
    ...walked.leads,
  ]);

  const extra =
    replies === null
      ? { leads: [], unreadable: 0 }
      : await repliedLeads(context, values, replies, listed);

  const leads = distinct([...listed, ...extra.leads]).map((lead) =>
    replies === null ? lead : withReplies(lead, replies)
  );

  // An unknown campaign lists no leads, which would read as nobody engaged.
  if (!confirmed && values.campaign !== null && leads.length === 0) {
    await confirmCampaign(context, values.campaign);
  }

  return {
    fromReplies: leads.length - listed.length,
    leads,
    moreLeadsExist: positive.capped || clicked.capped || walked.capped,
    replies,
    unreadable: extra.unreadable,
  };
};
