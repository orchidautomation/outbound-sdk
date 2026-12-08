// OUT-271: Instantly refuses a sender's daily analytics over 31 days (GitHub
// #210). A longer range is read in windows and merged.

import assert from "node:assert/strict";
import { test } from "node:test";

import { createOutbound, MemoryRateLimitStore } from "../../src/index.ts";
import type { Outbound } from "../../src/index.ts";
import { instantly } from "../../src/instantly/index.ts";
import { harness } from "../helpers/adapter-suite.ts";
import { createClock } from "../helpers/clock.ts";
import { createFetch, json } from "../helpers/http.ts";
import type { RecordedRequest } from "../helpers/http.ts";
import { suite } from "./suite.ts";

const DAY = 86_400_000;
const SENDER = "person1@example.com";
const DAILY = "/api/v2/accounts/analytics/daily";

const daysOf = (start: string, end: string): string[] => {
  const dates: string[] = [];

  for (
    let at = Date.parse(`${start}T00:00:00Z`);
    at <= Date.parse(`${end}T00:00:00Z`);
    at += DAY
  ) {
    dates.push(new Date(at).toISOString().slice(0, 10));
  }

  return dates;
};

/**
 * Answers like Instantly: a 400 over 31 days, both ends counted, otherwise a
 * row for each date and each mailbox named, `sent` the day of the month.
 */
const route =
  (sent: (date: string) => number = (date) => Number(date.slice(8))) =>
  (request: RecordedRequest): Response | undefined => {
    const url = new URL(request.url);

    if (url.pathname === "/api/v2/campaigns/analytics") {
      return json([]);
    }

    if (url.pathname === "/api/v2/campaigns") {
      return json({ items: [] });
    }

    if (url.pathname !== DAILY) {
      return undefined;
    }

    const start = url.searchParams.get("start_date") ?? "";
    const end = url.searchParams.get("end_date") ?? "";
    const dates = daysOf(start, end);

    if (dates.length > 31) {
      return json(
        { message: "Analytics date range cannot exceed 31 days" },
        400
      );
    }

    return json(
      url.searchParams.getAll("emails").flatMap((email) =>
        dates.map((date) => ({
          date,
          email_account: email,
          sent: sent(date),
        }))
      )
    );
  };

const dailyReads = (requests: readonly RecordedRequest[]) =>
  requests.flatMap((request) => {
    const url = new URL(request.url);

    return url.pathname === DAILY ? [url] : [];
  });

const trackingReads = (requests: readonly RecordedRequest[]) =>
  requests.filter(
    (request) => new URL(request.url).pathname === "/api/v2/campaigns/analytics"
  );

// The calendar: 365 days of 2025, and 152 up to June 1 2026.
const REPORTED = { from: "2025-01-01", to: "2026-06-01" } as const;

test("instantly: one sender over 2025-01-01..2026-06-01 reads in 17 windows with no 400 and every date once", async () => {
  const { outbound, requests, settle, unrouted } = harness(suite, route());

  const result = await settle(
    outbound.stats({ ...REPORTED, by: "day", scope: "sender", scopeId: SENDER })
  );

  assert.deepEqual(unrouted, []);
  assert.equal(dailyReads(requests).length, 17);
  assert.deepEqual(
    result.rows.map((row) => row.date),
    daysOf(REPORTED.from, REPORTED.to),
    "every calendar date, once, oldest first"
  );
  assert.equal(result.rows.length, 365 + 152);
  assert.ok(
    result.meta.notes.some((note) => /in 17 windows and merged/u.test(note)),
    result.meta.notes.join("\n")
  );
  assert.equal(
    trackingReads(requests).length,
    1,
    "the workspace's tracking is read once for the whole range"
  );
});

test("instantly: a total equals the sum of the day rows over the same range", async () => {
  const { outbound, settle } = harness(suite, route());
  const options = { ...REPORTED, scope: "sender", scopeId: SENDER } as const;

  const total = await settle(outbound.stats({ ...options, by: "total" }));
  const days = await settle(outbound.stats({ ...options, by: "day" }));

  const fromDays = days.rows.reduce((sum, row) => sum + (row.sent ?? 0), 0);

  const fromCalendar = daysOf(REPORTED.from, REPORTED.to).reduce(
    (sum, date) => sum + Number(date.slice(8)),
    0
  );

  assert.equal(total.rows.length, 1);
  assert.equal(total.rows[0]?.sent, fromDays);
  assert.equal(total.rows[0]?.sent, fromCalendar);
  assert.equal(total.rows[0]?.evidence, "derived");
  assert.ok(total.meta.notes.some((note) => /17 windows/u.test(note)));
});

test("instantly: each window boundary day is counted once", async () => {
  const { outbound, requests, settle } = harness(
    suite,
    route(() => 1)
  );

  const result = await settle(
    outbound.stats({
      by: "total",
      from: "2026-01-01",
      scope: "sender",
      scopeId: SENDER,
      to: "2026-03-03",
    })
  );

  assert.deepEqual(
    dailyReads(requests).map((url) => [
      url.searchParams.get("start_date"),
      url.searchParams.get("end_date"),
    ]),
    [
      ["2026-01-01", "2026-01-31"],
      ["2026-02-01", "2026-03-03"],
    ]
  );
  assert.equal(result.rows[0]?.sent, 62, "31 + 31 days, each once");
});

