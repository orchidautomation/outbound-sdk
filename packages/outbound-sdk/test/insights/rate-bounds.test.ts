// OUT-238: a rate is never over 100%, a test never reports an impossible
// p-value, and campaign_ranking ranks every campaign on one basis.

import assert from "node:assert/strict";
import { test } from "node:test";

import { compareRates } from "../../src/insights/index.ts";
import type { MemoryData } from "../../src/memory/index.ts";
import { must, ref, withRows } from "./copy-helpers.ts";
import { single } from "./helpers.ts";
import { row } from "./ops-helpers.ts";

const WEEK = { now: Date.parse("2026-11-15T12:00:00Z") };
const WINDOW = { from: "2026-11-09", to: "2026-11-11" };

const THREE: MemoryData = {
  campaigns: [
    { channel: "email", id: "e", name: "E", status: "active", tags: ["t"] },
    { channel: "email", id: "e2", name: "E2", status: "active", tags: ["t"] },
    { channel: "linkedin", id: "l", name: "L", status: "active", tags: ["t"] },
  ],
  stats: [
    row("e", "2026-11-10", { contacted: 5, replied: 8, sent: 300 }),
    row("e2", "2026-11-10", { contacted: 5, replied: 9, sent: 300 }),
    row("l", "2026-11-10", { contacted: 5, replied: 7, sent: 300 }),
  ],
};

const EDGE: readonly (number | null)[] = [
  null,
  -1,
  0,
  1,
  2,
  5,
  10,
  100,
  1000,
  Number.NaN,
  Number.POSITIVE_INFINITY,
];

test("compareRates is null, never NaN or p = 0, when a sample has more successes than trials", () => {
  assert.equal(
    compareRates({ successes: 30, trials: 10 }, { successes: 25, trials: 10 }),
    null
  );
  assert.equal(
    compareRates({ successes: 3, trials: 10 }, { successes: 25, trials: 10 }),
    null
  );
});

test("compareRates holds its invariants over edge inputs", () => {
  for (const a of EDGE) {
    for (const b of EDGE) {
      for (const c of EDGE) {
        for (const d of EDGE) {
          const result = compareRates(
            { successes: a, trials: b },
            { successes: c, trials: d }
          );

          if (result === null) {
            continue;
          }

          const where = JSON.stringify([a, b, c, d]);

          assert.ok(Number.isFinite(result.z), `z finite for ${where}`);

          assert.ok(
            Number.isFinite(result.pValue) &&
              result.pValue >= 0 &&
              result.pValue <= 1,
            `p in [0,1] for ${where}`
          );

          // A test is only ever made on counts that are possible.
          assert.ok(
            a !== null && b !== null && c !== null && d !== null,
            where
          );
          assert.ok(a >= 0 && c >= 0 && a <= b && c <= d, where);
        }
      }
    }
  }
});

test("compareRates still tests equal and zero rates", () => {
  const equal = compareRates(
    { successes: 5, trials: 100 },
    { successes: 5, trials: 100 }
  );

  assert.equal(equal?.pValue, 1);
  assert.equal(equal?.significant, false);
  assert.equal(
    compareRates({ successes: 0, trials: 100 }, { successes: 0, trials: 100 }),
    null
  );
});

test("period_comparison says a rate over 100% blocks the test, not p < 0.0001", async () => {
  const result = await single({
    campaigns: [{ id: "c1", name: "C", status: "active" }],
    stats: [
      row("c1", "2026-11-10", { contacted: 10, replied: 30 }),
      row("c1", "2026-11-03", { contacted: 10, replied: 25 }),
    ],
  }).insights.periodComparison({ min_sent: 0 }, WEEK);

  const { total } = result.data;

  assert.equal(total.replyRateTest, null);
  assert.equal(total.verdict, "unknown");
  assert.match(total.finding, /over 100%/u);
  assert.doesNotMatch(total.finding, /p </u);
});

