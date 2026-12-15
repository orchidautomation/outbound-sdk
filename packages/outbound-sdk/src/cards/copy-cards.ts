// Cards for the copy and sequence insights.

import { field } from "../internal/json.ts";
import type { Json, JsonObject } from "../internal/json.ts";
import { seriesChart } from "./content.ts";
import {
  bool,
  child,
  clip,
  DASH,
  int,
  num,
  pct,
  plural,
  rows,
  show,
  stepOf,
  str,
  strings,
  waiting,
  words,
  yesNo,
} from "./format.ts";
import {
  campaignsCapped,
  flagged,
  LEFT,
  measured,
  replyRate,
  RIGHT,
  verdict,
} from "./parts.ts";
import type { CardBuilder } from "./tool-cards.ts";

const stepFunnel: CardBuilder = (data) => {
  const steps = rows(data, "steps");
  const loose = num(child(data, "unattributed"), "rows") ?? 0;

  return {
    chart: seriesChart(
      "bar",
      "Replies by step",
      "Replies",
      steps.map((each) => [
        `Step ${stepOf(each, "step")}`,
        num(each, "replies"),
      ])
    ),
    finding: str(data, "finding"),
    notes:
      loose > 0
        ? [`${plural(loose, "stats row")} could not be tied to a step.`]
        : [],
    subtitle: show(data, "campaign"),
    table: {
      align: [LEFT, RIGHT, RIGHT, RIGHT, RIGHT, LEFT],
      headers: [
        "Step",
        "Sent",
        "Replies",
        "Reply rate",
        "Share of replies",
        "Earns its place",
      ],
      rows: steps.map((each) => [
        stepOf(each, "step"),
        int(num(each, "sent")),
        int(num(each, "replies")),
        replyRate(each),
        pct(num(each, "shareOfReplies")),
        yesNo(bool(each, "earnsPlace")),
      ]),
    },
    title: "Step funnel",
  };
};

const VERDICT_MARKS = new Map([
  ["no_difference_yet", "🟡"],
  ["too_little_data", "⚪"],
  ["winner", "🟢"],
]);

/** A winner whose variants went out through uneven senders is not a clear winner. */
const uneven = (tested: JsonObject): boolean =>
  str(tested, "verdict") === "winner" &&
  ["spillover", "not_comparable"].includes(show(tested, "comparability"));

const verdictLine = (tested: JsonObject): string =>
  `${uneven(tested) ? "⚠️" : (VERDICT_MARKS.get(show(tested, "verdict")) ?? "⚪")} **Step ${stepOf(
    tested,
    "step"
  )}**: ${show(tested, "reason")}`;

const variantFinding = (data: Json | undefined): string => {
  const totals = child(data, "totals");

  // `null` is a date range with no step stats, which says nothing of variants.
  if (field(data, "variantStatsReported") === null) {
    return "No step stats in this date range.";
  }

  if (bool(data, "variantStatsReported") === false) {
    return "The vendor does not report results by variant for this campaign.";
  }

  if (num(totals, "stepsTested") === 0) {
    return "No step has two variants to compare.";
  }

  const doubt = num(totals, "winnersInDoubt") ?? 0;
  const winners = plural(num(totals, "winners") ?? 0, "step");
  const tested = int(num(totals, "stepsTested"));

  return doubt === 0
    ? `${winners} with a real winner out of ${tested} tested.`
    : `${winners} with a winner out of ${tested} tested; ${doubt} of them went out through uneven senders, so ${doubt === 1 ? "it is" : "they are"} not a clear winner.`;
};

/** The sender mix of a whole answer: the worst step's, or `not checked` when no step was. */
const senderMixOf = (steps: readonly JsonObject[]): string => {
  const found = new Set(steps.map((step) => str(step, "comparability")));

  for (const level of ["not_comparable", "spillover", "comparable"]) {
    if (found.has(level)) {
      return words(level);
    }
  }

  return "Not checked";
};

