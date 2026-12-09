// lead_runway and campaign_trend follow the client's timezone as insights do
// (OUT-268, after OUT-267): the days they read are the client's local days,
// and a vendor's daily counts say they are not local-day numbers. The tools
// read the real clock, so zones 26 hours apart (UTC+14 and UTC-12) stand in
// for "a zone whose date differs from UTC's", and every expected date is
// worked out here from the epoch, not by the code under test.

import assert from "node:assert/strict";
import { mock, test } from "node:test";

import { clients } from "../src/clients/index.ts";
import { createOutbound } from "../src/index.ts";
import { memory } from "../src/memory/index.ts";
import type { MemoryData } from "../src/memory/index.ts";
import { createTools } from "../src/tools/index.ts";
import type { ToolResult } from "../src/tools/index.ts";

const DAY_MS = 86_400_000;
const MINUTE_MS = 60_000;

/** The calendar day, `YYYY-MM-DD`, `days` after the one the instant falls on at `offsetMinutes` from UTC. */
const dayAt = (offsetMinutes: number, days = 0): string =>
  new Date(Date.now() + offsetMinutes * MINUTE_MS + days * DAY_MS)
    .toISOString()
    .slice(0, 10);

const EAST = 840;
const WEST = -720;

// One stats row for each of the last five UTC days, each with its own count
// of leads started, so the days a tool read can be told from the pace.
const started = (days: number): number => 10 + days;

const data: MemoryData = {
  campaigns: [
    { id: "acme", name: "Acme", status: "active", tags: ["acme"] },
    { id: "globex", name: "Globex", status: "active", tags: ["globex"] },
  ],
  leads: [
    { campaignId: "acme", id: "l1", status: "active" },
    { campaignId: "acme", id: "l2", status: "active" },
  ],
  stats: [0, 1, 2, 3, 4, 5].map((days) => ({
    campaignId: "acme",
    counts: { contacted: started(days), replied: days, sent: 20 },
    date: dayAt(0, -days),
  })),
};

const rules = [
  { campaignTag: "acme", client: "Acme" },
  { campaignTag: "globex", client: "Globex" },
];

const toolsFor = (timezones: Record<string, string | number> | undefined) =>
  createTools(
    createOutbound({
      adapter: memory({ data, workspaceId: "agency" }),
      plugins: timezones === undefined ? [] : [clients({ rules, timezones })],
    })
  );

const ask = async (
  timezones: Record<string, string | number> | undefined,
  name: "campaign_trend" | "lead_runway",
  input: Record<string, unknown> = {}
): Promise<ToolResult> => {
  const tool = toolsFor(timezones).find((candidate) => candidate.name === name);

  assert.ok(tool, `${name} is offered`);

  return await tool.call({ campaign: "memory:agency:acme", ...input } as never);
};

const succeeded = async (...args: Parameters<typeof ask>) => {
  const result = await ask(...args);

  assert.equal(result.ok, true, JSON.stringify(result));

  if (!result.ok) {
    throw new Error("unreachable");
  }

  return result as Extract<ToolResult, { ok: true }> & {
    readonly data: Record<string, unknown>;
  };
};

/** The pace a one-day window gives when it ends on the local yesterday of a zone `offset` minutes from UTC. */
const paceAt = (offset: number): number =>
  started(
    Math.round(
      (Date.parse(`${dayAt(0)}T00:00:00Z`) -
        Date.parse(`${dayAt(offset, -1)}T00:00:00Z`)) /
        DAY_MS
    )
  );

const NOT_LOCAL = /cannot be re-cut for UTC[+-]\d\d:\d\d/u;

test("campaign_trend ends on the client's local today and says its counts are the vendor's days", async () => {
  const result = await succeeded({ Acme: EAST }, "campaign_trend");

  assert.equal(result.data["to"], dayAt(EAST));
  assert.equal(result.data["from"], dayAt(EAST, -30));
  assert.equal(result.meta.evidence, "derived");
  assert.match(result.meta.notes.join("\n"), /UTC\+14:00/u);
});

