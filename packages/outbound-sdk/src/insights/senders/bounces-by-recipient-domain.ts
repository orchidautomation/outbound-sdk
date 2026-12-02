// bounces_by_recipient_domain: which recipient domains bounce. It groups the
// leads a scope covers by the domain of their email address and counts the
// leads each vendor says bounced. Nothing outside the vendor is asked.

import { z } from "zod";

import type { TimeRange } from "../../internal/adapter.ts";
import type { Lead } from "../../internal/entities.ts";
import type { LocalTimezone } from "../../internal/local-day.ts";
import { plural } from "../../internal/numbers.ts";
import { defineInsight } from "../define.ts";
import type { InsightContext } from "../define.ts";
import { rangeFields, timezoneField } from "../fields.ts";
import { readCappedFlag } from "../people/read.ts";
import { rate, wilson } from "../stats.ts";
import { groupLeads, recipientDomain } from "./recipient-domains.ts";
import type { BounceStatus } from "./recipient-domains.ts";

/** `min_leads` when none is given. */
export const DEFAULT_MIN_LEADS = 20;

const input = z.object({
  ...timezoneField,
  ...rangeFields,
  max_leads: z
    .number()
    .int()
    .min(1)
    .max(20_000)
    .default(5000)
    .describe(
      "The most leads to read. A vendor request returns about 50 to 100 leads. A read stopped here covers part of the leads, and the answer says so."
    ),
  min_leads: z
    .number()
    .int()
    .min(1)
    .default(DEFAULT_MIN_LEADS)
    .describe(
      "A domain with fewer leads whose bounce status is known than this is too small to judge, and is listed apart"
    ),
});

type Input = z.infer<typeof input>;

export interface RecipientDomain {
  readonly domain: string;
  /** Leads at the domain whose bounce status the vendor reports. The rate is divided by this. */
  readonly leads: number;
  readonly bounced: number;
  /** `bounced` over `leads`. `null` when no lead has a known status. */
  readonly rate: number | null;
  /** The 95% Wilson interval of `rate`. */
  readonly low: number | null;
  readonly high: number | null;
}

export interface UnknownProvider {
  readonly provider: string;
  /** Leads with an email address whose bounce status this tool does not report. */
  readonly leads: number;
  readonly reason: string;
}

export interface RecipientBounces {
  /** Domains with enough leads to judge, worst bounce rate first. */
  readonly domains: readonly RecipientDomain[];
  /** Domains with fewer leads than `min_leads`, worst first. Their rates are weak. */
  readonly tooFew: readonly RecipientDomain[];
  /** Leads with an email address whose bounce status no vendor reported. They are not clean. */
  readonly unknown: {
    readonly leads: number;
    readonly providers: readonly UnknownProvider[];
  };
  readonly totals: {
    readonly leadsRead: number;
    /** Leads with an address and a known status, which the domains add up to. */
    readonly checked: number;
    readonly bounced: number | null;
    readonly rate: number | null;
    readonly unknown: number;
    /** Leads with no email address, which cannot be placed at a domain. */
    readonly noEmail: number;
    readonly domains: number;
    readonly tooFew: number;
  };
  readonly minLeads: number;
}

/** Why a tool's leads cannot be counted as bounced or not, or `null` when they can. */
const whyUnknown = (leads: readonly Lead[]): string | null => {
  const states = new Set(leads.map((lead) => lead.bounced));

  if (!states.has(true) && !states.has(false)) {
    return "This tool reports no bounce status for its leads.";
  }

  // A tool that marks a lead bounced, leaves the rest unknown and never marks
  // one clean: dividing by the unknown would give a bouncing domain 100%. A
  // tool whose every lead bounced has nothing unknown, so it is read as it is.
  return states.has(true) && states.has(null) && !states.has(false)
    ? "This tool marks a lead bounced when it bounced and says nothing otherwise, so a rate cannot be told from it."
    : null;
};

const statusOf = (
  lead: Lead,
  unreadable: ReadonlyMap<string, string>
): BounceStatus => {
  if (unreadable.has(lead.provider) || lead.bounced === null) {
    return "unknown";
  }

  return lead.bounced ? "bounced" : "clean";
};

const toDomain = (
  domain: string,
  statuses: readonly BounceStatus[]
): RecipientDomain => {
  const leads = statuses.length;
  const bounced = statuses.filter((status) => status === "bounced").length;
  const interval = wilson(bounced, leads);

  return {
    bounced,
    domain,
    high: interval?.high ?? null,
    leads,
    low: interval?.low ?? null,
    rate: rate(bounced, leads),
  };
};

/** Worst first: highest rate, then the most leads, then by name so the order is fixed. */
const worstFirst = (left: RecipientDomain, right: RecipientDomain): number =>
  (right.rate ?? -1) - (left.rate ?? -1) ||
  right.leads - left.leads ||
  left.domain.localeCompare(right.domain);

