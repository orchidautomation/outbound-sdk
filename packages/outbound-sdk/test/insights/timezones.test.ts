import assert from "node:assert/strict";
import { test } from "node:test";

import { clients } from "../../src/clients/index.ts";
import { createOutbound, OutboundError } from "../../src/index.ts";
import { insights, insightTools } from "../../src/insights/index.ts";
import { localTimezone } from "../../src/internal/index.ts";
import { memory } from "../../src/memory/index.ts";
import type { MemoryData } from "../../src/memory/index.ts";

const message = (id: string, direction: "in" | "out", sentAt: string) => ({
  campaignId: "acme",
  direction,
  id,
  leadId: "l1",
  sentAt,
});

// 2026-01-06 is a Tuesday. 2026-03-08 is a Sunday, the day New York's clocks
// jump from 02:00 EST to 03:00 EDT at 07:00 UTC.
const data: MemoryData = {
  campaigns: [
    { id: "acme", name: "Acme", status: "active", tags: ["acme"] },
    { id: "globex", name: "Globex", status: "active", tags: ["globex"] },
  ],
  leads: [
    {
      campaignId: "acme",
      createdAt: "2026-01-06T03:00:00.000Z",
      email: "a@early.example",
      id: "l1",
    },
    {
      campaignId: "acme",
      createdAt: "2026-01-06T12:00:00.000Z",
      email: "b@noon.example",
      id: "l2",
    },
  ],
  messages: [
    message("m1", "out", "2026-01-05T12:00:00.000Z"),
    message("m2", "in", "2026-01-06T03:00:00.000Z"),
  ],
  stats: [
    {
      campaignId: "acme",
      counts: { replied: 1, sent: 10 },
      date: "2026-01-05",
    },
  ],
};

const rules = [
  { campaignTag: "acme", client: "Acme" },
  { campaignTag: "globex", client: "Globex" },
];

const at = (timezones: Record<string, string | number> = {}, source = data) =>
  createOutbound({
    adapter: memory({ data: source, workspaceId: "agency" }),
    plugins: [clients({ rules, timezones }), insights()],
  });

const now = Date.parse("2026-01-10T12:00:00.000Z");
const since = "2026-01-01T00:00:00Z";

const busiest = (table: {
  readonly topWeekday: string | null;
  readonly topHour: number | null;
}) => [table.topWeekday, table.topHour];

test("03:00 UTC lands on the previous local day for a UTC-5 client", async () => {
  const { data: timing } = await at({ Acme: -300 }).insights.replyTiming(
    { campaign: "memory:agency:acme", since },
    { now }
  );

  assert.deepEqual(busiest(timing.replies), ["Monday", 22]);
  assert.equal(timing.timezone, -300);
  assert.equal(timing.timezoneOffsetMinutes, -300);
});

test("a DST day buckets on each side of the jump", async () => {
  const spring: MemoryData = {
    ...data,
    messages: [
      message("m1", "out", "2026-03-07T12:00:00.000Z"),
      message("m2", "in", "2026-03-08T06:30:00.000Z"),
      message("m3", "out", "2026-03-08T06:45:00.000Z"),
      message("m4", "in", "2026-03-08T07:30:00.000Z"),
    ],
  };

  const { data: timing } = await at({}, spring).insights.replyTiming(
    { since, timezone: "America/New_York" },
    { now: Date.parse("2026-03-10T12:00:00.000Z") }
  );

  assert.deepEqual(
    timing.replies.byHour.flatMap(({ count, hour }) =>
      count > 0 ? [[hour, count]] : []
    ),
    [
      [1, 1],
      [3, 1],
    ]
  );
  assert.equal(timing.timezoneOffsetMinutes, null);

  // The local day is 23 hours long.
  const day = localTimezone("America/New_York").bounds("2026-03-08");
  assert.equal(day.end - day.start, 23 * 3_600_000);
});

test("local day bounds filter lead times", async () => {
  const outbound = at();
  const input = { from: "2026-01-05", min_leads: 1, to: "2026-01-05" };

  const utc = await outbound.insights.bouncesByRecipientDomain(input);

  const local = await outbound.insights.bouncesByRecipientDomain({
    ...input,
    timezone: -300,
  });

  // 03:00 UTC on the 6th is 22:00 on the 5th at UTC-5; noon UTC is the 6th.
  assert.equal(utc.data.totals.leadsRead, 0);
  assert.equal(local.data.totals.leadsRead, 1);
});

