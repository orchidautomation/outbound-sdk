import assert from "node:assert/strict";
import { test } from "node:test";

import { createOutbound } from "../../src/index.ts";
import { insights } from "../../src/insights/index.ts";
import { memory } from "../../src/memory/index.ts";
import type { MemoryData } from "../../src/memory/index.ts";
import { single } from "./helpers.ts";
import { ref, refused } from "./senders-helpers.ts";

const DATA: MemoryData = {
  campaigns: [
    { id: "c1", name: "Running" },
    { id: "c2", name: "On hold", status: "paused" },
    { id: "c3", name: "Not started", status: "draft" },
    {
      id: "c4",
      name: "From the pool",
      settings: { senderTags: ["Pool A"] },
      status: "paused",
    },
    { id: "c5", name: "Nobody", status: "completed" },
  ],
  senders: [
    { address: "a@example.com", campaignIds: ["c1", "c2"], id: "s1" },
    { address: "b@example.com", id: "s2", tags: ["pool a"] },
    {
      address: "c@example.com",
      campaignIds: ["c3"],
      id: "s3",
      tags: ["Pool A"],
    },
    { address: "d@example.com", id: "s4" },
  ],
};

test("sender_campaigns lists each sender's campaigns of every status, and how each campaign picks its senders", async () => {
  const result = await single(DATA).insights.senderCampaigns({});
  const { data } = result;

  assert.equal(result.insight, "sender_campaigns");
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
        "a@example.com",
        [
          ["Running", "active", "sender"],
          ["On hold", "paused", "sender"],
        ],
      ],
      ["b@example.com", [["From the pool", "paused", "tag"]]],
      [
        "c@example.com",
        [
          ["Not started", "draft", "sender"],
          ["From the pool", "paused", "tag"],
        ],
      ],
      ["d@example.com", []],
    ]
  );
  assert.deepEqual(
    data.campaigns.map((campaign) => [
      campaign.campaignName,
      campaign.selection,
      campaign.senders,
      campaign.tags,
    ]),
    [
      ["Running", "senders", 1, []],
      ["On hold", "senders", 1, []],
      ["Not started", "senders", 1, []],
      ["From the pool", "tags", 2, ["Pool A"]],
      ["Nobody", "none", 0, []],
    ]
  );
  assert.deepEqual(data.totals, {
    attachedSenders: 3,
    campaigns: 5,
    campaignsByStatus: { active: 1, completed: 1, draft: 1, paused: 2 },
    senders: 4,
    unattachedSenders: 1,
  });
  assert.equal(result.meta.complete, true);
  assert.equal(data.senders[0]?.sender, ref("s1"));
});

test("sender_campaigns stops at max_campaigns and says so", async () => {
  const result = await single(DATA).insights.senderCampaigns({
    max_campaigns: 2,
  });

  assert.equal(result.data.totals.campaigns, 2);
  assert.equal(result.meta.complete, false);
  assert.ok(result.meta.notes.some((note) => note.includes("max_campaigns")));
});

test("sender_campaigns reads a campaign the settings listing left out on its own", async () => {
  const adapter = memory({ data: DATA, workspaceId: "agency" });
  const { listCampaignSettings } = adapter;

  const outbound = createOutbound({
    adapter: {
      ...adapter,
      // A listing that leaves out "Running".
      listCampaignSettings: async (query, ctx) => {
        assert.ok(listCampaignSettings);
        const page = await listCampaignSettings(query, ctx);

        return {
          ...page,
          items: page.items.filter((each) => each.campaignRef !== ref("c1")),
        };
      },
    },
    plugins: [insights()],
  });

  const result = await outbound.insights.senderCampaigns({});

  assert.deepEqual(
    result.data.senders[0]?.campaigns.map((each) => [
      each.campaignName,
      each.via,
    ]),
    [
      ["Running", "sender"],
      ["On hold", "sender"],
    ]
  );
  assert.equal(result.data.campaigns[0]?.selection, "senders");
  assert.equal(result.meta.complete, true);
});

test("sender_campaigns maps from each campaign's senders when the provider reports no selection", async () => {
  const result = await single(DATA, {
    "campaigns.settingsList": false,
  }).insights.senderCampaigns({});

  assert.ok(
    result.data.senders.every((sender) =>
      sender.campaigns.every((each) => each.via === "listed")
    )
  );
  assert.deepEqual(
    result.data.campaigns.map((campaign) => campaign.selection),
    ["listed", "listed", "listed", "listed", "listed"]
  );
  // The pool's two senders are found through the campaign's own listing.
  assert.equal(result.data.campaigns[3]?.senders, 2);
});

test("sender_campaigns is refused when the adapter can list neither selection nor a campaign's senders", async () => {
  await refused(
    () =>
      single(DATA, {
        "campaigns.settingsList": false,
        "senders.byCampaign": false,
      }).insights.senderCampaigns({}),
    "senders.byCampaign"
  );
  await refused(
    () => single(DATA, { "senders.list": false }).insights.senderCampaigns({}),
    "senders.list"
  );
});