test("campaign_trend follows an explicit timezone over the client's", async () => {
  const result = await succeeded({ Acme: EAST }, "campaign_trend", {
    timezone: "Etc/GMT+12",
  });

  // Etc/GMT+12 is UTC-12, the other side of the date line from UTC+14.
  assert.equal(result.data["to"], dayAt(WEST));
  assert.match(result.meta.notes.join("\n"), /Etc\/GMT\+12/u);
  assert.notEqual(dayAt(WEST), dayAt(EAST));
});

test("campaign_trend without a zone stays on UTC, exact and with no zone note", async () => {
  for (const timezones of [undefined, {}]) {
    const result = await succeeded(timezones, "campaign_trend");

    assert.equal(result.data["to"], dayAt(0));
    assert.equal(result.meta.evidence, "exact");
    assert.doesNotMatch(result.meta.notes.join("\n"), NOT_LOCAL);
  }
});

test("campaign_trend keeps the days the caller named and still notes the vendor's days", async () => {
  const result = await succeeded({ Acme: EAST }, "campaign_trend", {
    from: dayAt(0, -3),
    to: dayAt(0, -1),
  });

  assert.equal(result.data["from"], dayAt(0, -3));
  assert.equal(result.data["to"], dayAt(0, -1));
  assert.match(result.meta.notes.join("\n"), NOT_LOCAL);
});

test("lead_runway measures its pace over the complete days ending on the client's local yesterday", async () => {
  // A one-day window is the local yesterday alone, so the pace is that day's count.
  const input = { lookback_days: 1 };

  const east = await succeeded({ Acme: EAST }, "lead_runway", input);
  const west = await succeeded({ Acme: WEST }, "lead_runway", input);
  const utc = await succeeded(undefined, "lead_runway", input);

  assert.equal(east.data["contactedPerDay"], paceAt(EAST));
  assert.equal(west.data["contactedPerDay"], paceAt(WEST));
  assert.equal(utc.data["contactedPerDay"], paceAt(0));
  assert.notEqual(east.data["contactedPerDay"], west.data["contactedPerDay"]);
  assert.match(east.meta.notes.join("\n"), /UTC\+14:00/u);
  assert.doesNotMatch(utc.meta.notes.join("\n"), NOT_LOCAL);
  assert.equal(east.meta.evidence, "derived");
});

test("lead_runway follows an explicit timezone over the client's", async () => {
  const result = await succeeded({ Acme: EAST }, "lead_runway", {
    lookback_days: 1,
    timezone: WEST,
  });

  const west = await succeeded({ Acme: WEST }, "lead_runway", {
    lookback_days: 1,
  });

  assert.match(result.meta.notes.join("\n"), /UTC-12:00/u);
  assert.equal(result.data["contactedPerDay"], west.data["contactedPerDay"]);
});

test("both tools refuse a timezone that is not one", async () => {
  for (const name of ["campaign_trend", "lead_runway"] as const) {
    const bad = await ask({ Acme: EAST }, name, { timezone: "Mars/Olympus" });

    assert.equal(bad.ok, false);
    assert.equal(bad.ok ? "" : bad.error.code, "Invalid");
    assert.match(bad.ok ? "" : bad.error.message, /timezone/u);
  }
});

test("a day that has ended in the zone but not in UTC leaves the answer incomplete", async () => {
  // At noon UTC, UTC+14 is already on the next day, so UTC's today has ended there.
  mock.timers.enable({
    apis: ["Date"],
    now: Date.parse("2026-01-01T12:00:00.000Z"),
  });

  try {
    const result = await succeeded({ Acme: EAST }, "campaign_trend", {
      from: "2025-12-31",
      to: "2026-01-01",
    });

    assert.equal(result.meta.complete, false);
    assert.equal(result.meta.evidence, "derived");
    assert.match(
      result.meta.notes.join("\n"),
      /2026-01-01 has ended in UTC\+14:00 but not in UTC/u
    );
  } finally {
    mock.timers.reset();
  }
});

test("campaign_trend and lead_runway list timezone, so a model can pass it", () => {
  for (const name of ["campaign_trend", "lead_runway"]) {
    const tool = toolsFor(undefined).find((each) => each.name === name);
    const schema = tool?.parameters as { properties: Record<string, unknown> };

    assert.ok(Object.hasOwn(schema.properties, "timezone"), name);
  }
});