/** The instants `from` and `to` cover: local days in `zone`, UTC days without one. */
const range = (options: Input, zone: LocalTimezone | null): TimeRange => {
  const start = (day: string): string =>
    zone === null
      ? `${day}T00:00:00.000Z`
      : new Date(zone.bounds(day).start).toISOString();

  const end = (day: string): string =>
    zone === null
      ? `${day}T23:59:59.999Z`
      : new Date(zone.bounds(day).end - 1).toISOString();

  return {
    since: options.from === null ? undefined : start(options.from),
    until: options.to === null ? undefined : end(options.to),
  };
};

/** Notes what the reader should know about a tool whose bounce status is read with a caveat. */
const noteCaveats = (context: InsightContext, leads: readonly Lead[]): void => {
  if (leads.some((lead) => lead.provider === "smartlead")) {
    context.note(
      "Smartlead marks a lead bounced when its status is BLOCKED, which also covers leads on the block list that were never sent to, so its bounce counts can be too high."
    );
  }
};

export const bouncesByRecipientDomain = defineInsight({
  description:
    "Which recipient domains bounce: the leads in scope grouped by the domain of their email address, each domain with its leads, bounced count and bounce rate with a Wilson interval, worst first. Domains with too few leads to judge are listed apart. Leads whose bounce status the tool does not report, and leads with no email address, are counted apart and never as clean. Reads only vendor data, with no DNS lookup. Costs one request per page of leads read, up to max_leads.",
  inputSchema: input,
  key: "bouncesByRecipientDomain",
  // A masked address keeps no domain to group by, and a hashed one none either.
  maskedOut: ({ fields }) =>
    fields.includes("email")
      ? "email addresses, whose domain it groups leads by"
      : null,
  cost: (values, price) => price.list("leads.list", values.max_leads),
  scales: "max_leads",
  name: "bounces_by_recipient_domain",
  needs: ["leads.list"],
  next: "Use bounce_watch for the campaigns and senders behind the bounces, and domain_health on the senders it names.",
  run: async (context, options) => {
    const { outbound } = context;
    const { min_leads: minLeads } = options;

    const ranged = options.from !== null || options.to !== null;
    const window = range(options, ranged ? await context.zone() : null);

    const read = await readCappedFlag(
      context,
      (cap) => outbound.leads.listAll({ max: cap, ...window }),
      options.max_leads,
      "leads",
      "max_leads"
    );

    const leads = read.items;
    noteCaveats(context, leads);

    const providers = new Map<string, Lead[]>();

    for (const lead of leads) {
      providers.set(lead.provider, [
        ...(providers.get(lead.provider) ?? []),
        lead,
      ]);
    }

    const unreadable = new Map(
      [...providers].flatMap(([provider, own]) => {
        const reason = whyUnknown(own);

        return reason === null ? [] : [[provider, reason] as const];
      })
    );

    const { groups, ungrouped } = groupLeads(leads, recipientDomain);
    const unknownBy = new Map<string, number>();
    const rows: RecipientDomain[] = [];

    for (const [domain, group] of groups) {
      const known: BounceStatus[] = [];

      for (const lead of group) {
        const status = statusOf(lead, unreadable);

        if (status === "unknown") {
          unknownBy.set(lead.provider, (unknownBy.get(lead.provider) ?? 0) + 1);
        } else {
          known.push(status);
        }
      }

      if (known.length > 0) {
        rows.push(toDomain(domain, known));
      }
    }

    const unknownProviders: UnknownProvider[] = [...unknownBy]
      .map(([provider, count]) => ({
        leads: count,
        provider,
        reason:
          unreadable.get(provider) ??
          "Some of this tool's leads carry no bounce status.",
      }))
      .toSorted((left, right) => left.provider.localeCompare(right.provider));

    const unknown = unknownProviders.reduce((sum, each) => sum + each.leads, 0);

    if (unknown > 0) {
      context.note(
        `${plural(unknown, "lead")} with an email address ${unknown === 1 ? "has" : "have"} no known bounce status and ${unknown === 1 ? "is" : "are"} left out of every rate, not counted as clean: ${unknownProviders.map((each) => `${each.provider} (${each.leads})`).join(", ")}.`
      );
    }

    const judged = rows.filter((row) => row.leads >= minLeads);
    const checked = rows.reduce((sum, row) => sum + row.leads, 0);

    const bounced = rows.reduce((sum, row) => sum + row.bounced, 0);

    const answer: RecipientBounces = {
      domains: judged.toSorted(worstFirst),
      minLeads,
      tooFew: rows.filter((row) => row.leads < minLeads).toSorted(worstFirst),
      totals: {
        bounced: checked === 0 ? null : bounced,
        checked,
        domains: judged.length,
        leadsRead: leads.length,
        noEmail: ungrouped.length,
        rate: rate(bounced, checked),
        tooFew: rows.length - judged.length,
        unknown,
      },
      unknown: { leads: unknown, providers: unknownProviders },
    };

    return answer;
  },
});
