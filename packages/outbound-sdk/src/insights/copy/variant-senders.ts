// variant_test's sender check: whether a step's variants went out through the
// same senders and domains. A winner whose variant went mostly through one
// domain may reflect deliverability, not copy. It reads a capped sample of the
// campaign's sent messages and tallies each compared variant's sends.

import { plural } from "../../internal/numbers.ts";
import { parseRef } from "../../internal/ref.ts";
import type { InsightContext } from "../define.ts";
import { compareRates } from "../stats.ts";
import { percentOf } from "./variant-reasons.ts";
import type { Judged } from "./variant-reasons.ts";
import { readSentSample, sampleOf, whyNotRead } from "./variant-sample.ts";
import type { Send, SenderSample, SentSample } from "./variant-sample.ts";

export type Comparability = "comparable" | "not_comparable" | "spillover";

/** The share of one variant's sampled sends that went through one sender or domain. */
export interface MixShare {
  /** The sender's ref, or the domain. `null` is the sends whose domain is unknown. */
  readonly key: string | null;
  readonly sends: number;
  /** Of the variant's matched sampled sends, 0 to 1. */
  readonly share: number;
}

/** Where one variant's sampled sends came from. */
export interface SenderMix {
  /** Sampled sends that name their step, variant and sender. */
  readonly sendsRead: number;
  /** The five senders with most sends. */
  readonly senders: readonly MixShare[];
  /** The five domains with most sends. */
  readonly domains: readonly MixShare[];
  readonly senderCount: number;
  readonly domainCount: number;
}

/** What the sender check found for one step. */
export interface StepComparability {
  /** `null` when the sender mix could not be judged; the reasons say why. */
  readonly comparability: Comparability | null;
  /** At most three gaps, or the reason it could not be judged. Empty only when `comparable` with every domain known. */
  readonly comparabilityReasons: readonly string[];
  /** By variant key, for the variants that were compared. */
  readonly mixes: ReadonlyMap<string, SenderMix>;
}

/** The most senders or domains one variant's mix lists. */
const TOP = 5;

/** Fewest matched sampled sends a variant needs before its mix is judged: below it a share has a standard error over 9 points. */
export const MIX_MIN_SENDS = 30;

/** How far apart two variants' shares of one sender or domain must be to flag it, as a fraction of sends. */
export const MIX_GAP = 0.2;

/** A flagged gap must also be this unlikely by chance. */
export const MIX_ALPHA = 0.01;

/** Below this overlap in sending domains, the variants hardly share any. */
export const MIX_OVERLAP = 0.2;

/** The most gaps named in one step's reasons. */
const MAX_REASONS = 3;

const tally = (
  keys: readonly (string | null)[]
): Map<string | null, number> => {
  const counts = new Map<string | null, number>();

  for (const key of keys) {
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }

  return counts;
};

const topOf = (
  counts: ReadonlyMap<string | null, number>,
  total: number
): MixShare[] =>
  [...counts]
    .toSorted(
      ([leftKey, left], [rightKey, right]) =>
        right - left || (leftKey ?? "").localeCompare(rightKey ?? "")
    )
    .slice(0, TOP)
    .map(([key, sends]) => ({ key, sends, share: sends / total }));

interface Counted {
  readonly sends: readonly Send[];
  readonly senders: ReadonlyMap<string | null, number>;
  readonly domains: ReadonlyMap<string | null, number>;
}

const mixOf = (counted: Counted): SenderMix => ({
  domainCount: [...counted.domains.keys()].filter((key) => key !== null).length,
  domains: topOf(counted.domains, counted.sends.length),
  senderCount: counted.senders.size,
  senders: topOf(counted.senders, counted.sends.length),
  sendsRead: counted.sends.length,
});

/** `s1@d1.example` for a sender's ref, which names the address in a tool that fills it. */
const senderWords = (ref: string): string => parseRef(ref)?.sourceId ?? ref;

interface Gap {
  readonly size: number;
  readonly reason: string;
}

/**
 * The sender or domain on which two variants differ most, when the gap is at
 * least `MIX_GAP` of their sends and more than chance gives.
 */
const widestGap = (
  left: { readonly name: string; readonly counted: Counted },
  right: { readonly name: string; readonly counted: Counted },
  level: "domains" | "senders"
): Gap | null => {
  const keys = new Set([
    ...left.counted[level].keys(),
    ...right.counted[level].keys(),
  ]);

  const trials = {
    left: left.counted.sends.length,
    right: right.counted.sends.length,
  };

  let best: (Gap & { readonly key: string }) | null = null;

  for (const key of [...keys].toSorted((a, b) =>
    (a ?? "").localeCompare(b ?? "")
  )) {
    if (key !== null) {
      const here = left.counted[level].get(key) ?? 0;
      const there = right.counted[level].get(key) ?? 0;
      const size = Math.abs(here / trials.left - there / trials.right);

      const test = compareRates(
        { successes: here, trials: trials.left },
        { successes: there, trials: trials.right },
        MIX_ALPHA
      );

      if (size >= MIX_GAP && test?.significant && size > (best?.size ?? 0)) {
        const more = here / trials.left >= there / trials.right;
        const [high, low] = more ? [left, right] : [right, left];

        const share = (side: typeof left): string =>
          percentOf(
            (side.counted[level].get(key) ?? 0) / side.counted.sends.length
          );

        const where = level === "domains" ? key : senderWords(key);

        best = {
          key,
          reason: `${share(high)} of ${high.name}'s sends went through ${where} against ${share(low)} of ${low.name}'s.`,
          size,
        };
      }
    }
  }

  return best;
};

