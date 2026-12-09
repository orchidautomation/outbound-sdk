// notStarted: campaign_lead_stats.notStarted of a campaign's lifetime total.
// A count of now, so no dated, daily or every-campaign row carries it.

import assert from "node:assert/strict";
import { test } from "node:test";

import { harness } from "../helpers/adapter-suite.ts";
import { CAMPAIGN, suite } from "./suite.ts";

const analytics = (leadStats: unknown) => () =>
  Response.json({
    campaign_lead_stats: leadStats,
    id: 372,
    sent_count: "14",
  });

test("smartlead: a campaign's lifetime total carries notStarted, at no request beyond the ones it already made", async () => {
  const given = harness(
    suite,
    analytics({ completed: 100, notStarted: 200, total: 500 })
  );

  const without = harness(suite, analytics({ completed: 100, total: 500 }));

  const stats = await given.settle(given.outbound.campaign(CAMPAIGN).stats());

  const baseline = await without.settle(
    without.outbound.campaign(CAMPAIGN).stats()
  );

  assert.equal(stats.rows[0]?.notStarted, 200);
  assert.equal(baseline.rows[0]?.notStarted, null);
  assert.equal(stats.meta.requests, baseline.meta.requests);
});

test("smartlead: notStarted is a string count read as a number, and 0 is a real 0", async () => {
  const text = harness(suite, analytics({ notStarted: "42" }));
  const zero = harness(suite, analytics({ notStarted: 0 }));

  assert.equal(
    (await text.settle(text.outbound.campaign(CAMPAIGN).stats())).rows[0]
      ?.notStarted,
    42
  );
  assert.equal(
    (await zero.settle(zero.outbound.campaign(CAMPAIGN).stats())).rows[0]
      ?.notStarted,
    0
  );
});

test("smartlead: notStarted is null, never 0, when the response does not give a count", async () => {
  for (const leadStats of [undefined, {}, { notStarted: "" }]) {
    const { outbound, settle } = harness(suite, analytics(leadStats));

    const stats = await settle(outbound.campaign(CAMPAIGN).stats());

    assert.equal(stats.rows[0]?.notStarted, null);
    assert.equal(stats.rows[0]?.sent, 14);
  }
});

test("smartlead: a dated total and daily rows have no notStarted", async () => {
  const { outbound, settle } = harness(suite, () =>
    Response.json({
      campaign_lead_stats: { notStarted: 200 },
      data: [],
      sent_count: "14",
    })
  );

  const dated = await settle(
    outbound.campaign(CAMPAIGN).stats({ from: "2024-12-01", to: "2024-12-07" })
  );

  assert.equal(dated.rows[0]?.notStarted, null);

  const daily = await settle(outbound.campaign(CAMPAIGN).stats({ by: "day" }));

  assert.ok(daily.rows.every((row) => row.notStarted === null));
});
