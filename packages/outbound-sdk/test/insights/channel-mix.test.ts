import assert from "node:assert/strict";
import { test } from "node:test";

import type { MemoryData } from "../../src/memory/index.ts";
import { NOW, single } from "./helpers.ts";
import { pair, row, unsupported } from "./ops-helpers.ts";

const MAIL: MemoryData = {
  campaigns: [
    { id: "m1", name: "Mail one" },
    { id: "m2", name: "Mail two", status: "paused" },
    { id: "m3", name: "Mail draft", status: "draft" },
  ],
  stats: [
    row("m1", "2026-11-03", {
      bounced: 20,
      contacted: 800,
      positive: 10,
      replied: 50,
      sent: 1000,
    }),
    row("m2", "2026-11-04", {
      contacted: 200,
      positive: 2,
      replied: 10,
      sent: 500,
    }),
    row("m2", "2026-09-01", { contacted: 77, replied: 7, sent: 70 }),
    row("m3", "2026-11-04", { contacted: 999, replied: 999, sent: 999 }),
  ],
};

const LINKEDIN: MemoryData = {
  campaigns: [{ channel: "linkedin", id: "k1", name: "Seats" }],
  stats: [
    row("k1", "2026-11-05", {
      connectionsAccepted: 100,
      connectionsSent: 250,
      contacted: 200,
      positive: 9,
      replied: 20,
      sent: 300,
    }),
  ],
};

const NOVEMBER = { from: "2026-11-01", to: "2026-11-30" };

test("channel_mix adds campaigns up per channel and tests the difference in reply rate", async () => {
  const result = await pair(MAIL, LINKEDIN).insights.channelMix(
    { ...NOVEMBER, statuses: ["active", "paused", "completed"] },
    {
      now: NOW,
    }
  );

  assert.equal(result.insight, "channel_mix");
  assert.deepEqual(result.data.period, NOVEMBER);
  assert.deepEqual(result.data.channels, [
    {
      acceptance: null,
      // Only m1 reports bounces; m2's unknown count is not read as zero.
      bounced: 20,
      campaigns: 2,
      channel: "email",
      contacted: 1000,
      positive: 12,
      positiveRate: {
        count: 12,
        high: 0.0139,
        low: 0.0046,
        of: 1500,
        rate: 0.008,
      },
      replied: 60,
      // Over a date range: 60 replies of 1,500 messages sent, not of 1,000
      // leads contacted, since a window's replies also answer earlier leads.
      replyRate: { count: 60, high: 0.0511, low: 0.0312, of: 1500, rate: 0.04 },
      sent: 1500,
    },
    {
      // 100 accepted of 250 requests.
      acceptance: {
        count: 100,
        high: 0.4618,
        low: 0.3412,
        of: 250,
        rate: 0.4,
      },
      bounced: null,
      campaigns: 1,
      channel: "linkedin",
      contacted: 200,
      positive: 9,
      positiveRate: {
        count: 9,
        high: 0.056,
        low: 0.0159,
        of: 300,
        rate: 0.03,
      },
      replied: 20,
      replyRate: {
        count: 20,
        high: 0.1007,
        low: 0.0436,
        of: 300,
        rate: 0.0667,
      },
      sent: 300,
    },
  ]);
  // Pooled 80 of 1,800 = 0.0444; z = (0.04 - 0.0667) / sqrt(0.0444 x 0.9556
  // x (1/1500 + 1/300)) = -2.046; two-sided p = 0.0408.
  assert.deepEqual(result.data.comparison, {
    difference: 0.0267,
    higher: "linkedin",
    test: { pValue: 0.0408, significant: true, z: -2.046 },
  });
  assert.equal(
    result.data.finding,
    "The reply rate is 6.7% on LinkedIn against 4% on email; the difference is more than chance (p = 0.0408)."
  );
  assert.deepEqual(
    result.data.byProvider.map((each) => [
      each.provider,
      each.channel,
      each.campaigns,
      each.sent,
      each.replyRate.rate,
    ]),
    [
      ["lntool", "linkedin", 1, 300, 0.0667],
      ["mailtool", "email", 2, 1500, 0.04],
    ]
  );
  assert.equal(result.meta.complete, true);
  assert.equal(result.meta.provider, "combined");
  assert.ok(
    result.meta.notes.some((note) => note.includes("divide by messages sent")),
    "a date range divides by messages sent, and says so"
  );
});

