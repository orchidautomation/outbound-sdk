// The offline workspace's day rows: dense over the requested window, and one
// workspace whichever way they are cut.

import assert from "node:assert/strict";
import { test } from "node:test";

import type { RecordedRequest } from "../../packages/outbound-sdk/test/helpers/http.ts";
import { daysBetween, workspaceHandler } from "../workspace.ts";

const none = workspaceHandler(() => new Response("inner", { status: 599 }));

const request = (
  method: string,
  url: string,
  body?: unknown
): RecordedRequest => ({
  body: body === undefined ? undefined : JSON.stringify(body),
  headers: {},
  method,
  signal: undefined,
  url,
});

type Row = Record<string, number | string>;

interface Overall {
  byDayStats: Record<string, Row>;
}

interface ByCampaign {
  byDayStats: Record<string, Row[]>;
}

const reply = async (given: RecordedRequest): Promise<Response> => {
  const answered = await none(given, 0);

  assert.ok(answered instanceof Response);

  return answered;
};

const answer = async <Body>(given: RecordedRequest): Promise<Body> =>
  (await (await reply(given)).json()) as Body;

const INSTANTLY = "https://api.instantly.ai/api/v2";
const HEYREACH = "https://api.heyreach.io/api/public/stats";

test("daysBetween counts both ends, and one day is one row", () => {
  assert.deepEqual(daysBetween("2026-11-01", "2026-11-03"), [
    "2026-11-01",
    "2026-11-02",
    "2026-11-03",
  ]);
  assert.deepEqual(daysBetween("2026-11-05", "2026-11-05"), ["2026-11-05"]);
  assert.deepEqual(daysBetween("2026-11-06", "2026-11-05"), []);
});

test("Instantly's campaign days cover every day asked for and add up to the workspace's", async () => {
  const window = "start_date=2026-11-01&end_date=2026-11-14";

  const workspace = await answer<Row[]>(
    request("GET", `${INSTANTLY}/campaigns/analytics/daily?${window}`)
  );

  assert.equal(workspace.length, 14);
  assert.deepEqual(
    workspace.map((day) => day.date),
    daysBetween("2026-11-01", "2026-11-14")
  );

  const ids = [
    "01a1d77f-5e23-7a9a-9112-a6f7089f329f",
    "01a1d77f-5e23-7a9a-9112-a6f7089f3290",
    "01a1d77f-5e23-7a9a-9112-a6f7089f3291",
  ];

  const parts = await Promise.all(
    ids.map(
      async (id) =>
        await answer<Row[]>(
          request(
            "GET",
            `${INSTANTLY}/campaigns/analytics/daily?${window}&campaign_id=${id}`
          )
        )
    )
  );

  for (const [index, day] of workspace.entries()) {
    assert.ok(Number(day.unique_clicks) <= Number(day.clicks));

    for (const metric of ["sent", "replies", "unique_opened"]) {
      assert.equal(
        parts.reduce((total, rows) => total + Number(rows[index]?.[metric]), 0),
        day[metric]
      );
    }
  }
});

test("Instantly's mailbox days split the workspace exactly, every day for every mailbox", async () => {
  const window = "start_date=2026-11-01&end_date=2026-11-07";

  const workspace = await answer<Row[]>(
    request("GET", `${INSTANTLY}/campaigns/analytics/daily?${window}`)
  );

  const mailboxes = await answer<Row[]>(
    request("GET", `${INSTANTLY}/accounts/analytics/daily?${window}`)
  );

  assert.equal(mailboxes.length, 7 * 3);

  for (const day of workspace) {
    const same = mailboxes.filter((row) => row.date === day.date);

    assert.equal(same.length, 3);
    assert.equal(
      same.reduce((total, row) => total + Number(row.sent), 0),
      day.sent
    );
  }

  const unknown = await answer<Row[]>(
    request(
      "GET",
      `${INSTANTLY}/accounts/analytics/daily?${window}&emails=nobody@example.com`
    )
  );

  assert.deepEqual(unknown, []);
});

test("HeyReach's workspace, campaign and by-campaign days agree, and a one-day window is one row", async () => {
  const range = {
    endDate: "2026-11-14T23:59:59.999Z",
    startDate: "2026-11-01T00:00:00.000Z",
  };

  const workspace = await answer<Overall>(
    request("POST", `${HEYREACH}/GetOverallStats`, {
      ...range,
      accountIds: [],
      campaignIds: [],
    })
  );

  const byCampaign = await answer<ByCampaign>(
    request("POST", `${HEYREACH}/GetOverallStatsByCampaign`, {
      ...range,
      accountIds: [],
      campaignIds: [],
    })
  );

  const days = Object.keys(workspace.byDayStats);

  assert.equal(days.length, 14);
  assert.deepEqual(Object.keys(byCampaign.byDayStats), days);

  for (const day of days) {
    const rows = byCampaign.byDayStats[day] ?? [];

    assert.equal(rows.length, 3);

    for (const row of rows) {
      assert.ok(Number.isInteger(row.totalMessageReplies));
    }

    for (const metric of ["messagesSent", "totalMessageReplies"]) {
      assert.equal(
        rows.reduce((total, row) => total + Number(row[metric]), 0),
        workspace.byDayStats[day]?.[metric]
      );
    }
  }

  const one = await answer<Overall>(
    request("POST", `${HEYREACH}/GetOverallStats`, {
      accountIds: [],
      campaignIds: [274_079],
      endDate: "2026-11-05T23:59:59.999Z",
      startDate: "2026-11-05T00:00:00.000Z",
    })
  );

  assert.deepEqual(Object.keys(one.byDayStats), ["2026-11-05T00:00:00Z"]);
  assert.equal(
    one.byDayStats["2026-11-05T00:00:00Z"]?.messagesSent,
    byCampaign.byDayStats["2026-11-05T00:00:00Z"]?.find(
      (row) => row.campaignId === 274_079
    )?.messagesSent
  );
});

test("any other request goes to the fixtures", async () => {
  const answered = await reply(
    request("GET", `${INSTANTLY}/campaigns/analytics/overview`)
  );

  assert.equal(answered.status, 599);
});
