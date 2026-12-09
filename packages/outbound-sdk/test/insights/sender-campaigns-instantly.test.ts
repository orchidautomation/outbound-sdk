// sender_campaigns on an Instantly workspace of 270 mailboxes (OUT-277): the
// map of every mailbox's campaigns takes a handful of requests, not one a
// mailbox, and statuses are names, never Instantly's numbers.

import assert from "node:assert/strict";
import { test } from "node:test";

import { createOutbound, MemoryRateLimitStore } from "../../src/index.ts";
import { insights } from "../../src/insights/index.ts";
import { fixtureHandler } from "../helpers/adapter-suite.ts";
import { createClock } from "../helpers/clock.ts";
import { fixture } from "../helpers/fixtures.ts";
import { createFetch, json } from "../helpers/http.ts";
import type { RecordedRequest } from "../helpers/http.ts";
import { suite } from "../instantly/suite.ts";

const MAILBOXES = 270;
const POOL = "11111111-1111-4111-8111-111111111111";

// In Instantly's numbers: draft, active, paused (by Instantly), completed,
// running subsequences, paused (account unhealthy).
const STATUSES = [0, 1, 2, 3, 4, -1, 1, 2, 1, 2, 0, 3];

const account = (
  fixture("instantly", "listAccounts.json") as {
    items: Record<string, unknown>[];
  }
).items[0] as Record<string, unknown>;

const campaign = fixture("instantly", "getCampaign.json") as Record<
  string,
  unknown
>;

const address = (index: number) => `person${index + 1}@example.com`;

// The first 40 mailboxes carry the tag "Pool A".
const mailboxes = Array.from({ length: MAILBOXES }, (_, index) => ({
  ...account,
  email: address(index),
  tags: index < 40 ? [{ id: POOL, label: "Pool A" }] : [],
}));

// Campaigns 0 to 3 send from the tag; 4 to 11 each name 10 mailboxes.
const campaigns = STATUSES.map((status, index) => ({
  ...campaign,
  email_list:
    index < 4
      ? []
      : Array.from({ length: 10 }, (_, at) => address(40 + index * 10 + at)),
  email_tag_list: index < 4 ? [POOL] : [],
  id: `01a1d77f-5e23-7a9a-9112-${String(index).padStart(12, "0")}`,
  name: `Campaign ${index + 1}`,
  status,
}));

const page = (
  items: readonly Record<string, unknown>[],
  url: URL,
  key: string
) => {
  const limit = Number(url.searchParams.get("limit") ?? 100);
  const after = url.searchParams.get("starting_after");

  const start =
    after === null ? 0 : items.findIndex((item) => item[key] === after) + 1;

  const slice = items.slice(start, start + limit);

  return json({
    items: slice,
    next_starting_after:
      start + limit < items.length ? slice.at(-1)?.[key] : undefined,
  });
};

const workspace = (request: RecordedRequest): Response | undefined => {
  const url = new URL(request.url);

  switch (url.pathname) {
    case "/api/v2/accounts": {
      return page(mailboxes, url, "email");
    }

    case "/api/v2/campaigns": {
      return page(campaigns, url, "id");
    }

    case "/api/v2/custom-tags": {
      return json({ items: [{ id: POOL, label: "Pool A" }] });
    }

    case "/api/v2/custom-tag-mappings": {
      return json({ items: [] });
    }

    default: {
      return undefined;
    }
  }
};

const over = () => {
  const clock = createClock();
  const unrouted: string[] = [];
  const fromFixtures = fixtureHandler([suite], unrouted);

  const http = createFetch(
    (request, index) => workspace(request) ?? fromFixtures(request, index)
  );

  const outbound = createOutbound({
    adapter: suite.make(),
    fetch: http.fetch,
    plugins: [insights()],
    rateLimitStore: new MemoryRateLimitStore(),
    runtime: clock.runtime,
    share: 1,
  });

  return { clock, http, outbound };
};

test("sender_campaigns maps 270 Instantly senders to campaigns in a handful of requests", async () => {
  const { clock, http, outbound } = over();
  const result = await clock.settle(outbound.insights.senderCampaigns({}));
  const { data } = result;

  // By hand: 3 mailbox pages (100, 100, 70); 1 campaign page with its tag
  // mapping lookup; 1 page of campaign settings with 1 tag label lookup.
  const paths = http.requests.map((request) => new URL(request.url).pathname);

  assert.equal(paths.filter((path) => path === "/api/v2/accounts").length, 3);
  assert.equal(result.meta.requests, http.requests.length);
  assert.ok(
    http.requests.length <= 12,
    `${http.requests.length} requests: ${paths.join(", ")}`
  );
  assert.ok(
    !paths.some((path) => path.startsWith("/api/v2/account-campaign-mappings")),
    "no mailbox is asked for its campaigns on its own"
  );
  assert.equal(result.meta.complete, true, result.meta.notes.join("\n"));

  assert.equal(data.totals.senders, MAILBOXES);
  assert.equal(data.totals.campaigns, 12);

  const names = new Set(["active", "completed", "draft", "paused"]);

  for (const sender of data.senders) {
    for (const each of sender.campaigns) {
      assert.ok(names.has(each.status), `status ${String(each.status)}`);
    }
  }

  // A pool mailbox is on the 4 tag campaigns; one named mailbox is on 1.
  assert.equal(data.senders[0]?.campaigns.length, 4);
  assert.deepEqual(
    [...new Set(data.senders[0]?.campaigns.map((each) => each.via))],
    ["tag"]
  );
  assert.deepEqual(
    data.senders[40 + 4 * 10]?.campaigns.map((each) => [
      each.campaignName,
      each.via,
    ]),
    [["Campaign 5", "sender"]]
  );
  assert.equal(data.senders[MAILBOXES - 1]?.campaigns.length, 0);
});

test("sender_load treats 4 campaigns on one tag of 40 Instantly mailboxes as a pool, not 40 overused mailboxes", async () => {
  const { clock, outbound } = over();

  const { data } = await clock.settle(
    outbound.insights.senderLoad({
      max_campaigns_per_sender: 3,
      statuses: ["active", "completed", "draft", "paused"],
    })
  );

  // One campaign on the tag is a draft and one completed; all 4 count.
  assert.deepEqual(data.overused, []);
  assert.equal(data.pools.length, 1);
  assert.equal(data.pools[0]?.tag, "Pool A");
  assert.equal(data.pools[0]?.senders, 40);
  assert.equal(data.pools[0]?.campaigns, 4);
  // 4 campaigns over 40 mailboxes, by hand.
  assert.equal(data.pools[0]?.perSender, 0.1);
  assert.equal(data.pools[0]?.overused, false);
});
