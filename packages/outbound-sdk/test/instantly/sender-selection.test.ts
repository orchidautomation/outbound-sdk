import assert from "node:assert/strict";
import { test } from "node:test";

import { harness } from "../helpers/adapter-suite.ts";
import { fixture } from "../helpers/fixtures.ts";
import { json } from "../helpers/http.ts";
import type { RecordedRequest } from "../helpers/http.ts";
import { CAMPAIGN, suite } from "./suite.ts";

// Fake ids and addresses on a reserved domain, built from the OpenAPI
// `Campaign` fields `email_list` and `email_tag_list` (fetched 2026-12-08).
const POOL = "11111111-1111-4111-8111-111111111111";
const GONE = "22222222-2222-4222-8222-222222222222";
const OTHER = "33333333-3333-4333-8333-333333333333";

const pathOf = (request: RecordedRequest): string =>
  `${request.method} ${new URL(request.url).pathname}`;

const campaign = (fields: Record<string, unknown>) => ({
  ...(fixture("instantly", "getCampaign.json") as object),
  email_list: [],
  email_tag_list: [],
  ...fields,
});

const answer =
  (campaigns: readonly Record<string, unknown>[]) =>
  (request: RecordedRequest): Response | undefined => {
    const { pathname, searchParams } = new URL(request.url);

    if (pathname === "/api/v2/custom-tags") {
      const wanted = (searchParams.get("tag_ids") ?? "").split(",");

      return json({
        items: [{ id: POOL, label: "Pool A" }].filter((tag) =>
          wanted.includes(tag.id)
        ),
      });
    }

    if (pathname === "/api/v2/campaigns") {
      return json({ items: campaigns });
    }

    const one = campaigns.find(
      (each) => pathname === `/api/v2/campaigns/${String(each.id)}`
    );

    return one === undefined ? undefined : json(one);
  };

test("instantly: settings show the senders and tags a campaign sends from", async () => {
  const byAddress = campaign({ email_list: ["One@Example.com"], id: "a" });
  const byTag = campaign({ email_tag_list: [POOL], id: "b" });
  const run = harness(suite, answer([byAddress, byTag]));

  const first = await run.settle(run.outbound.campaign("a").settings());
  assert.deepEqual(first.senderSelection, {
    senders: ["one@example.com"],
    tags: [],
  });
  assert.deepEqual(run.requests.map(pathOf), ["GET /api/v2/campaigns/a"]);

  const second = await run.settle(run.outbound.campaign("b").settings());
  assert.deepEqual(second.senderSelection, {
    senders: [],
    tags: [{ id: POOL, label: "Pool A" }],
  });
  assert.deepEqual(run.requests.slice(1).map(pathOf), [
    "GET /api/v2/campaigns/b",
    "GET /api/v2/custom-tags",
  ]);
});

test("instantly: a tag Instantly no longer has keeps its id with a null label", async () => {
  const run = harness(
    suite,
    answer([campaign({ email_tag_list: [GONE], id: "c" })])
  );

  const settings = await run.settle(run.outbound.campaign("c").settings());

  assert.deepEqual(settings.senderSelection?.tags, [{ id: GONE, label: null }]);
  assert.ok(
    settings.meta.notes.some((note) => note.includes("was not found")),
    "the missing label is said"
  );
});

test("instantly: an entry of the sender list that is not an address is left out with a note", async () => {
  const run = harness(
    suite,
    answer([
      campaign({ email_list: ["not-an-address", 7, "a@x.test"], id: "d" }),
    ])
  );

  const settings = await run.settle(run.outbound.campaign("d").settings());

  assert.deepEqual(settings.senderSelection?.senders, ["a@x.test"]);
  assert.ok(
    settings.meta.notes.some((note) => note.includes("not an address"))
  );
});

test("instantly: every campaign's settings come in one page of campaigns and one tag lookup", async () => {
  const run = harness(
    suite,
    answer([
      campaign({ email_list: ["a@x.test"], id: "a" }),
      campaign({ email_tag_list: [POOL], id: "b" }),
      campaign({ email_tag_list: [POOL, OTHER], id: "c" }),
    ])
  );

  const items = await run.settle(
    run.outbound.campaignSettings.listAll().toArray()
  );

  assert.deepEqual(
    items.map((each) => each.senderSelection),
    [
      { senders: ["a@x.test"], tags: [] },
      { senders: [], tags: [{ id: POOL, label: "Pool A" }] },
      {
        senders: [],
        tags: [
          { id: POOL, label: "Pool A" },
          { id: OTHER, label: null },
        ],
      },
    ]
  );
  assert.deepEqual(run.requests.map(pathOf), [
    "GET /api/v2/campaigns",
    "GET /api/v2/custom-tags",
  ]);
  assert.equal(
    new URL(run.requests[1]?.url ?? "").searchParams.get("tag_ids"),
    `${POOL},${OTHER}`,
    "each tag id of the page is asked for once"
  );
});

test("instantly: a page of campaigns that names no tag makes no tag lookup", async () => {
  const run = harness(
    suite,
    answer([campaign({ email_list: ["a@x.test"], id: "a" })])
  );

  await run.settle(run.outbound.campaignSettings.listAll().toArray());

  assert.deepEqual(run.requests.map(pathOf), ["GET /api/v2/campaigns"]);
});

test("instantly: the shared campaign id still reads its settings", async () => {
  const run = harness(suite);
  const settings = await run.settle(run.outbound.campaign(CAMPAIGN).settings());

  assert.equal(settings.senderSelection?.senders[0], "person1@example.com");
});
