import assert from "node:assert/strict";
import { test } from "node:test";

import type { MemoryData } from "../../src/memory/index.ts";
import { NOW, single } from "./helpers.ts";
import { pair, row, unsupported } from "./ops-helpers.ts";

// NOW is 2026-11-14. With days 5 the days checked are 11-09 to 11-13, and
// with baseline_days 7 each is held to the 7 days before it.
const SENT = [
  ["2026-11-02", 100, 1],
  ["2026-11-03", 102, 2],
  ["2026-11-04", 98, 1],
  ["2026-11-05", 100, 2],
  ["2026-11-06", 104, 1],
  ["2026-11-07", 96, 2],
  ["2026-11-08", 100, 1],
  ["2026-11-09", 101, 2],
  // The outage.
  ["2026-11-10", 50, 1],
  ["2026-11-11", 100, 2],
  // 11-12 has no row, so it is inferred as zero from the earlier baseline.
  ["2026-11-13", 99, 30],
] as const;

const DATA: MemoryData = {
  campaigns: [{ id: "c1" }, { id: "c2" }],
  stats: [
    // Replies never move, so their baseline is flat. Bounces are not reported.
    ...SENT.map(([date, sent, positive]) =>
      row("c1", date, { positive, replied: 5, sent })
    ),
    row("c2", "2026-11-10", { sent: 50 }),
    // Today is not over and is not checked.
    row("c1", "2026-11-14", { sent: 1 }),
  ],
};

const INPUT = {
  baseline_days: 7,
  campaign: "memory:agency:c1",
  days: 5,
  metrics: ["sent", "positive", "replied", "bounced"],
} as const;

test("anomalies returns the days that broke from their baseline, newest first, and says what could not be tested", async () => {
  const result = await single(DATA).insights.anomalies(
    { ...INPUT, metrics: [...INPUT.metrics] },
    { now: NOW }
  );

  assert.equal(result.insight, "anomalies");
  assert.equal(result.data.scope, "memory:agency:c1");
  assert.deepEqual(result.data.period, {
    from: "2026-11-09",
    to: "2026-11-13",
  });
  assert.equal(result.data.threshold, 2.5);
  assert.deepEqual(result.data.anomalies, [
    {
      // Baseline 11-06 to 11-12 includes the inferred zero on 11-12: 1, 2, 1, 2, 1, 2, 0.
      baselineMean: 1.2857,
      baselinePoints: 7,
      date: "2026-11-13",
      direction: "above",
      finding:
        "positive was 30 on 2026-11-13, against an average of 1.3 over the 7 earlier baseline points (z = 38).",
      judgedBy: "z_score",
      metric: "positive",
      value: 30,
      zScore: 37.9854,
    },
    {
      baselineMean: 5,
      baselinePoints: 7,
      date: "2026-11-12",
      direction: "below",
      finding:
        "replied was 0 on 2026-11-12, against 5 on each of the 7 earlier baseline points (a flat baseline has no z-score: any other count is flagged).",
      judgedBy: "flat_baseline",
      metric: "replied",
      value: 0,
      zScore: null,
    },
    {
      baselineMean: 100.1667,
      baselinePoints: 6,
      date: "2026-11-12",
      direction: "below",
      finding:
        "sent was 0 on 2026-11-12, against an average of 100.2 over the 6 earlier baseline points (z = -39.1).",
      judgedBy: "z_score",
      metric: "sent",
      value: 0,
      zScore: -39.0887,
    },
    {
      // Baseline 11-03 to 11-09: 102, 98, 100, 104, 96, 100, 101. Mean 100.1429,
      // deviation sqrt(40.857 / 6) = 2.6095; z = -50.1429 / 2.6095 = -19.22.
      baselineMean: 100.1429,
      baselinePoints: 7,
      date: "2026-11-10",
      direction: "below",
      finding:
        "sent was 50 on 2026-11-10, against an average of 100.1 over the 7 earlier baseline points (z = -19.2).",
      judgedBy: "z_score",
      metric: "sent",
      value: 50,
      zScore: -19.2155,
    },
  ]);
  assert.deepEqual(result.data.metrics, [
    {
      daysTested: 5,
      daysWithData: 4,
      metric: "sent",
      reason: null,
      testable: true,
    },
    {
      daysTested: 5,
      daysWithData: 4,
      metric: "positive",
      reason: null,
      testable: true,
    },
    // Replies are 5 every day: a flat baseline is tested, and nothing differs from it.
    {
      daysTested: 5,
      daysWithData: 4,
      metric: "replied",
      reason: null,
      testable: true,
    },
    {
      daysTested: 0,
      daysWithData: 0,
      metric: "bounced",
      reason: "The vendor reports no bounced count for these days.",
      testable: false,
    },
  ]);
  assert.equal(result.meta.complete, true);
  assert.match(result.meta.notes.join("\n"), /1 checked day/u);
});

