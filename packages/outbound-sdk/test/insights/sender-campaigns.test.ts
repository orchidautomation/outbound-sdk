import assert from "node:assert/strict";
import { test } from "node:test";

import { createOutbound, MemoryRateLimitStore } from "../../src/index.ts";
import { insights } from "../../src/insights/index.ts";
import type { MemoryData } from "../../src/memory/index.ts";
import { fixtureHandler } from "../helpers/adapter-suite.ts";
import { createClock } from "../helpers/clock.ts";
import { fixture } from "../helpers/fixtures.ts";
import { createFetch, json } from "../helpers/http.ts";
import type { RecordedRequest } from "../helpers/http.ts";
import { suite } from "../instantly/suite.ts";
import { NOW, single } from "./helpers.ts";
import { ref } from "./senders-helpers.ts";

const DATA: MemoryData = {
  campaigns: [
    {
      id: "c1",
      name: "By address",
      senderAddresses: ["One@Example.com"],
      status: "active",
    },
    { id: "c2", name: "By tag", senderTags: ["Pool A"], status: "paused" },
    {
      id: "c3",
      name: "Both",
      senderAddresses: ["one@example.com"],
      senderTags: ["Pool A"],
      status: "draft",
    },
    {
      id: "c4",
      name: "Names nothing",
      senderAddresses: [],
      status: "completed",
    },
  ],
  senders: [
    { address: "one@example.com", id: "s1", tags: ["Pool A"] },
    { address: "two@example.com", id: "s2", tags: ["pool a"] },
    { address: "three@example.com", id: "s3" },
  ],
};

test("sender_campaigns lists every sender's campaigns of any status, by address and by tag", async () => {
  const result = await single(DATA).insights.senderCampaigns({}, { now: NOW });
  const { data } = result;

  assert.equal(result.insight, "sender_campaigns");
  assert.equal(result.meta.complete, true, result.meta.notes.join("\n"));

  // s1 is named by c1 and c3 and carries c2's and c3's tag: named wins over the tag.
  assert.deepEqual(
    data.senders.map((sender) => [
      sender.address,
      sender.campaigns.map((each) => [
        each.campaignName,
        each.status,
        each.via,
      ]),
    ]),
    [
      [
        "one@example.com",
        [
          ["By address", "active", "sender"],
          ["By tag", "paused", "tag"],
          ["Both", "draft", "sender"],
        ],
      ],
      [
        "two@example.com",
        [
          ["By tag", "paused", "tag"],
          ["Both", "draft", "tag"],
        ],
      ],
      ["three@example.com", []],
    ]
  );
  assert.deepEqual(data.senders[1]?.campaigns[0]?.tags, ["Pool A"]);
  assert.deepEqual(
    data.campaigns.map((campaign) => [
      campaign.campaign,
      campaign.selection,
      campaign.senders,
      campaign.tags,
    ]),
    [
      [ref("c1"), "senders", 1, []],
      [ref("c2"), "tags", 2, ["Pool A"]],
      [ref("c3"), "both", 2, ["Pool A"]],
      [ref("c4"), "none", 0, []],
    ]
  );
  assert.deepEqual(data.totals, {
    attachedSenders: 2,
    campaigns: 4,
    campaignsByStatus: { active: 1, completed: 1, draft: 1, paused: 1 },
    senders: 3,
    unattachedSenders: 1,
  });
});

test("sender_campaigns stops at max_campaigns and says so", async () => {
  const result = await single(DATA).insights.senderCampaigns(
    { max_campaigns: 2 },
    { now: NOW }
  );

  assert.equal(result.meta.complete, false);
  assert.equal(result.data.campaigns.length, 2);
  assert.ok(
    result.meta.notes.some((note) => note.includes("max_campaigns")),
    result.meta.notes.join("\n")
  );
});