/** How much of two variants' sends share a known domain: the sum of the smaller share of each. */
const overlapOf = (left: Counted, right: Counted): number => {
  let overlap = 0;

  for (const [domain, count] of left.domains) {
    if (domain !== null) {
      overlap += Math.min(
        count / left.sends.length,
        (right.domains.get(domain) ?? 0) / right.sends.length
      );
    }
  }

  return overlap;
};

const countedOf = (sends: readonly Send[]): Counted => ({
  domains: tally(sends.map((send) => send.domain)),
  senders: tally(sends.map((send) => send.sender)),
  sends,
});

const unjudged = (
  reasons: readonly string[],
  mixes: ReadonlyMap<string, SenderMix> = new Map()
): StepComparability => ({
  comparability: null,
  comparabilityReasons: reasons,
  mixes,
});

/** A step whose sender mix was not checked, for the reason given. */
const notChecked = (reason: string): StepComparability => unjudged([reason]);

/**
 * Whether the compared variants of one step went out through the same
 * senders and domains in similar proportions. `compared` are the variants the
 * verdict compares.
 */
const judgeStep = (
  step: number,
  compared: readonly string[],
  sample: SentSample
): StepComparability => {
  if (compared.length < 2) {
    return unjudged(["No two variants of this step were compared."]);
  }

  const arms = compared.map((name) => ({
    counted: countedOf(
      sample.sends.filter((send) => send.step === step && send.variant === name)
    ),
    name,
  }));

  const mixes = new Map(arms.map((arm) => [arm.name, mixOf(arm.counted)]));

  if (sample.sendsMatched === 0) {
    return unjudged(
      [
        `None of the ${plural(sample.messagesRead, "message")} read names its sender, step and variant (0 sends matched), so which sender sent each variant is unknown.`,
      ],
      mixes
    );
  }

  const thin = arms.filter((arm) => arm.counted.sends.length < MIX_MIN_SENDS);

  if (thin.length > 0) {
    return unjudged(
      [
        ...thin.map(
          (arm) =>
            `Variant ${arm.name} has ${plural(arm.counted.sends.length, "sampled send")} that name${arm.counted.sends.length === 1 ? "s" : ""} the sender and variant; at least ${MIX_MIN_SENDS} are needed to compare the sender mix.`
        ),
        "Raise max_messages or narrow the date range.",
      ],
      mixes
    );
  }

  const gaps: Gap[] = [];
  let spread = 1;

  for (const [index, left] of arms.entries()) {
    for (const right of arms.slice(index + 1)) {
      const byDomain = widestGap(left, right, "domains");
      const bySender = widestGap(left, right, "senders");

      if (byDomain !== null) {
        gaps.push(byDomain);
      }

      // A sender gap no wider than the domain's says the same thing again.
      if (bySender !== null && bySender.size > (byDomain?.size ?? 0)) {
        gaps.push(bySender);
      }

      spread = Math.min(spread, overlapOf(left.counted, right.counted));
    }
  }

  const known = arms.some((arm) =>
    [...arm.counted.domains.keys()].some((key) => key !== null)
  );

  const unknownDomains = known
    ? []
    : [
        "This tool's sender refs are not addresses, so sending domains are unknown and only senders were compared.",
      ];

  if (gaps.length === 0) {
    return {
      comparability: "comparable",
      comparabilityReasons: unknownDomains,
      mixes,
    };
  }

  const named = gaps
    .toSorted((left, right) => right.size - left.size)
    .slice(0, MAX_REASONS)
    .map((gap) => gap.reason);

  // Variants that hardly share a sending domain cannot be told apart from the domains they used.
  const apart = known && spread < MIX_OVERLAP;

  return {
    comparability: apart ? "not_comparable" : "spillover",
    comparabilityReasons: apart
      ? [
          ...named,
          `The variants share ${percentOf(spread)} of their sending domains.`,
        ]
      : named,
    mixes,
  };
};

/** A tested step as the sender check sees it. */
export interface TestedStep extends Judged {
  readonly stepIndex: number;
}

export interface SenderCheck {
  readonly found: ReadonlyMap<number, StepComparability>;
  /** `null` when no messages were read. */
  readonly sample: SenderSample | null;
}

/** The variants a step's verdict compares. */
const comparedOf = (step: TestedStep): string[] =>
  step.verdict === "too_little_data"
    ? []
    : step.variants
        .filter((each) => each.enoughData)
        .map((each) => each.variantKey);

/**
 * Checks every tested step's sender mix with one capped read of the
 * campaign's messages, or says why it did not read any.
 */
export const checkSteps = async (
  context: InsightContext,
  options: {
    readonly campaign: string;
    readonly from: string | null;
    readonly to: string | null;
    readonly max: number;
  },
  steps: readonly TestedStep[]
): Promise<SenderCheck> => {
  const none = (reason: string): SenderCheck => ({
    found: new Map(steps.map((step) => [step.stepIndex, notChecked(reason)])),
    sample: null,
  });

  if (steps.every((step) => comparedOf(step).length < 2)) {
    return none("No two variants of this step were compared.");
  }

  const why = whyNotRead(context, options.max);

  if (why !== null) {
    context.note(why);

    return none(why);
  }

  const sample = await readSentSample(
    context,
    options.campaign,
    options,
    options.max
  );

  if (!sample.complete && sample.oldestSentAt !== null) {
    context.note(
      `The sender mix is from the newest ${plural(sample.messagesRead, "message")}, sent since ${sample.oldestSentAt}. Raise max_messages to read older ones.`
    );
  }

  return {
    found: new Map(
      steps.map((step) => [
        step.stepIndex,
        judgeStep(step.stepIndex, comparedOf(step), sample),
      ])
    ),
    sample: sampleOf(sample),
  };
};