test("anomalies follows the threshold, the baseline length and the days checked", async () => {
  const outbound = single(DATA);
  const sent = { ...INPUT, metrics: ["sent" as const] };

  const high = await outbound.insights.anomalies(
    { ...sent, threshold: 20 },
    { now: NOW }
  );

  assert.deepEqual(high.data.anomalies, []);
  assert.equal(high.data.metrics[0]?.daysTested, 5);

  // The default metrics are sent, replied and bounced.
  const defaults = await outbound.insights.anomalies(
    { baseline_days: 7, campaign: INPUT.campaign, days: 5 },
    { now: NOW }
  );

  assert.deepEqual(
    defaults.data.metrics.map((each) => each.metric),
    ["sent", "replied", "bounced"]
  );
  assert.deepEqual(
    defaults.data.anomalies.map((each) => [each.metric, each.date]),
    [
      ["replied", "2026-11-12"],
      ["sent", "2026-11-12"],
      ["sent", "2026-11-10"],
    ]
  );

  // No day has 8 earlier days of data inside a 7-day baseline.
  const demanding = await outbound.insights.anomalies(
    { ...sent, min_baseline_points: 8 },
    { now: NOW }
  );

  assert.deepEqual(demanding.data.anomalies, []);
  assert.deepEqual(demanding.data.metrics, [
    {
      daysTested: 0,
      daysWithData: 4,
      metric: "sent",
      reason: "Too few earlier days with data to form a baseline.",
      testable: false,
    },
  ]);

  // Three days checked: 11-11 to 11-13, so the outage on 11-10 is only a baseline day.
  const short = await outbound.insights.anomalies(
    { ...sent, days: 3 },
    { now: NOW }
  );

  assert.deepEqual(short.data.period, { from: "2026-11-11", to: "2026-11-13" });
  assert.deepEqual(
    short.data.anomalies.map((each) => [each.date, each.value]),
    [["2026-11-12", 0]]
  );
  assert.equal(short.data.metrics[0]?.daysWithData, 2);
});

// Ten replies a day, then seven from 11-07 on. NOW is 2026-11-14.
const FLAT: MemoryData = {
  campaigns: [{ id: "f1" }],
  stats: Array.from({ length: 13 }, (_, index) => {
    const day = String(index + 1).padStart(2, "0");

    return row("f1", `2026-11-${day}`, {
      replied: index + 1 < 7 ? 10 : 7,
      sent: 100,
    });
  }),
};

test("anomalies keeps a sustained break from a flat baseline visible, and says how it was judged", async () => {
  const result = await single(FLAT).insights.anomalies(
    {
      baseline_days: 6,
      campaign: "memory:agency:f1",
      days: 7,
      metrics: ["replied", "sent"],
    },
    { now: NOW }
  );

  assert.deepEqual(result.data.period, {
    from: "2026-11-07",
    to: "2026-11-13",
  });
  assert.deepEqual(
    result.data.anomalies.map((each) => [
      each.date,
      each.judgedBy,
      each.zScore,
      each.direction,
    ]),
    [
      ["2026-11-13", "flat_baseline", null, "below"],
      ["2026-11-12", "flat_baseline", null, "below"],
      ["2026-11-11", "flat_baseline", null, "below"],
      ["2026-11-10", "flat_baseline", null, "below"],
      ["2026-11-09", "flat_baseline", null, "below"],
      ["2026-11-08", "flat_baseline", null, "below"],
      ["2026-11-07", "flat_baseline", null, "below"],
    ]
  );
  assert.deepEqual(result.data.anomalies.at(-1), {
    baselineMean: 10,
    baselinePoints: 6,
    date: "2026-11-07",
    direction: "below",
    finding:
      "replied was 7 on 2026-11-07, against 10 on each of the 6 earlier baseline points (a flat baseline has no z-score: any other count is flagged).",
    judgedBy: "flat_baseline",
    metric: "replied",
    value: 7,
    zScore: null,
  });
  // The seven lower counts stay flagged against the preserved flat baseline.
  // Sends are 100 every day: every day is tested and none differs.
  assert.deepEqual(result.data.metrics, [
    {
      daysTested: 7,
      daysWithData: 7,
      metric: "replied",
      reason: null,
      testable: true,
    },
    {
      daysTested: 7,
      daysWithData: 7,
      metric: "sent",
      reason: null,
      testable: true,
    },
  ]);

  // A break from a flat baseline sorts before a z-score on the same day.
  const both = await single({
    campaigns: [{ id: "f1" }],
    stats: (FLAT.stats ?? []).map((seed, index) => ({
      ...seed,
      counts: {
        ...seed.counts,
        sent: [100, 104, 96, 100, 102, 98, 50][index] ?? 100,
      },
    })),
  }).insights.anomalies(
    {
      baseline_days: 6,
      campaign: "memory:agency:f1",
      days: 1,
      metrics: ["sent", "replied"],
    },
    { now: Date.parse("2026-11-08T12:00:00.000Z") }
  );

  assert.deepEqual(
    both.data.anomalies.map((each) => [each.metric, each.judgedBy]),
    [
      ["replied", "flat_baseline"],
      ["sent", "z_score"],
    ]
  );
});