/** The domain that carried most of a variant's sends, as `d1.example 82%`. */
const topDomain = (variant: JsonObject): string => {
  const [top] = rows(child(variant, "senderMix"), "domains");

  return top === undefined || str(top, "key") === null
    ? DASH
    : `${show(top, "key")} ${pct(num(top, "share"))}`;
};

const variantTest: CardBuilder = (data) => {
  const totals = child(data, "totals");
  const steps = rows(data, "steps");

  return {
    bullets: steps.map((step) => verdictLine(step)),
    finding: variantFinding(data),
    stats: [
      ["Winners", int(num(totals, "winners"))],
      ["No difference yet", int(num(totals, "noDifferenceYet"))],
      ["Winners in doubt", int(num(totals, "winnersInDoubt"))],
      ["Too little data", int(num(totals, "tooLittleData"))],
      ["Sender mix", senderMixOf(steps)],
      ["Metric", words(show(data, "metric"))],
    ],
    subtitle: show(data, "campaign"),
    table: {
      align: [LEFT, LEFT, RIGHT, RIGHT, LEFT],
      headers: ["Step", "Variant", "Sent", "Rate", "Top domain"],
      rows: steps.flatMap((tested) =>
        rows(tested, "variants").map((variant) => [
          stepOf(tested, "step"),
          `${show(variant, "variantKey")}${
            str(tested, "leader") === str(variant, "variantKey") ? " ★" : ""
          }`,
          int(num(variant, "sent")),
          measured(variant),
          topDomain(variant),
        ])
      ),
    },
    title: "Variant test",
  };
};

/**
 * `null` when clean. Copy written per lead that could not be audited is
 * `clean: false` with no finding: it says "not audited", not "problems".
 */
const auditVerdict = (data: Json): string | null => {
  if (bool(data, "clean") === true) {
    return null;
  }

  const found = rows(data, "findings").length;
  const unaudited = num(data, "variantsNotAudited") ?? 0;
  const notAudited = `${plural(unaudited, "variant")} written per lead could not be audited as any lead receives ${unaudited === 1 ? "it" : "them"}.`;

  if (found === 0) {
    return unaudited > 0 ? `⚪ Not audited: ${notAudited}` : null;
  }

  const problems = `${plural(found, "problem")} found in the copy.`;

  return unaudited > 0 ? `${problems} ${notAudited}` : problems;
};

const copyAudit: CardBuilder = (data) => {
  const severity = child(data, "bySeverity");

  return {
    bullets: rows(data, "findings").map((finding) =>
      flagged(
        finding,
        `Step ${stepOf(finding, "step")} ${show(finding, "variantKey")}: `
      )
    ),
    finding: verdict(
      num(data, "variantsChecked"),
      auditVerdict(data),
      "No problem found in the copy."
    ),
    stats: [
      ["High", int(num(severity, "high"))],
      ["Medium", int(num(severity, "medium"))],
      ["Low", int(num(severity, "low"))],
      ["Steps checked", int(num(data, "stepsChecked"))],
      ["Variants checked", int(num(data, "variantsChecked"))],
    ],
    subtitle: str(data, "campaignName") ?? show(data, "campaign"),
    title: "Copy audit",
  };
};

