// The card for segment_signals: the best group of each dimension, and what
// was left out.

import type { JsonObject } from "../internal/json.ts";
import type { CardContent } from "./content.ts";
import {
  child,
  DASH,
  int,
  num,
  pctRange,
  plural,
  rows,
  show,
  str,
} from "./format.ts";
import { LEFT, RIGHT, verdict } from "./parts.ts";
import type { CardBuilder } from "./tool-cards.ts";

/** Groups listed for each field, the lists and the domains. */
const PER_DIMENSION = 3;

const replyRate = (group: JsonObject): string => {
  const measured = child(group, "replyRate");

  return str(group, "status") === "insufficient" ||
    num(measured, "rate") === null
    ? "too few leads"
    : pctRange(
        num(measured, "rate"),
        num(measured, "low"),
        num(measured, "high")
      );
};

const rowOf = (dimension: string, group: JsonObject): string[] => [
  dimension,
  str(group, "name") ?? show(group, "value"),
  int(num(group, "leads")),
  int(num(group, "replied")),
  replyRate(group),
  int(num(group, "positive")),
];

const best = (dimension: string, source: JsonObject): string[][] =>
  rows(source, "groups")
    .slice(0, PER_DIMENSION)
    .map((group) => rowOf(dimension, group));

const skippedLine = (field: JsonObject): string =>
  `⚪ \`${show(field, "key")}\` was not grouped: ${show(field, "reason").replaceAll("_", " ")}.`;

const segmentSignals: CardBuilder = (data) => {
  const totals = child(data, "totals");
  const read = num(totals, "leadsRead");

  const table = [
    ...rows(data, "fields").flatMap((field) => best(show(field, "key"), field)),
    ...best("List", child(data, "lists")),
    ...best("Domain", child(data, "domains")),
  ];

  return {
    bullets: rows(data, "skippedFields").map(skippedLine),
    finding: verdict(
      read,
      null,
      `${plural(num(totals, "replied") ?? 0, "person", "people")} replied of ${plural(read, "lead")} read.`
    ),
    stats: [
      ["Leads read", int(read)],
      ["Replied", int(num(totals, "replied"))],
      ["Positive", int(num(totals, "positive"))],
      ["Wrong person", int(num(totals, "wrongPerson"))],
      ["Left company", int(num(totals, "leftCompany"))],
    ],
    subtitle: show(data, "campaign"),
    table: {
      align: [LEFT, LEFT, RIGHT, RIGHT, RIGHT, RIGHT],
      headers: [
        "Segment",
        "Value",
        "Leads",
        "Replied",
        "Reply rate",
        "Positive",
      ],
      rows:
        table.length === 0
          ? [[DASH, "No group to show", "", "", "", ""]]
          : table,
    },
    title: "Segment signals",
  } satisfies CardContent;
};

export const SEGMENT_CARDS: ReadonlyMap<string, CardBuilder> = new Map([
  ["segment_signals", segmentSignals],
]);
