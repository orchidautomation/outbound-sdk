// OUT-272: stats for the sender scope give a row for every sender asked
// about. The memory adapter reads each one (0 for a sender with nothing, a
// day-by-day row for each day of the range); a sender its adapter could not
// read is left out by the adapter, and the shared layer gives it a row of
// nulls and says the answer is partial.

import assert from "node:assert/strict";
import { test } from "node:test";

import { createOutbound } from "../src/index.ts";
import { memory } from "../src/memory/index.ts";
import type { MemoryData } from "../src/memory/index.ts";

const DATA: MemoryData = {
  campaigns: [{ id: "c1" }],
  senders: [
    { address: "a@alpha.example", id: "s1" },
    { address: "b@alpha.example", id: "s2" },
    { address: "c@alpha.example", id: "s3" },
  ],
  stats: [
    {
      campaignId: "c1",
      counts: { bounced: 1, sent: 10 },
      date: "2026-11-02",
      senderId: "s1",
    },
    {
      campaignId: "c1",
      counts: { bounced: 0, sent: 5 },
      date: "2026-11-02",
      senderId: "s2",
    },
    {
      campaignId: "c1",
      counts: { bounced: 0, sent: 4 },
      date: "2026-11-04",
      senderId: "s2",
    },
  ],
};

const ref = (id: string) => `memory:default:${id}`;

test("memory: every sender has a row, and one with nothing in the range has zeros, not nulls", async () => {
  const outbound = createOutbound({ adapter: memory({ data: DATA }) });
  const result = await outbound.stats({ scope: "sender" });

  assert.equal(result.meta.complete, true);

  assert.deepEqual(
    result.rows.map((row) => [row.scopeRef, row.sent, row.bounced]),
    [
      [ref("s1"), 10, 1],
      [ref("s2"), 9, 0],
      [ref("s3"), 0, 0],
    ]
  );

  const idle = result.rows.at(2);
  // Memory's seeds carry no delivered count, so it stays unknown.
  assert.equal(idle?.delivered, null);
  assert.equal(idle?.evidence, "derived");
});

test("memory: by day gives each sender a row for every day of the range", async () => {
  const outbound = createOutbound({ adapter: memory({ data: DATA }) });

  const result = await outbound.stats({
    by: "day",
    from: "2026-11-01",
    scope: "sender",
    scopeIds: ["s2", "s3"],
    to: "2026-11-04",
  });

  assert.deepEqual(
    result.rows.map((row) => [row.scopeRef, row.date, row.sent]),
    [
      [ref("s2"), "2026-11-01", 0],
      [ref("s2"), "2026-11-02", 5],
      [ref("s2"), "2026-11-03", 0],
      [ref("s2"), "2026-11-04", 4],
      [ref("s3"), "2026-11-01", 0],
      [ref("s3"), "2026-11-02", 0],
      [ref("s3"), "2026-11-03", 0],
      [ref("s3"), "2026-11-04", 0],
    ]
  );
});

test("a sender its adapter left out gets a row of nulls and the answer says it is partial, never 0", async () => {
  const base = memory({ data: DATA });

  const lossy = {
    ...base,
    stats: async (
      ...args: Parameters<NonNullable<typeof base.stats>>
    ): Promise<Awaited<ReturnType<NonNullable<typeof base.stats>>>> =>
      (await base.stats?.(...args))?.filter(
        (row) => row.scopeRef !== ref("s3")
      ) ?? [],
  };

  const outbound = createOutbound({ adapter: lossy });
  const result = await outbound.stats({ scope: "sender" });

  assert.equal(result.rows.length, 3);
  assert.equal(result.meta.complete, false);

  const lost = result.rows.find((row) => row.scopeRef === ref("s3"));
  assert.equal(lost?.sent, null);
  assert.equal(lost?.bounced, null);
  assert.equal(lost?.date, null);
  assert.equal(lost?.provider, "memory");
  assert.equal(lost?.workspaceId, "default");

  assert.ok(
    result.meta.notes.some((note) => /1 of 3 senders/u.test(note)),
    result.meta.notes.join(" | ")
  );

  // A sender the adapter did read keeps its counts.
  assert.equal(result.rows.find((row) => row.scopeRef === ref("s1"))?.sent, 10);

  // Naming the sender twice, once as a ref, does not make two rows.
  const twice = await outbound.stats({
    scope: "sender",
    scopeIds: ["s3", ref("s3")],
  });

  assert.equal(twice.rows.length, 1);
});
