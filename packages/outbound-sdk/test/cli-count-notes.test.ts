// OUT-158: `stats`, `campaign --stats` and `leads` say what their reply
// figures count. Instantly runs through the CLI's own run() on an injected
// fetch with its documented fixtures; adapters that declare something else
// (or nothing) are in-memory tools. Expected sentences come from the Unit
// column of docs/metric-glossary.md and from the fixture pages.

import assert from "node:assert/strict";
import { test } from "node:test";

import { run } from "../src/cli/index.ts";
import { combine } from "../src/combine/index.ts";
import type { Adapter } from "../src/index.ts";
import { instantly } from "../src/instantly/index.ts";
import { memory } from "../src/memory/index.ts";
import { smartlead } from "../src/smartlead/index.ts";
import { fixture } from "./helpers/fixtures.ts";
import { createFetch, json } from "./helpers/http.ts";
import type { RecordedRequest } from "./helpers/http.ts";
import { CAMPAIGN, KEY } from "./instantly/suite.ts";

interface Envelope {
  readonly data: unknown;
  readonly meta: { readonly notes: string[] };
}

interface Result {
  readonly code: number;
  readonly err: string;
  readonly envelope: Envelope;
}

const cli = async (
  argv: string[],
  options: {
    readonly adapter: Adapter;
    readonly fetch?: typeof fetch | undefined;
  }
): Promise<Result> => {
  const out: string[] = [];
  const err: string[] = [];

  const code = await run([...argv, "--compact"], {
    ...options,
    stderr: (text) => {
      err.push(text);
    },
    stdout: (text) => {
      out.push(text);
    },
  });

  // With --jsonl the trailer is the last stderr line that is JSON.
  const line = argv.includes("--jsonl")
    ? (err.findLast((text) => text.startsWith('{"meta"')) ?? "")
    : out.join("\n");

  return { code, envelope: JSON.parse(line) as Envelope, err: err.join("\n") };
};

const instantlyOn = (handler: (request: RecordedRequest) => Response) => ({
  adapter: instantly({ apiKey: KEY, workspaceId: "client-a" }),
  fetch: createFetch(handler).fetch,
});

const OVERVIEW = fixture("instantly", "getCampaignAnalyticsOverview.json");

const statsServer = (request: RecordedRequest): Response =>
  new URL(request.url).pathname.includes("/campaigns/analytics")
    ? json(OVERVIEW)
    : json({ message: "not served" }, 404);

// What the glossary says about Instantly: replied people, repliedTotal
// messages, positive people, automatic replies left out.
const INSTANTLY_SENTENCE =
  "Reply counts on instantly: replied is people, each counted once, automatic replies left out; repliedAuto is people; repliedTotal and repliedAutoTotal are messages; positive is people the tool marked interested, not reply messages.";

test("stats names what instantly's reply counts count", async () => {
  const result = await cli(["stats"], instantlyOn(statsServer));

  assert.equal(result.code, 0, result.err);
  assert.ok(result.envelope.meta.notes.includes(INSTANTLY_SENTENCE));
  assert.ok(result.err.includes(INSTANTLY_SENTENCE));
});

test("stats --jsonl puts the sentence on the trailer and stderr, not in a row", async () => {
  const result = await cli(["stats", "--jsonl"], instantlyOn(statsServer));

  assert.equal(result.code, 0, result.err);
  assert.deepEqual(
    result.envelope.meta.notes.filter((note) =>
      note.startsWith("Reply counts")
    ),
    [INSTANTLY_SENTENCE]
  );
});

test("campaign --stats carries the same sentence", async () => {
  const result = await cli(
    ["campaign", CAMPAIGN, "--stats"],
    instantlyOn((request) =>
      new URL(request.url).pathname === `/api/v2/campaigns/${CAMPAIGN}`
        ? json(fixture("instantly", "getCampaign.json"))
        : statsServer(request)
    )
  );

  assert.equal(result.code, 0, result.err);
  assert.ok(result.envelope.meta.notes.includes(INSTANTLY_SENTENCE));
});

