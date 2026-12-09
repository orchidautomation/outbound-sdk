// The arithmetic behind segment_signals: what each lead's outcome is, and how
// a set of leads becomes a group with counts, rates and evidence. Kept apart
// from the insight's definition so each file does one job.

import type { Evidence, Lead, Reply } from "../../internal/entities.ts";
import { measure } from "../ops/shared.ts";
import type { Measured } from "../ops/shared.ts";
import { autoOnlyRefs, refsOf } from "./auto-replies.ts";
import {
  hasHumanReply,
  hasReplied,
  isAutoReplied,
  isWrongPerson,
  positiveOf,
} from "./read.ts";

/** One lead's outcome: `null` where the vendor does not say. */
export interface Outcome {
  readonly contacted: boolean;
  readonly replied: boolean | null;
  readonly positive: boolean | null;
  readonly wrongPerson: boolean | null;
  readonly leftCompany: boolean | null;
  /** `true` when a fixed rule, not a field the vendor sets, decided a count. */
  readonly derived: boolean;
}

export interface SegmentGroup {
  /** The field value as it is most often spelled, the list ref, or the domain. */
  readonly value: string;
  /** The list's name; lists only. `null` when it could not be read. */
  readonly name?: string | null;
  readonly leads: number;
  /** What the rates divide by: leads contacted, or all leads when the tool does not say who was contacted. */
  readonly basis: "contacted" | "leads";
  readonly base: number;
  /** `insufficient` when `base` is under `min_group_size`: counts only, no rates. */
  readonly status: "insufficient" | "ok";
  /** People who replied, automatic replies not counted. `null` when the tool reports no reply state. */
  readonly replied: number | null;
  readonly positive: number | null;
  readonly wrongPerson: number | null;
  readonly leftCompany: number | null;
  readonly replyRate: Measured | null;
  readonly positiveRate: Measured | null;
  readonly evidence: Evidence;
}

export interface SegmentDimension {
  /** Best first, at most `limit`. */
  readonly groups: readonly SegmentGroup[];
  readonly groupsTotal: number;
  /** Groups too small to judge, of `groupsTotal`. */
  readonly insufficient: number;
  /** Leads with no value for this dimension. */
  readonly ungrouped: number;
}

/** What outcomes are told, for every lead of the read. */
export interface OutcomeRules {
  readonly labels: readonly string[];
  /** `false` when the tool reports no interest label, so positive and wrong person are unknown. */
  readonly interestKnown: boolean;
  /** `null` when no replies were read. */
  readonly replies: readonly Reply[] | null;
}

const refsOfLeftCompany = (replies: readonly Reply[]): ReadonlySet<string> =>
  new Set(
    replies.flatMap((reply) =>
      reply.leftCompany === true && reply.leadRef !== null
        ? [reply.leadRef]
        : []
    )
  );

const replyStateKnown = (lead: Lead): boolean =>
  lead.replied !== null || lead.engagement !== null;

const wasContacted = (lead: Lead): boolean =>
  hasReplied(lead) || (lead.engagement?.lastContactedAt ?? null) !== null;

/**
 * Each lead's outcome, counted per person: a lead whose only replies are
 * automatic (an out-of-office, a bounce notice) did not reply.
 */
export const outcomesOf = (
  leads: readonly Lead[],
  rules: OutcomeRules
): ReadonlyMap<string, Outcome> => {
  const autoOnly = autoOnlyRefs(rules.replies ?? [], leads);
  const left = refsOfLeftCompany(rules.replies ?? []);

  return new Map(
    leads.map((lead) => {
      const refs = refsOf(lead);

      const automatic =
        isAutoReplied(lead) || refs.some((ref) => autoOnly.has(ref));

      const human = hasHumanReply(lead) && !automatic;

      const leftCompany =
        rules.replies === null ? null : refs.some((ref) => left.has(ref));

      const positive = rules.interestKnown
        ? positiveOf(lead, rules.labels) === true && !automatic
        : null;

      const wrongPerson = rules.interestKnown ? isWrongPerson(lead) : null;

      return [
        lead.ref,
        {
          contacted: wasContacted(lead),
          derived:
            (hasReplied(lead) && automatic) ||
            leftCompany === true ||
            wrongPerson === true ||
            (positive === true && lead.interest === null),
          leftCompany,
          positive,
          replied: replyStateKnown(lead) ? human : null,
          wrongPerson,
        },
      ] as const;
    })
  );
};

const countOf = (
  outcomes: readonly Outcome[],
  pick: (outcome: Outcome) => boolean | null
): number | null =>
  outcomes.every((outcome) => pick(outcome) === null)
    ? null
    : outcomes.filter((outcome) => pick(outcome) === true).length;

export interface GroupOptions {
  readonly min: number;
  /** `true` when `max_leads` stopped the lead read, so every group is a sample. */
  readonly sampled: boolean;
  /**
   * `true` when some lead of the whole read has a contact time, so the tool
   * says who was contacted. A vendor that reports engagement without contact
   * times (EmailBison) would otherwise count only the leads that replied.
   */
  readonly contactKnown: boolean;
}

/** Whether any lead read reports when it was last contacted. */
export const contactReported = (leads: readonly Lead[]): boolean =>
  leads.some((lead) => (lead.engagement?.lastContactedAt ?? null) !== null);

/** One group's counts, rates and evidence. */
export const groupOf = (
  value: string,
  leads: readonly Lead[],
  outcomes: ReadonlyMap<string, Outcome>,
  options: GroupOptions,
  name?: string | null
): SegmentGroup => {
  const own = leads.flatMap((lead) => outcomes.get(lead.ref) ?? []);

  const known =
    options.contactKnown && leads.every((lead) => lead.engagement !== null);

  const base = known
    ? own.filter((each) => each.contacted).length
    : leads.length;

  const status = base < options.min ? "insufficient" : "ok";
  const replied = countOf(own, (each) => each.replied);
  const positive = countOf(own, (each) => each.positive);

  let evidence: Evidence = "exact";

  if (options.sampled) {
    evidence = "sampled";
  } else if (own.some((each) => each.derived)) {
    evidence = "derived";
  }

  const group: SegmentGroup = {
    base,
    basis: known ? "contacted" : "leads",
    evidence,
    leads: leads.length,
    leftCompany: countOf(own, (each) => each.leftCompany),
    positive,
    positiveRate:
      status === "ok" && positive !== null ? measure(positive, base) : null,
    replied,
    replyRate:
      status === "ok" && replied !== null ? measure(replied, base) : null,
    status,
    value,
    wrongPerson: countOf(own, (each) => each.wrongPerson),
  };

  return name === undefined ? group : { ...group, name };
};

/** Groups that can be judged first, best reply rate (by its lower bound) first, then the groups too small to judge. */
const best = (left: SegmentGroup, right: SegmentGroup): number =>
  Number(left.status === "insufficient") -
    Number(right.status === "insufficient") ||
  (right.replyRate?.low ?? -1) - (left.replyRate?.low ?? -1) ||
  right.base - left.base ||
  left.value.localeCompare(right.value);

/** A dimension from its groups, ranked and cut to `limit`. */
export const dimensionOf = (
  groups: readonly SegmentGroup[],
  ungrouped: number,
  limit: number
): SegmentDimension => ({
  groups: groups.toSorted(best).slice(0, limit),
  groupsTotal: groups.length,
  insufficient: groups.filter((group) => group.status === "insufficient")
    .length,
  ungrouped,
});
