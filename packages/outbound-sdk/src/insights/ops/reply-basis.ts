// What a reply rate divides by, the same for every row of an answer: leads
// contacted or messages sent, by the range and by what the rows report.

import type { InsightContext } from "../define.ts";

/** What a reply rate divides by: leads contacted or messages sent. */
export type ReplyBasis = "contacted" | "sent";

/** The counts a basis is chosen from. */
export interface BasisCounts {
  readonly sent: number | null;
  readonly contacted: number | null;
  readonly replied: number | null;
}

/**
 * What a rate over several rows divides replies by, the same for every row:
 * leads contacted, unless a row has replies and messages sent but no lead
 * contacted (its leads were first contacted before the range, so only
 * follow-ups went out), when it is messages sent. A row that does not
 * report the basis is left out of the rate, never divided by another count.
 */
export const replyBasisAcross = (rows: readonly BasisCounts[]): ReplyBasis =>
  rows.some(
    (row) =>
      (row.contacted ?? 0) === 0 && (row.replied ?? 0) > 0 && row.sent !== null
  )
    ? "sent"
    : "contacted";

/**
 * What a rate over several rows divides replies by when the range is bounded
 * by `from` or `to`: messages sent when every row reports them, the rule
 * `periodBasis` uses. Replies in a window also answer leads first contacted
 * before it, so the window's leads contacted can be far fewer than its
 * replies and a rate per lead can pass 100%. Without a range, or when a row
 * reports no sends, it is `replyBasisAcross`.
 */
/** Whether `from` or `to` bounds the range. */
export const isRanged = (range: {
  readonly from?: string | null;
  readonly to?: string | null;
}): boolean =>
  (range.from !== undefined && range.from !== null) ||
  (range.to !== undefined && range.to !== null);

export const rangeBasisAcross = (
  rows: readonly BasisCounts[],
  range: {
    readonly from?: string | null;
    readonly to?: string | null;
  }
): ReplyBasis =>
  isRanged(range) && rows.length > 0 && rows.every((row) => row.sent !== null)
    ? "sent"
    : replyBasisAcross(rows);

/**
 * What two periods divide replies by, the same for both: messages sent when
 * both report them, since replies in a week answer messages sent that week
 * to leads first contacted weeks before, so a week's leads contacted can be
 * far fewer than its replies. Otherwise leads contacted for both, so the
 * two rates are never over different bases.
 */
export const periodBasis = (
  current: BasisCounts,
  previous: BasisCounts
): ReplyBasis =>
  current.sent !== null && previous.sent !== null ? "sent" : "contacted";

/** The rate's name, to start a sentence: "Replies per message sent". */
export const RATE_WORDS: Readonly<Record<ReplyBasis, string>> = {
  contacted: "Replies per lead contacted",
  sent: "Replies per message sent",
};

/** Says why rates over several campaigns divide replies by messages sent, when they do. */
export const noteSentBasis = (
  context: InsightContext,
  basis: ReplyBasis,
  ranged = false
): void => {
  if (basis === "sent") {
    context.note(
      ranged
        ? "Reply rates divide by messages sent, not leads contacted, for every campaign: replies in a date range also answer leads contacted before it, so a rate per lead can pass 100%."
        : "Reply rates divide by messages sent, not leads contacted, for every campaign: a campaign has replies in the range but contacted no new lead in it."
    );
  }
};

/** Why a test could not be made on a rate over 100%, to add to a finding. */
export const OVER_ONE_HUNDRED =
  "a rate is over 100% (more replies than what they are divided by), so no test applies";