test("channel_mix divides by messages sent when a campaign contacted no new lead, and says so", async () => {
  const result = await single({
    campaigns: [
      { id: "m1", name: "Fresh" },
      { id: "m2", name: "Follow-ups" },
    ],
    stats: [
      row("m1", "2026-11-03", { contacted: 400, replied: 20, sent: 400 }),
      row("m2", "2026-11-04", { contacted: 0, replied: 6, sent: 300 }),
    ],
  }).insights.channelMix({}, { now: NOW });

  assert.equal(result.data.replyRateBasis, "sent");
  assert.ok(
    result.meta.notes.includes(
      "Reply rates divide by messages sent, not leads contacted, for every campaign: a campaign has replies in the range but contacted no new lead in it."
    )
  );
});

test("channel_mix holds the difference to the alpha it is given, and counts the whole history without a range", async () => {
  const outbound = pair(MAIL, LINKEDIN);

  const strict = await outbound.insights.channelMix({
    statuses: ["active", "paused", "completed"],
    ...NOVEMBER,
    alpha: 0.01,
  });

  assert.equal(strict.data.comparison?.test.significant, false);
  assert.equal(
    strict.data.finding,
    "The reply rate is 6.7% on LinkedIn against 4% on email; the difference could be chance (p = 0.0408)."
  );

  const whole = await outbound.insights.channelMix({
    statuses: ["active", "paused", "completed"],
  });

  const [email] = whole.data.channels;

  // m2's September row adds 70 sends, 77 contacted and 7 replies.
  assert.deepEqual(
    [email?.sent, email?.contacted, email?.replied, email?.replyRate.rate],
    [1570, 1077, 67, 0.0622]
  );

  const drafts = await outbound.insights.channelMix({ statuses: ["draft"] });

  assert.deepEqual(
    drafts.data.channels.map((each) => [each.channel, each.sent]),
    [["email", 999]]
  );
});

test("channel_mix says there is nothing to compare with one channel, with none, or without counts", async () => {
  const one = await single(MAIL).insights.channelMix({
    ...NOVEMBER,
    statuses: ["active", "paused", "completed"],
  });

  assert.deepEqual(
    one.data.channels.map((each) => each.channel),
    ["email"]
  );
  assert.equal(one.data.comparison, null);
  assert.equal(
    one.data.finding,
    "Only email campaigns are active, paused or completed, so there is nothing to compare; pass statuses to include campaigns in other states."
  );

  const none = await single({}).insights.channelMix({
    statuses: ["active", "paused", "completed"],
  });

  assert.deepEqual(none.data.channels, []);
  assert.deepEqual(none.data.byProvider, []);
  assert.equal(
    none.data.finding,
    "No campaigns were found, so there is nothing to compare."
  );

  const dark = await pair(MAIL, {
    campaigns: [{ channel: "linkedin", id: "k9" }],
    stats: [row("k9", "2026-11-05", { contacted: 40, sent: 40 })],
  }).insights.channelMix({
    ...NOVEMBER,
    statuses: ["active", "paused", "completed"],
  });

  const [, linkedin] = dark.data.channels;
  assert.equal(linkedin?.replied, null);
  assert.equal(linkedin?.replyRate.rate, null);
  assert.equal(linkedin?.acceptance?.rate, null);
  assert.equal(dark.data.comparison, null);
  assert.match(dark.data.finding, /cannot be compared/u);

  // LinkedIn ahead of email is reported with email named second, and the reverse.
  const reversed = await pair(MAIL, {
    campaigns: [{ channel: "linkedin", id: "k8" }],
    stats: [row("k8", "2026-11-05", { contacted: 500, replied: 5, sent: 500 })],
  }).insights.channelMix({
    ...NOVEMBER,
    statuses: ["active", "paused", "completed"],
  });

  assert.equal(reversed.data.comparison?.higher, "email");
  assert.equal(reversed.data.comparison?.difference, 0.03);
  assert.match(
    reversed.data.finding,
    /^The reply rate is 4% on email against 1% on LinkedIn/u
  );
});