test("stats on smartlead says replied is messages and out-of-office is left out only in a range", async () => {
  const result = await cli(["stats"], {
    adapter: smartlead({ apiKey: "sl_test_key_0123456789abcdef" }),
    fetch: createFetch(() =>
      json({ data: { overall_stats: { replied: "4", sent: "10" } } })
    ).fetch,
  });

  const note = result.envelope.meta.notes.find((each) =>
    each.startsWith("Reply counts")
  );

  assert.match(
    note ?? "",
    /^Reply counts on smartlead: replied is messages, /u
  );
  assert.match(note ?? "", /left out only when the read has a date range/u);
  assert.match(note ?? "", /positive is people the tool marked interested/u);
});

const SEEDED = {
  campaigns: [{ id: "c1" }],
  stats: [
    {
      campaignId: "c1",
      counts: { replied: 5, sent: 50 },
      date: "2026-11-02",
    },
  ],
};

test("a combined instance gives one sentence per provider", async () => {
  const result = await cli(["stats", "--scope", "campaign"], {
    adapter: combine([
      memory({ data: SEEDED, name: "mailtool", workspaceId: "a" }),
      memory({ data: SEEDED, name: "lntool", workspaceId: "b" }),
    ]),
  });

  const sentences = result.envelope.meta.notes.filter((note) =>
    note.startsWith("Reply counts")
  );

  assert.deepEqual(
    sentences.map((note) => note.split(":")[0]),
    ["Reply counts on mailtool", "Reply counts on lntool"]
  );
});

test("an adapter that declares nothing is said to", async () => {
  const result = await cli(["stats"], {
    adapter: {
      ...memory({ data: SEEDED, name: "plain" }),
      countUnits: undefined,
    },
  });

  assert.ok(
    result.envelope.meta.notes.includes(
      "plain does not declare what its reply counts count."
    )
  );
});

test("no rows, no note", async () => {
  const result = await cli(["stats"], {
    adapter: memory({ data: { campaigns: [{ id: "c1" }] } }),
  });

  assert.deepEqual(
    result.envelope.meta.notes.filter((note) =>
      note.startsWith("Reply counts")
    ),
    []
  );
});

// The documented lead fixtures hold 3 leads, each with email_reply_count above 0.
const LEADS = [
  fixture("instantly", "listLeads.json"),
  fixture("instantly", "listLeads.page2.json"),
] as { items: { email_reply_count: number }[] }[];

const leadsServer =
  (zeroed: boolean) =>
  (request: RecordedRequest): Response => {
    const body = JSON.parse(request.body ?? "{}") as {
      starting_after?: string;
    };

    const page = LEADS[body.starting_after === undefined ? 0 : 1];

    return json(
      zeroed
        ? {
            ...page,
            items: page?.items.map((item) => ({
              ...item,
              email_reply_count: 0,
            })),
          }
        : page
    );
  };

const REPLIED_NOTE =
  /^3 of 3 leads have replied: true\. replied is the vendor's own flag on the lead, not counted from reply messages;/u;

test("leads says how many have replied: true and what the flag is", async () => {
  const result = await cli(["leads"], instantlyOn(leadsServer(false)));

  assert.equal(result.code, 0, result.err);

  assert.equal(
    result.envelope.meta.notes.filter((note) => REPLIED_NOTE.test(note)).length,
    1
  );

  assert.match(result.err, REPLIED_NOTE);
});

test("leads --jsonl counts while streaming, and the note is on the trailer", async () => {
  const result = await cli(
    ["leads", "--jsonl"],
    instantlyOn(leadsServer(false))
  );

  assert.equal(result.code, 0, result.err);
  assert.ok(result.envelope.meta.notes.some((note) => REPLIED_NOTE.test(note)));
});

test("leads with nobody replied adds no note", async () => {
  const result = await cli(["leads"], instantlyOn(leadsServer(true)));

  assert.equal(result.code, 0, result.err);

  assert.deepEqual(
    result.envelope.meta.notes.filter((note) => note.includes("replied: true")),
    []
  );
});