test("vendor daily counts carry the note and never claim local days", async () => {
  // 03:00 UTC on the 10th is the 9th at UTC-5.
  const result = await at({ Acme: -300 }).insights.periodComparison(
    { days: 2, min_sent: 0, tag: "acme" },
    { now: Date.parse("2026-01-10T03:00:00.000Z") }
  );

  assert.deepEqual(result.data.current, {
    from: "2026-01-07",
    to: "2026-01-08",
  });
  assert.equal(result.meta.evidence, "derived");
  assert.equal(result.meta.complete, true);
  assert.ok(
    result.meta.notes.some(
      (note) =>
        note.includes("UTC-05:00") && note.includes("not local-day numbers")
    )
  );
});

test("a local day that ended before UTC's is marked incomplete", async () => {
  // 20:00 UTC on the 9th is already the 10th at UTC+10.
  const result = await at().insights.periodComparison(
    { days: 1, timezone: 600 },
    { now: Date.parse("2026-01-09T20:00:00.000Z") }
  );

  assert.equal(result.data.current.to, "2026-01-09");
  assert.equal(result.meta.complete, false);
});

test("an explicit zone beats the client's zone", async () => {
  const { data: timing } = await at({ Acme: -300 }).insights.replyTiming(
    { campaign: "memory:agency:acme", since, timezone: 60 },
    { now }
  );

  assert.deepEqual(busiest(timing.replies), ["Tuesday", 4]);

  const offset = await at({ Acme: -300 }).insights.replyTiming(
    { campaign: "memory:agency:acme", since, timezone_offset_minutes: 0 },
    { now }
  );

  assert.deepEqual(busiest(offset.data.replies), ["Tuesday", 3]);
});

test("campaigns of clients with different zones stay on UTC and say so", async () => {
  const result = await at({ Acme: -300 }).insights.campaignRanking({
    campaign_name: "*",
    from: "2026-01-01",
  });

  assert.ok(
    result.meta.notes.some((note) => note.includes("different timezones"))
  );
  assert.ok(!result.meta.notes.some((note) => note.includes("not local-day")));
});

test("no zone leaves the answer as it was", async () => {
  const plain = createOutbound({
    adapter: memory({ data, workspaceId: "agency" }),
    plugins: [clients({ rules }), insights()],
  });

  const result = await plain.insights.replyTiming(
    { campaign: "memory:agency:acme", since },
    { now }
  );

  assert.equal(result.data.timezoneOffsetMinutes, 0);
  assert.ok(!("timezone" in result.data));
  assert.deepEqual(busiest(result.data.replies), ["Tuesday", 3]);

  const compared = await plain.insights.periodComparison(
    { days: 2, tag: "acme" },
    { now: Date.parse("2026-01-10T03:00:00.000Z") }
  );

  assert.deepEqual(compared.data.current, {
    from: "2026-01-08",
    to: "2026-01-09",
  });
  assert.equal(compared.meta.evidence, "exact");
});

test("a settings audit takes today from each campaign's client", async () => {
  const ending: MemoryData = {
    campaigns: [
      {
        id: "acme",
        settings: { endDate: "2026-01-09" },
        status: "active",
        tags: ["acme"],
      },
    ],
  };

  const passed = async (timezones: Record<string, number>) => {
    const result = await at(timezones, ending).insights.settingsAudit(
      {},
      { now: Date.parse("2026-01-10T03:00:00.000Z") }
    );

    return result.data.campaigns.some((campaign) =>
      campaign.findings.some((finding) => finding.check === "end_date_passed")
    );
  };

  assert.equal(await passed({}), true);
  assert.equal(await passed({ Acme: -300 }), false);
});

test("an unknown zone is Invalid, and tools do not list the field", async () => {
  await assert.rejects(
    at().insights.periodComparison({ timezone: "Mars/Olympus_Mons" }),
    (error: unknown) => OutboundError.is(error) && error.code === "Invalid"
  );
  await assert.rejects(
    at().insights.replyTiming({ timezone: 0, timezone_offset_minutes: 0 }),
    (error: unknown) => OutboundError.is(error) && error.code === "Invalid"
  );
  assert.ok(
    insightTools(at()).every(
      (tool) => !JSON.stringify(tool.parameters).includes('"timezone"')
    )
  );
});