test("anomalies adds campaigns together for the workspace and infers a silent checked day", async () => {
  const result = await single(DATA).insights.anomalies(
    { baseline_days: 7, days: 5, metrics: ["sent"] },
    { now: NOW }
  );

  assert.equal(result.data.scope, "workspace");
  // c2 sent 50 on 11-10, so the workspace sent 100 that day: nothing unusual.
  // 11-12 has no workspace row and is treated as zero against its baseline.
  assert.deepEqual(
    result.data.anomalies.map((each) => each.date),
    ["2026-11-12"]
  );
});

test("anomalies has nothing to test without data, and is refused without stats by day or the scope's stats", async () => {
  const empty = await single({ campaigns: [{ id: "c1" }] }).insights.anomalies(
    { campaign: "memory:agency:c1" },
    { now: NOW }
  );

  assert.deepEqual(empty.data.anomalies, []);
  assert.deepEqual(
    empty.data.metrics.map((each) => [each.metric, each.testable, each.reason]),
    [
      ["sent", false, "The vendor reports no sent count for these days."],
      ["replied", false, "The vendor reports no replied count for these days."],
      ["bounced", false, "The vendor reports no bounced count for these days."],
    ]
  );
  // 30 days checked, ending yesterday.
  assert.deepEqual(empty.data.period, { from: "2026-10-15", to: "2026-11-13" });

  await assert.rejects(
    async () =>
      await single(DATA, { "stats.byDay": false }).insights.anomalies({}),
    unsupported("stats.byDay")
  );
  // Without workspace stats the whole workspace is every campaign added up,
  // so with neither it is refused by the insight itself, before any request.
  const noWorkspace = single(DATA, { "stats.workspace": false });

  await assert.rejects(
    async () =>
      await single(DATA, {
        "stats.campaign": false,
        "stats.workspace": false,
      }).insights.anomalies({}),
    (error) =>
      error instanceof Error &&
      error.message ===
        "anomalies is not available for this input: the memory adapter does not support stats.campaign"
  );

  // A campaign is still served there.
  const served = await noWorkspace.insights.anomalies(
    { campaign: "memory:agency:c1" },
    { now: NOW }
  );

  assert.equal(served.data.scope, "memory:agency:c1");
  await assert.rejects(
    async () =>
      await single(DATA, { "stats.campaign": false }).insights.anomalies({
        campaign: "memory:agency:c1",
      }),
    (error) =>
      error instanceof Error &&
      error.message ===
        "anomalies is not available for this input: the memory adapter does not support stats.campaign"
  );
});

test("anomalies adds the tools of a combined instance together day by day", async () => {
  const outbound = pair(DATA, {
    campaigns: [{ channel: "linkedin", id: "k1" }],
    stats: [row("k1", "2026-11-09", { sent: 29 })],
  });

  const workspace = await outbound.insights.anomalies(
    { baseline_days: 7, days: 5, metrics: ["sent"] },
    { now: NOW }
  );

  // 11-09: 101 by email plus 29 on LinkedIn = 130, against a baseline of
  // 100, 102, 98, 100, 104, 96, 100: mean 100, deviation sqrt(40 / 6) = 2.582.
  assert.deepEqual(
    workspace.data.anomalies.map((each) => [
      each.date,
      each.value,
      each.baselineMean,
      each.zScore,
      each.direction,
    ]),
    [
      ["2026-11-12", 0, 100, -39.5285, "below"],
      ["2026-11-09", 130, 100, 11.619, "above"],
    ]
  );

  const campaign = await outbound.insights.anomalies(
    { ...INPUT, campaign: "mailtool:agency:c1", metrics: ["sent"] },
    { now: NOW }
  );

  assert.deepEqual(
    campaign.data.anomalies.map((each) => each.date),
    ["2026-11-12", "2026-11-10"]
  );
});

