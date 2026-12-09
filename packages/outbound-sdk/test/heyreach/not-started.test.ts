// A campaign total's notStarted comes from the campaign record's
// progressStats.totalUsersPending, since neither stats endpoint carries it.
// Only a campaign's total row has it; every other row is null.

import assert from "node:assert/strict";
import { test } from "node:test";

import { harness } from "../helpers/adapter-suite.ts";
import { json } from "../helpers/http.ts";
import type { RecordedRequest } from "../helpers/http.ts";
import { CAMPAIGN, suite } from "./suite.ts";

const pathOf = (request: RecordedRequest): string =>
  new URL(request.url).pathname;

const GET_BY_ID = "/api/public/campaign/GetById";
const GET_ALL = "/api/public/campaign/GetAll";

const pending = (value: unknown) => ({
  id: Number(CAMPAIGN),
  progressStats: { totalUsersPending: value },
});

const answering =
  (path: string, reply: () => Response) =>
  (request: RecordedRequest): Response | undefined =>
    pathOf(request) === path ? reply() : undefined;

test("heyreach: one campaign's total carries notStarted from its campaign record, at one more request", async () => {
  const { outbound, requests, settle } = harness(
    suite,
    answering(GET_BY_ID, () => json(pending(17)))
  );

  const stats = await settle(outbound.campaign(CAMPAIGN).stats());

  assert.equal(stats.rows[0]?.notStarted, 17);
  assert.equal(stats.rows[0]?.sent, 2601);
  assert.equal(stats.meta.requests, 2);
  assert.deepEqual(requests.map(pathOf), [
    "/api/public/stats/GetOverallStats",
    GET_BY_ID,
  ]);
});

test("heyreach: every campaign's totals take notStarted from the campaign list, a string count read as a number", async () => {
  const { outbound, requests, settle } = harness(
    suite,
    answering(GET_ALL, () => json({ items: [pending("5")], totalCount: 1 }))
  );

  const stats = await settle(outbound.stats({ scope: "campaign" }));

  assert.deepEqual(
    stats.rows.map((row) => [row.scopeRef, row.notStarted]),
    [
      ["heyreach:client-a:274079", 5],
      // Not in the list the vendor answered: unknown, not 0.
      ["heyreach:client-a:274080", null],
    ]
  );
  assert.equal(requests.length, 2);
});

test("heyreach: a failed campaign read leaves the counts, a null notStarted and a note", async () => {
  const { outbound, settle } = harness(
    suite,
    answering(GET_BY_ID, () => json({ message: "boom" }, 500))
  );

  const stats = await settle(outbound.campaign(CAMPAIGN).stats());

  assert.equal(stats.rows[0]?.sent, 2601);
  assert.equal(stats.rows[0]?.notStarted, null);
  assert.ok(stats.meta.notes.some((note) => /notStarted is null/u.test(note)));
});

test("heyreach: daily rows, sender rows and the workspace total have no notStarted and cost no extra request", async () => {
  const { outbound, requests, settle } = harness(
    suite,
    answering(GET_BY_ID, () => json(pending(17)))
  );

  const daily = await settle(
    outbound.campaign(CAMPAIGN).stats({
      by: "day",
      from: "2024-12-17",
      to: "2024-12-18",
    })
  );

  assert.ok(daily.rows.length > 0);
  assert.ok(daily.rows.every((row) => row.notStarted === null));

  const workspace = await settle(outbound.stats());

  assert.equal(workspace.rows[0]?.notStarted, null);
  assert.equal(
    requests.filter((request) => [GET_BY_ID, GET_ALL].includes(pathOf(request)))
      .length,
    0
  );
});
