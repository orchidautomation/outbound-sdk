import assert from "node:assert/strict";
import { test } from "node:test";

import { createOutbound, OutboundError } from "../src/index.ts";
import { memory } from "../src/memory/index.ts";
import type { MemoryData } from "../src/memory/index.ts";

const outboundOf = (campaigns: NonNullable<MemoryData["campaigns"]>) =>
  createOutbound({ adapter: memory({ data: { campaigns } }) });

test("campaignSettings lists every campaign's sender selection, by address and by tag", async () => {
  const outbound = outboundOf([
    { id: "c1", senderAddresses: ["One@Example.com"] },
    { id: "c2", senderTags: ["Pool A"] },
    { id: "c3" },
  ]);

  const items = await outbound.campaignSettings.listAll().toArray();

  assert.deepEqual(
    items.map((item) => [item.sourceId, item.senderSelection]),
    [
      ["c1", { senders: ["one@example.com"], tags: [] }],
      ["c2", { senders: [], tags: [{ id: "Pool A", label: "Pool A" }] }],
      ["c3", null],
    ]
  );
  assert.deepEqual(
    (await outbound.campaign("c2").settings()).senderSelection,
    { senders: [], tags: [{ id: "Pool A", label: "Pool A" }] },
    "the campaign's own settings say the same"
  );
});

test("campaignSettings is unsupported when no campaign names its senders, and says so before any read", async () => {
  const outbound = outboundOf([{ id: "c1" }]);

  assert.equal(outbound.capabilities["campaigns.settingsList"], false);

  await assert.rejects(
    async () => await outbound.campaignSettings.list(),
    (error: unknown) => OutboundError.is(error) && error.code === "Unsupported"
  );
});