test("anomalies does not judge a day whose count and baseline are both under min_count", async () => {
  // One LinkedIn reply on 11-10 against one in the 14 days before it: the
  // 0.1-a-day baseline the stress test (OUT-128) saw flagged at z = 3.5.
  const quiet: MemoryData = {
    campaigns: [{ id: "c1" }],
    stats: Array.from({ length: 24 }, (_, index) => {
      const date = new Date(Date.UTC(2026, 9, 21 + index))
        .toISOString()
        .slice(0, 10);

      return row("c1", date, {
        replied: date === "2026-11-01" || date === "2026-11-10" ? 1 : 0,
      });
    }),
  };

  const input = {
    baseline_days: 14,
    campaign: "memory:agency:c1",
    days: 5,
    metrics: ["replied" as const],
  };

  const result = await single(quiet).insights.anomalies(input, { now: NOW });

  assert.deepEqual(result.data.anomalies, []);
  assert.equal(result.data.metrics[0]?.daysTested, 5, "tested, not flagged");

  const strict = await single(quiet).insights.anomalies(
    { ...input, min_count: 0 },
    { now: NOW }
  );

  assert.deepEqual(
    strict.data.anomalies.map((each) => [each.date, each.value, each.judgedBy]),
    [["2026-11-10", 1, "z_score"]],
    "min_count 0 judges every day, as before"
  );
});

test("anomalies infers silent checked days as zero and keeps an outage out of later baselines", async () => {
  const stats = Array.from({ length: 36 }, (_, index) => {
    const date = new Date(Date.UTC(2026, 9, 20 + index))
      .toISOString()
      .slice(0, 10);

    return date < "2026-11-25"
      ? [row("c1", date, { sent: 100 + (index % 3) })]
      : [];
  }).flat();

  const result = await single({
    campaigns: [{ id: "c1" }],
    stats,
  }).insights.anomalies(
    {
      baseline_days: 14,
      campaign: "memory:agency:c1",
      days: 10,
      metrics: ["sent"],
    },
    { now: Date.parse("2026-11-30T12:00:00Z") }
  );

  assert.deepEqual(
    result.data.anomalies.map((anomaly) => [anomaly.date, anomaly.value]),
    [
      ["2026-11-29", 0],
      ["2026-11-28", 0],
      ["2026-11-27", 0],
      ["2026-11-26", 0],
      ["2026-11-25", 0],
    ]
  );
  assert.deepEqual(result.data.metrics[0], {
    daysTested: 10,
    daysWithData: 5,
    metric: "sent",
    reason: null,
    testable: true,
  });
  assert.match(result.meta.notes.join("\n"), /5 checked days/u);

  const nullDay = await single({
    campaigns: [{ id: "c1" }],
    stats: [...stats, row("c1", "2026-11-29", { sent: null })],
  }).insights.anomalies(
    {
      baseline_days: 14,
      campaign: "memory:agency:c1",
      days: 10,
      metrics: ["sent"],
    },
    { now: Date.parse("2026-11-30T12:00:00Z") }
  );

  assert.deepEqual(
    nullDay.data.anomalies.map((anomaly) => anomaly.date),
    ["2026-11-28", "2026-11-27", "2026-11-26", "2026-11-25"],
    "a null count in a returned row stays unknown"
  );
  assert.equal(nullDay.data.metrics[0]?.daysWithData, 5);
  assert.equal(nullDay.data.metrics[0]?.daysTested, 9);
});

test("anomalies does not infer zero without enough baseline points", async () => {
  const result = await single({
    campaigns: [{ id: "c1" }],
    stats: [
      row("c1", "2026-11-23", { sent: 100 }),
      row("c1", "2026-11-24", { sent: 101 }),
    ],
  }).insights.anomalies(
    {
      baseline_days: 5,
      campaign: "memory:agency:c1",
      days: 5,
      metrics: ["sent"],
      min_baseline_points: 3,
    },
    { now: Date.parse("2026-11-30T12:00:00Z") }
  );

  assert.deepEqual(result.data.anomalies, []);
  assert.equal(result.data.metrics[0]?.daysTested, 0);
});