test("channel_mix says when the cap cut the list, and needs campaign stats", async () => {
  const capped = await pair(MAIL, LINKEDIN).insights.channelMix({
    statuses: ["active", "paused", "completed"],
    ...NOVEMBER,
    max_campaigns: 1,
  });

  assert.equal(capped.data.channels.length, 1);
  assert.equal(capped.meta.complete, false);

  await assert.rejects(
    async () =>
      await single(MAIL, { "stats.campaign": false }).insights.channelMix({
        statuses: ["active", "paused", "completed"],
      }),
    unsupported("stats.campaign")
  );
});

test("channel_mix divides replies only by the leads of the campaigns that report replies, and says so", async () => {
  const result = await pair(
    {
      campaigns: [
        { id: "m1", name: "Reports replies" },
        { id: "m2", name: "Sends only" },
      ],
      stats: [
        row("m1", "2026-11-03", {
          contacted: 500,
          positive: 5,
          replied: 50,
          sent: 500,
        }),
        row("m2", "2026-11-04", { contacted: 1500, sent: 1500 }),
      ],
    },
    {
      campaigns: [
        { channel: "linkedin", id: "k1" },
        { channel: "linkedin", id: "k2" },
      ],
      stats: [
        row("k1", "2026-11-05", {
          connectionsAccepted: 40,
          connectionsSent: 100,
          contacted: 100,
          replied: 20,
          sent: 100,
        }),
        // Connection requests are not reported for this one.
        row("k2", "2026-11-05", { contacted: 100, replied: 20, sent: 100 }),
      ],
    }
  ).insights.channelMix(
    { statuses: ["active", "paused", "completed"] },
    { now: NOW }
  );

  const [email, linkedin] = result.data.channels;

  // 50 replies of the 500 leads of the campaign that reports replies: 10%,
  // not 50 of 2,000 (2.5%). The counts beside it are still both campaigns'.
  assert.deepEqual(
    [
      email?.contacted,
      email?.replied,
      email?.replyRate.of,
      email?.replyRate.rate,
    ],
    [2000, 50, 500, 0.1]
  );
  assert.deepEqual(
    [
      email?.positiveRate.count,
      email?.positiveRate.of,
      email?.positiveRate.rate,
    ],
    [5, 500, 0.01]
  );
  // 40 accepted of the 100 requests that campaign sent.
  assert.deepEqual(
    [
      linkedin?.acceptance?.count,
      linkedin?.acceptance?.of,
      linkedin?.replyRate.rate,
    ],
    [40, 100, 0.2]
  );
  // 10% against 20%: the comparison uses the same rates.
  assert.equal(result.data.comparison?.higher, "linkedin");
  assert.equal(result.data.comparison?.difference, 0.1);
  assert.deepEqual(result.meta.notes, [
    "Channel email: reply rate (1 of 2), positive reply rate (1 of 2) count only the campaigns that report both the count and what it is divided by. The others are left out of the rate, not counted as 0.",
    "mailtool email: reply rate (1 of 2), positive reply rate (1 of 2) count only the campaigns that report both the count and what it is divided by. The others are left out of the rate, not counted as 0.",
  ]);
});

test("a finding prints a p-value too small to round as p < 0.0001, never as p = 0", async () => {
  const result = await pair(
    {
      campaigns: [{ id: "m1" }],
      stats: [
        row("m1", "2026-11-03", { contacted: 5000, replied: 50, sent: 5000 }),
      ],
    },
    {
      campaigns: [{ channel: "linkedin", id: "k1" }],
      stats: [
        row("k1", "2026-11-05", { contacted: 5000, replied: 1000, sent: 5000 }),
      ],
    }
  ).insights.channelMix(
    { ...NOVEMBER, statuses: ["active", "paused", "completed"] },
    { now: NOW }
  );

  assert.equal(result.data.comparison?.test.pValue, 0);
  assert.equal(
    result.data.finding,
    "The reply rate is 20% on LinkedIn against 1% on email; the difference is more than chance (p < 0.0001)."
  );

  const periods = await single({
    campaigns: [{ id: "c1" }],
    stats: [
      row("c1", "2026-11-03", { contacted: 5000, replied: 50, sent: 5000 }),
      row("c1", "2026-11-10", { contacted: 5000, replied: 1000, sent: 5000 }),
    ],
  }).insights.periodComparison(
    { statuses: ["active", "paused", "completed"] },
    { now: NOW }
  );

  assert.equal(
    periods.data.total.finding,
    "Replies per message sent went from 1% to 20%; more than chance (p < 0.0001)."
  );
});