const copyPreview: CardBuilder = (data) => {
  const lead = child(data, "lead");
  const totals = child(data, "totals");
  const unfilled = num(totals, "unfilled") ?? 0;

  const variants = rows(data, "steps").flatMap((step) =>
    rows(step, "variants").map((variant) => ({ step, variant }))
  );

  return {
    bullets: [
      ...new Set(
        variants.flatMap(({ variant }) => strings(variant, "unfilled"))
      ),
    ].map((name) => `🟡 \`${name}\` is left as written.`),
    finding:
      str(lead, "lead") === null
        ? "No lead was read, so the copy is shown as written."
        : `Rendered for ${
            str(lead, "email") ?? str(lead, "linkedinUrl") ?? "one lead"
          }, who has ${int(
            num(lead, "variablesFilled")
          )} of ${plural(num(totals, "variables") ?? 0, "variable")} filled.`,
    stats: [
      ["Steps", int(num(totals, "steps"))],
      ["Variants", int(num(totals, "variants"))],
      ["Variables", int(num(totals, "variables"))],
      ["Left as written", int(unfilled)],
    ],
    subtitle: show(data, "campaign"),
    table: {
      align: [RIGHT, LEFT, LEFT, LEFT],
      headers: ["Step", "Variant", "Subject", "Body"],
      rows: variants.map(({ step, variant }) => {
        const rendered = child(variant, "rendered");

        return [
          stepOf(step, "step"),
          show(variant, "variantKey"),
          clip(str(rendered, "subject") ?? DASH, 60),
          clip(str(rendered, "bodyText") ?? DASH, 120),
        ];
      }),
    },
    title: "Copy preview",
  };
};

const copyLabel = (piece: JsonObject): string =>
  clip(str(piece, "subject") ?? str(piece, "bodyPreview") ?? DASH, 60);

const copyReuse: CardBuilder = (data) => {
  const reused = rows(data, "reused");
  const bestCopy = child(data, "bestCopy");

  return {
    bullets: [
      ...campaignsCapped(data),
      ...reused.map((piece) => show(piece, "finding")),
    ],
    finding:
      str(bestCopy, "contentHash") === null
        ? "No copy has enough results to name a best one."
        : `Best copy: "${copyLabel(bestCopy)}" at ${replyRate(bestCopy)}.`,
    stats: [
      ["Copy used more than once", int(reused.length)],
      ["Pieces of copy", int(num(data, "piecesOfCopy"))],
      ["Campaigns read", int(num(data, "campaignsRead"))],
    ],
    table: {
      align: [LEFT, RIGHT, RIGHT, RIGHT, RIGHT],
      headers: ["Copy", "Campaigns", "Sent", "Reply rate", "Spread"],
      rows: reused.map((piece) => [
        copyLabel(piece),
        int(num(piece, "campaigns")),
        int(num(piece, "sent")),
        pct(num(child(child(piece, "rates"), "replyRate"), "rate")),
        pct(num(piece, "spread")),
      ]),
    },
    title: "Copy reuse",
  };
};

const replyTiming: CardBuilder = (data) => {
  const timing = child(data, "timeToReply");
  const replies = child(data, "replies");
  const topHour = num(replies, "topHour");

  return {
    chart: seriesChart(
      "bar",
      "Replies by weekday",
      "Replies",
      rows(replies, "byWeekday").map((entry) => [
        words(show(entry, "weekday")).slice(0, 3),
        num(entry, "count"),
      ])
    ),
    finding:
      str(replies, "topWeekday") === null
        ? "No replies to time yet."
        : `Most replies arrive on ${words(show(replies, "topWeekday"))}${
            topHour === null ? "" : ` around ${int(topHour)}:00`
          }.`,
    stats: [
      ["Median time to reply", waiting(num(timing, "medianHours"))],
      ["75% reply within", waiting(num(timing, "p75Hours"))],
      ["90% reply within", waiting(num(timing, "p90Hours"))],
      ["Within 1 hour", pct(num(timing, "within1Hour"))],
      ["Within 24 hours", pct(num(timing, "within24Hours"))],
      ["Replies timed", int(num(timing, "sample"))],
    ],
    subtitle: str(data, "campaign"),
    title: "Reply timing",
  };
};

export const COPY_CARDS: ReadonlyMap<string, CardBuilder> = new Map([
  ["copy_audit", copyAudit],
  ["copy_preview", copyPreview],
  ["copy_reuse", copyReuse],
  ["reply_timing", replyTiming],
  ["step_funnel", stepFunnel],
  ["variant_test", variantTest],
]);