test("sender_campaigns maps from each campaign's senders when the provider reports no selection", async () => {
  const data: MemoryData = {
    campaigns: [
      { id: "c1", name: "One", status: "paused" },
      { id: "c2", name: "Two" },
    ],
    senders: [
      { address: "a@example.com", campaignIds: ["c1", "c2"], id: "s1" },
      { address: "b@example.com", id: "s2" },
    ],
  };

  const outbound = single(data);

  assert.equal(outbound.capabilities["campaigns.settingsList"], false);

  const result = await outbound.insights.senderCampaigns({}, { now: NOW });

  assert.deepEqual(
    result.data.senders.map((sender) => [
      sender.address,
      sender.campaigns.map((each) => [
        each.campaignName,
        each.status,
        each.via,
      ]),
    ]),
    [
      [
        "a@example.com",
        [
          ["One", "paused", "listed"],
          ["Two", "active", "listed"],
        ],
      ],
      ["b@example.com", []],
    ]
  );
  assert.deepEqual(
    result.data.campaigns.map((campaign) => campaign.selection),
    ["listed", "listed"]
  );
});

test("sender_campaigns is refused before any request when the tool can neither list settings nor a campaign's senders", async () => {
  await assert.rejects(
    async () =>
      await single(DATA, {
        "campaigns.settingsList": false,
        "senders.byCampaign": false,
      }).insights.senderCampaigns({}, { now: NOW }),
    /not available/u
  );
});

// Instantly, with 270 mailboxes and 12 campaigns: AC1.
const MAILBOXES = 270;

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

const POOL = "01a1d77f-5e57-7861-bab6-41dac7e7804b";

// Statuses 0, 1, 2, 3, 4 and -1 twice each.
const STATUSES = [0, 1, 2, 3, 4, -1, 0, 1, 2, 3, 4, -1];

const mailboxes = Array.from({ length: MAILBOXES }, (_, index) => ({
  ...account,
  email: address(index),
  // Mailboxes 0 to 39 carry the pool's tag.
  tags: index < 40 ? [{ id: POOL, label: "Warm pool" }] : [],
}));

const campaigns = STATUSES.map((status, index) => ({
  ...campaign,
  // Four campaigns send from the pool's tag, eight name 5 addresses each.
  email_list:
    index < 4
      ? []
      : [0, 1, 2, 3, 4].map((at) => address(40 + (index - 4) * 5 + at)),
  email_tag_list: index < 4 ? [POOL] : [],
  id: `01a1d77f-5e23-7a9a-9112-${String(index).padStart(12, "0")}`,
  name: `Campaign ${index + 1}`,
  status,
}));

/** A page by `limit` and `starting_after`; Instantly sends a next marker on a last page too. */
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
  const last = slice.at(-1);

  return json({ items: slice, next_starting_after: last?.[key] });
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

    case "/api/v2/custom-tag-mappings": {
      return json({ items: [] });
    }

    case "/api/v2/custom-tags": {
      return json({ items: [{ id: POOL, label: "Warm pool" }] });
    }

    default: {
      return undefined;
    }
  }
};

const instantlyOutbound = () => {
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

  return { http, outbound, settle: clock.settle };
};

test("sender_campaigns maps 270 Instantly senders to campaigns in a handful of requests", async () => {
  const { http, outbound, settle } = instantlyOutbound();

  const result = await settle(
    outbound.insights.senderCampaigns({}, { now: NOW })
  );

  assert.equal(result.meta.complete, true, result.meta.notes.join("\n"));

  // By hand: 4 account pages (100, 100, 70 and the empty page after the last
  // marker), 3 for the 12 campaigns (a page, its tag-assignment read and the
  // empty page after it) and 3 for their settings (a page, one tag-label
  // lookup and the empty page): 10 in all.
  assert.equal(result.meta.requests, http.requests.length);
  assert.equal(http.requests.length, 10);

  const named = new Set(["draft", "active", "paused", "completed"]);

  for (const sender of result.data.senders) {
    for (const each of sender.campaigns) {
      assert.ok(
        named.has(each.status),
        `${each.status} is a name, not a number`
      );
    }
  }

  const pooled = result.data.senders.slice(0, 40);
  assert.ok(
    pooled.every(
      (sender) =>
        sender.campaigns.length === 4 &&
        sender.campaigns.every((each) => each.via === "tag")
    ),
    "every pool mailbox is on the four tag campaigns"
  );
  assert.equal(result.data.senders[40]?.campaigns.length, 1);
  assert.equal(result.data.totals.senders, MAILBOXES);
  assert.equal(result.data.totals.attachedSenders, 40 + 40);
});
