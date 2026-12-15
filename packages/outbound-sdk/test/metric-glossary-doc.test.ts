// Holds docs/metric-glossary.md to the code: every adapter's table lists
// every MetricRow count once, with a unit, and names only vendor fields the
// adapter's source actually reads.

import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

import { emailbison } from "../src/emailbison/index.ts";
import { heyreach } from "../src/heyreach/index.ts";
import { emptyCounts } from "../src/index.ts";
import { instantly } from "../src/instantly/index.ts";
import { smartlead } from "../src/smartlead/index.ts";
import { checkCountUnits, checkGlossary } from "./helpers/glossary.ts";

const ROOT = path.resolve(import.meta.dirname, "../../..");
const FILE = path.join(ROOT, "docs/metric-glossary.md");

const sourceOf = (folder: string): string => {
  const dir = path.join(ROOT, "packages/outbound-sdk/src", folder);

  return readdirSync(dir)
    .filter((file) => file.endsWith(".ts"))
    .map((file) => readFileSync(path.join(dir, file), "utf-8"))
    .join("\n");
};

const ADAPTERS = [
  { heading: "Instantly", source: sourceOf("instantly") },
  { heading: "Smartlead", source: sourceOf("smartlead") },
  { heading: "HeyReach", source: sourceOf("heyreach") },
  { heading: "EmailBison", source: sourceOf("emailbison") },
];

const COUNTS = Object.keys(emptyCounts());

test("metric glossary: every adapter lists every count, with a unit and real fields", () => {
  assert.deepEqual(
    checkGlossary(readFileSync(FILE, "utf-8"), COUNTS, ADAPTERS),
    []
  );
});

// The check must be able to fail: each kind of drift it catches.

const TABLE = (rows: string): string =>
  [
    "## Acme",
    "",
    "| SDK field | Vendor API field | Vendor UI label | Unit |",
    "| --- | --- | --- | --- |",
    rows,
    "",
  ].join("\n");

const ACME = [{ heading: "Acme", source: "count(raw.sent_count)" }];

test("metric glossary: a complete, truthful table is accepted", () => {
  assert.deepEqual(
    checkGlossary(
      TABLE(
        "| `sent` | `sent_count` | Sent | messages |\n| `bounced` | not reported | not captured | — |\n| `opportunityValue` | `deal_value` | Value | money |"
      ),
      ["bounced", "opportunityValue", "sent"],
      [
        {
          heading: "Acme",
          source: "count(raw.sent_count) count(raw.deal_value)",
        },
      ]
    ),
    []
  );
});

test("metric glossary: drift is rejected", () => {
  assert.deepEqual(checkGlossary("# nothing", ["sent"], ACME), [
    "Acme: no section",
  ]);

  assert.deepEqual(
    checkGlossary(
      TABLE(
        "| `sent` | `emails_sent` | Sent | emails |\n| `sent` | not reported | not captured | people |\n| `sends` | not reported | not captured | — |"
      ),
      ["bounced", "sent"],
      ACME
    ),
    [
      "Acme: `bounced` is listed 0 times",
      "Acme: `sent` is listed 2 times",
      "Acme: `sends` is not a MetricRow count",
      'Acme: `sent` has unit "emails"',
      "Acme: `sent` names `emails_sent`, which the adapter never reads",
      'Acme: `sent` has unit "people"',
    ]
  );
});

// Each adapter's `countUnits` is a second copy of the glossary's Unit column
// for the reply counts. The notes `outbound stats` prints come from it, so a
// declaration that drifts from the glossary would label a number wrongly.

const REPLY_COUNTS = [
  "positive",
  "replied",
  "repliedAuto",
  "repliedAutoTotal",
  "repliedTotal",
] as const;

const KEYS = { apiKey: "test_key_0123456789abcdef" };

test("metric glossary: every adapter's countUnits equals its Unit column", () => {
  const adapters = [
    { heading: "Instantly", adapter: instantly(KEYS) },
    { heading: "Smartlead", adapter: smartlead(KEYS) },
    { heading: "HeyReach", adapter: heyreach(KEYS) },
    { heading: "EmailBison", adapter: emailbison(KEYS) },
  ];

  assert.deepEqual(
    checkCountUnits(
      readFileSync(FILE, "utf-8"),
      REPLY_COUNTS,
      adapters.map(({ heading, adapter }) => ({
        heading,
        units: Object.fromEntries(
          REPLY_COUNTS.map((name) => [name, adapter.countUnits?.[name] ?? null])
        ),
      }))
    ),
    []
  );
});

test("metric glossary: a declaration that disagrees with the glossary is rejected", () => {
  const table = TABLE(
    "| `replied` | `reply_count` | Replies | messages |\n| `positive` | `interested` | not captured | people (unverified) |\n| `repliedTotal` | not reported | not captured | — |"
  );

  assert.deepEqual(
    checkCountUnits(
      table,
      ["positive", "replied", "repliedTotal"],
      [
        {
          heading: "Acme",
          units: {
            positive: { unit: "people", verified: false },
            replied: { unit: "messages", verified: true },
            repliedTotal: null,
          },
        },
      ]
    ),
    []
  );

  assert.deepEqual(
    checkCountUnits(
      table,
      ["positive", "replied", "repliedTotal"],
      [
        {
          heading: "Acme",
          units: {
            positive: { unit: "people", verified: true },
            replied: { unit: "people", verified: true },
            repliedTotal: { unit: "messages", verified: true },
          },
        },
      ]
    ),
    [
      "Acme: positive is declared people, the glossary says people (unverified)",
      "Acme: replied is declared people, the glossary says messages",
      "Acme: repliedTotal is declared messages, the glossary says —",
    ]
  );
});
