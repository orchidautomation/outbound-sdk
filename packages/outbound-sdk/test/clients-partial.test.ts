import assert from "node:assert/strict";
import { test } from "node:test";

import { clients } from "../src/clients/index.ts";
import { combine } from "../src/combine/index.ts";
import { createOutbound } from "../src/index.ts";
import { memory } from "../src/memory/index.ts";

test("clients.stats partial mode sums complete combined workspaces", async () => {
  const outbound = createOutbound({
    adapter: combine([
      memory({
        data: {
          campaigns: [{ id: "c1" }],
          stats: [
            {
              campaignId: "c1",
              counts: { sent: 40 },
              date: "2026-10-05",
            },
          ],
        },
        name: "mailtool",
        workspaceId: "acme",
      }),
      memory({
        data: {
          campaigns: [{ id: "c2" }],
          stats: [
            {
              campaignId: "c2",
              counts: { sent: 25 },
              date: "2026-10-05",
            },
          ],
        },
        name: "mailtool",
        workspaceId: "globex",
      }),
    ]),
    plugins: [clients()],
  });

  const result = await outbound.clients.stats({ partial: true });

  assert.deepEqual(
    result.clients.map(({ client, campaigns, counts }) => [
      client,
      campaigns,
      counts.sent,
    ]),
    [
      ["acme", 1, 40],
      ["globex", 1, 25],
    ]
  );
  assert.deepEqual(result.failed, []);
  assert.deepEqual(result.meta, { complete: true, notes: [] });
  assert.equal(result.requests, 0);
});
