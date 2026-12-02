import assert from "node:assert/strict";
import { test } from "node:test";

import { clients } from "../../src/clients/index.ts";
import { createOutbound, OutboundError } from "../../src/index.ts";
import { memory } from "../../src/memory/index.ts";
import type { MemoryData } from "../../src/memory/index.ts";

const rules = [
  { campaignTag: "acme", client: "Acme" },
  { campaignTag: "globex", client: "Globex" },
] as const;

const data: MemoryData = {
  campaigns: [
    { id: "acme", tags: ["acme"] },
    { id: "globex", tags: ["globex"] },
  ],
  stats: [
    { campaignId: "acme", counts: { sent: 2 }, date: "2026-01-01" },
    { campaignId: "acme", counts: { sent: 13 }, date: "2026-01-02" },
    { campaignId: "acme", counts: { sent: 17 }, date: "2026-01-03" },
    { campaignId: "acme", counts: { sent: 2 }, date: "2026-03-08" },
    { campaignId: "acme", counts: { sent: 3 }, date: "2026-03-09" },
    { campaignId: "acme", counts: { sent: 5 }, date: "2026-03-10" },
    { campaignId: "globex", counts: { sent: 7 }, date: "2026-01-01" },
    { campaignId: "globex", counts: { sent: 11 }, date: "2026-01-02" },
    { campaignId: "globex", counts: { sent: 2 }, date: "2026-03-08" },
    { campaignId: "globex", counts: { sent: 3 }, date: "2026-03-09" },
    { campaignId: "globex", counts: { sent: 5 }, date: "2026-03-10" },
  ],
};

const outbound = (timezones: Readonly<Record<string, string | number>> = {}) =>
  createOutbound({
    adapter: memory({ data, workspaceId: "agency" }),
    plugins: [clients({ rules, timezones })],
  });

test("timezoneOf returns configured zones and undefined for UTC clients", () => {
  const scoped = outbound({ Acme: "America/New_York", Globex: -300 });

  assert.equal(scoped.clients.timezoneOf("Acme"), "America/New_York");
  assert.equal(scoped.clients.timezoneOf("Globex"), -300);
  assert.equal(scoped.clients.timezoneOf("unconfigured"), undefined);
});

test("invalid IANA names, offsets, and timezone keys are Invalid at creation", () => {
  assert.throws(
    () => clients({ rules, timezones: { Acme: "Mars/Olympus_Mons" } }),
    (error: unknown) => OutboundError.is(error) && error.code === "Invalid"
  );
  assert.throws(
    () => clients({ rules, timezones: { Acme: -300.5 } }),
    (error: unknown) => OutboundError.is(error) && error.code === "Invalid"
  );
  assert.throws(
    () => clients({ rules, timezones: { Unknown: "UTC" } }),
    (error: unknown) => OutboundError.is(error) && error.code === "Invalid"
  );
  assert.throws(
    () => clients({ rules, timezones: { Acme: 841 } }),
    (error: unknown) => OutboundError.is(error) && error.code === "Invalid"
  );
});

test("a UTC-5 one-sided stats range ends on the previous local day", async () => {
  const scoped = createOutbound({
    adapter: memory({ data, workspaceId: "agency" }),
    plugins: [clients({ rules, timezones: { Globex: -300 } })],
    runtime: { now: () => Date.UTC(2026, 0, 2, 3) },
  });

  const stats = await scoped.clients.stats({ from: "2026-01-01" });
  const globex = stats.find((entry) => entry.client === "Globex");

  assert.equal(globex?.counts.sent, 7);
});

test("IANA and fixed-offset clients use their local day across spring DST", async () => {
  const scoped = createOutbound({
    adapter: memory({ data, workspaceId: "agency" }),
    plugins: [
      clients({ rules, timezones: { Acme: "America/New_York", Globex: -300 } }),
    ],
    runtime: { now: () => Date.UTC(2026, 2, 9, 4, 30) },
  });

  // At 2026-03-09T04:30Z, New York is 00:30 EDT on March 9; UTC-5 is still March 8.
  const read = await scoped.clients.read({ from: "2026-03-08" });

  assert.deepEqual(
    read.clients.map(({ client, counts }) => [client, counts.sent]),
    [
      ["Acme", 5],
      ["Globex", 2],
    ]
  );
});

test("clients without a timezone preserve an open stats end", async () => {
  const scoped = createOutbound({
    adapter: memory({ data, workspaceId: "agency" }),
    plugins: [clients({ rules, timezones: { Acme: "America/New_York" } })],
    runtime: { now: () => Date.UTC(2026, 0, 2, 3) },
  });

  const stats = await scoped.clients.stats({ from: "2026-01-01" });

  assert.deepEqual(
    stats.map(({ client, counts }) => [client, counts.sent]),
    [
      ["Acme", 2],
      ["Globex", 28],
    ]
  );
});

test("explicit stats bounds are unchanged for a timezone client", async () => {
  const scoped = outbound({ Acme: "America/New_York" });

  const stats = await scoped.clients.stats({
    from: "2026-01-01",
    to: "2026-01-02",
  });

  const acme = stats.find((entry) => entry.client === "Acme");

  assert.equal(acme?.counts.sent, 15);
});