test("channel_mix divides a window by messages sent and tests a possible rate", async () => {
  const result = await single(THREE).insights.channelMix(WINDOW);

  assert.equal(result.data.replyRateBasis, "sent");

  for (const channel of result.data.channels) {
    assert.ok((channel.replyRate.rate ?? 2) <= 1);
    assert.ok(
      (channel.replyRate.low ?? 0) <= (channel.replyRate.rate ?? 0) &&
        (channel.replyRate.rate ?? 0) <= (channel.replyRate.high ?? 1)
    );
  }

  // 17 of 600 email against 7 of 300 LinkedIn: a possible test, with a real p.
  const { comparison } = result.data;

  assert.ok(comparison !== null);
  assert.ok(comparison.test.pValue > 0 && comparison.test.pValue <= 1);
  assert.ok(result.meta.notes.some((note) => /messages sent/u.test(note)));
});

test("channel_mix on a window of more replies than leads is null, not p = 0", async () => {
  const result = await single({
    campaigns: THREE.campaigns ?? [],
    stats: [
      row("e", "2026-11-10", { contacted: 5, replied: 8 }),
      row("l", "2026-11-10", { contacted: 5, replied: 7 }),
    ],
  }).insights.channelMix(WINDOW);

  assert.equal(result.data.comparison, null);
  assert.match(result.data.finding, /over 100%/u);
});

test("campaign_ranking and tag_rollup divide a window by messages sent, with intervals around the rate", async () => {
  const outbound = single(THREE);
  const ranking = await outbound.insights.campaignRanking(WINDOW);

  assert.equal(ranking.data.replyRateBasis, "sent");
  assert.ok(ranking.meta.notes.some((note) => /messages sent/u.test(note)));

  for (const campaign of ranking.data.ranked) {
    assert.equal(campaign.basis, "sent");
    assert.equal(campaign.of, 300);
    assert.ok((campaign.rate ?? 2) <= 1);
    assert.ok(must(campaign.low) <= must(campaign.rate));
    assert.ok(must(campaign.rate) <= must(campaign.high));
  }

  // Different replies now give different lows, so the interval decides the order.
  assert.deepEqual(
    ranking.data.ranked.map((entry) => entry.campaignName),
    ["E2", "E", "L"]
  );
  assert.equal(new Set(ranking.data.ranked.map((entry) => entry.low)).size, 3);

  const rollup = await outbound.insights.tagRollup(WINDOW);

  assert.equal(rollup.data.replyRateBasis, "sent");
  assert.equal(rollup.data.tags[0]?.replyRate.of, 900);
  assert.ok(must(rollup.data.tags[0]?.replyRate.rate) <= 1);
});

test("campaign_ranking ranks every campaign on one basis", async () => {
  const result = await single({
    campaigns: [
      { id: "a", name: "A", status: "active" },
      { id: "b", name: "B", status: "active" },
    ],
    stats: [
      row("a", "2026-11-10", { contacted: 100, replied: 10, sent: 300 }),
      row("b", "2026-11-10", { contacted: 0, replied: 20, sent: 300 }),
    ],
  }).insights.campaignRanking({});

  assert.equal(result.data.replyRateBasis, "sent");
  assert.deepEqual(
    result.data.ranked.map((entry) => [entry.campaignName, entry.basis]),
    [
      ["B", "sent"],
      ["A", "sent"],
    ]
  );
  assert.ok(result.meta.notes.some((note) => /messages sent/u.test(note)));
});

const step = (variantKey: string, replied: number) => ({
  campaignId: "c1",
  counts: { contacted: 100, replied, sent: 100 },
  step: 0,
  variant: variantKey,
});

test("variant_test does not call variants with more replies than leads a tie", async () => {
  const result = await withRows({ campaigns: [{ id: "c1" }] }, [
    step("A", 400),
    step("B", 300),
  ]).insights.variantTest({ campaign: ref("c1") }, WEEK);

  const first = must(result.data.steps[0]);

  assert.equal(first.verdict, "too_little_data");
  assert.equal(first.pValue, null);
  assert.match(first.reason, /over 100%/u);
  assert.ok(first.variants.every((variant) => variant.pValueVsLeader === null));
});
