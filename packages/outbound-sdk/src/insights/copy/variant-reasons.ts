// variant_test's sender check, wording: how a step's reason reads once its
// variants are known to have gone out through uneven senders.

import { plural } from "../../internal/numbers.ts";
import { noun } from "../../internal/plural.ts";

const IMBALANCE = "the variants did not go out through the same senders";

export const percentOf = (share: number): string =>
  `${Math.round(share * 100)}%`;

/** A tested step's own fields the check reads and rewrites. */
export interface Judged {
  readonly verdict: string;
  readonly leader: string | null;
  readonly reason: string;
  readonly variants: readonly {
    readonly variantKey: string;
    readonly rate: number | null;
    readonly enoughData: boolean;
  }[];
}

/** The sentence that closes a reason: how many variants had too little data to compare. */
export const leftOut = (skipped: number): string =>
  skipped === 0
    ? ""
    : ` ${plural(skipped, "variant")} with too little data ${noun(skipped, "was", "were")} left out.`;

/** Whether a step's verdict is a winner that went out through uneven senders. */
export const inDoubt = (
  verdict: string,
  comparability: string | null
): boolean =>
  verdict === "winner" &&
  (comparability === "spillover" || comparability === "not_comparable");

/**
 * A step's reason once its senders are known to differ: a winner is no longer
 * called clear, and a gap that is still chance says the senders differ too.
 */
export const reasonInDoubt = (
  step: Judged,
  reasons: readonly string[],
  alpha: number
): string => {
  const [first = ""] = reasons;
  const skipped = step.variants.filter((each) => !each.enoughData).length;

  if (step.verdict === "winner") {
    const rate = step.variants.find(
      (each) => each.variantKey === step.leader
    )?.rate;

    const percent =
      rate === null || rate === undefined ? "" : ` (${percentOf(rate)})`;

    return `Variant ${step.leader}${percent} leads every other variant by more than chance at alpha ${alpha}, but ${IMBALANCE}. ${first} This is not a clear winner: the gap may come from deliverability, not copy.${leftOut(skipped)}`;
  }

  return step.verdict === "no_difference_yet"
    ? `${step.reason} The variants also went out through uneven senders. ${first}`
    : step.reason;
};