test("instantly: a count one window leaves out is null; a window with no days does not null the rest", async () => {
  const gap = harness(suite, (request) => {
    const url = new URL(request.url);

    if (url.pathname !== DAILY) {
      return route()(request);
    }

    // `bounced` only in the first window.
    const first = url.searchParams.get("start_date") === "2026-01-01";

    return json(
      daysOf(
        url.searchParams.get("start_date") ?? "",
        url.searchParams.get("end_date") ?? ""
      ).map((date) => ({
        date,
        email_account: SENDER,
        sent: 1,
        // Absent from the second window's days, not zero.
        bounced: first ? 1 : undefined,
      }))
    );
  });

  const options = {
    by: "total",
    from: "2026-01-01",
    scope: "sender",
    scopeId: SENDER,
    to: "2026-02-20",
  } as const;

  const nulled = await gap.settle(gap.outbound.stats(options));
  assert.equal(nulled.rows[0]?.sent, 51);
  assert.equal(nulled.rows[0]?.bounced, null);

  const quiet = harness(suite, (request) => {
    const url = new URL(request.url);

    if (url.pathname !== DAILY) {
      return route()(request);
    }

    return json(
      url.searchParams.get("start_date") === "2026-01-01"
        ? [{ bounced: 2, date: "2026-01-05", email_account: SENDER, sent: 4 }]
        : []
    );
  });

  const kept = await quiet.settle(quiet.outbound.stats(options));
  assert.equal(kept.rows[0]?.sent, 4);
  assert.equal(kept.rows[0]?.bounced, 2);
});

test("instantly: a 31-day range makes one daily read with the caller's days and no split note", async () => {
  const { outbound, requests, settle } = harness(suite, route());

  const result = await settle(
    outbound.stats({
      by: "day",
      from: "2026-01-01",
      scope: "sender",
      scopeId: SENDER,
      to: "2026-01-31",
    })
  );

  const reads = dailyReads(requests);
  assert.equal(reads.length, 1);
  assert.equal(reads[0]?.searchParams.get("start_date"), "2026-01-01");
  assert.equal(reads[0]?.searchParams.get("end_date"), "2026-01-31");
  assert.equal(result.rows.length, 31);
  assert.ok(result.meta.notes.every((note) => !/windows/u.test(note)));
});

test("instantly: 250 senders over two windows read as [200, 50, 200, 50] with tracking once", async () => {
  const { outbound, requests, settle } = harness(suite, route());

  const senders = Array.from(
    { length: 250 },
    (_, i) => `p${i}@d${i}.example.com`
  );

  const result = await settle(
    outbound.stats({
      by: "total",
      from: "2026-01-01",
      scope: "sender",
      scopeIds: senders,
      to: "2026-02-09",
    })
  );

  assert.deepEqual(
    dailyReads(requests).map((url) => url.searchParams.getAll("emails").length),
    [200, 50, 200, 50]
  );
  assert.equal(trackingReads(requests).length, 1);
  assert.equal(result.rows.length, 250);
  // 40 days: January 1..31 and February 1..9.
  assert.equal(
    result.rows[0]?.sent,
    daysOf("2026-01-01", "2026-02-09").reduce(
      (sum, date) => sum + Number(date.slice(8)),
      0
    )
  );
});

test("instantly: a start with no end reads up to today, in UTC", async () => {
  const { outbound, requests, settle } = harness(suite, route());

  // The harness clock starts at 2026-01-01 UTC.
  await settle(
    outbound.stats({
      by: "day",
      from: "2025-11-03",
      scope: "sender",
      scopeId: SENDER,
    })
  );

  const reads = dailyReads(requests);
  assert.equal(reads.length, 2);
  assert.equal(reads[0]?.searchParams.get("start_date"), "2025-11-03");
  assert.equal(reads.at(-1)?.searchParams.get("end_date"), "2026-01-01");
});

const capped = (maxRequestsPerCall: number) => {
  const clock = createClock();
  const http = createFetch((request) => route()(request) ?? json({}, 404));

  const outbound: Outbound = createOutbound({
    adapter: instantly({ apiKey: "inst_key_for_client_a_0001" }),
    fetch: http.fetch,
    maxRequestsPerCall,
    rateLimitStore: new MemoryRateLimitStore(),
    runtime: clock.runtime,
    share: 1,
  });

  return { clock, http, outbound };
};

test("instantly: a cap the windows can't fit refuses before the first request", async () => {
  const one = capped(5);

  await assert.rejects(
    one.clock.settle(
      one.outbound.stats({
        ...REPORTED,
        by: "day",
        scope: "sender",
        scopeId: SENDER,
      })
    ),
    (error: Error & { code?: string; limit?: string }) =>
      error.code === "RateLimited" &&
      error.limit === "call" &&
      /at least 17 requests/u.test(error.message) &&
      /Raise maxRequestsPerCall/u.test(error.message)
  );
  assert.equal(one.http.requests.length, 0);

  // Every sender: 17 windows and the listing take 18.
  const every = capped(17);

  await assert.rejects(
    every.clock.settle(
      every.outbound.stats({ ...REPORTED, by: "day", scope: "sender" })
    ),
    (error: Error & { code?: string }) => error.code === "RateLimited"
  );
  assert.equal(every.http.requests.length, 0);
});
