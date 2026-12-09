import assert from "node:assert/strict";
import { test } from "node:test";

import { createOutbound, OutboundError } from "../../src/index.ts";
import { insights } from "../../src/insights/index.ts";
import { memory } from "../../src/memory/index.ts";
import type { MemoryData, MemoryLead } from "../../src/memory/index.ts";
import { redact } from "../../src/redact/index.ts";
import { NOW, single } from "./helpers.ts";

const CAMPAIGN = "memory:agency:c1";
const SENT = "2026-11-01T09:00:00.000Z";

// Ten leads in one campaign. Industry is on 8 (SaaS x5, one spelled saas;
// Retail x3), seat_count on 2 (20%), personalization is unique on all ten.
// L1 holds l1-l6 at a.example, L2 holds l7-l10 at b.example.
const lead = (
  n: number,
  extra: Omit<MemoryLead, "campaignId" | "id">
): MemoryLead => ({
  campaignId: "c1",
  email: `person${n}@example.com`,
  id: `l${n}`,
  listIds: [n <= 6 ? "L1" : "L2"],
  website: n <= 6 ? "https://www.a.example/about" : "B.example",
  ...extra,
  custom: { personalization: `line ${n}`, ...extra.custom },
  engagement: { lastContactedAt: SENT, ...extra.engagement },
});

const LEADS: MemoryLead[] = [
  // Interested.
  lead(1, {
    custom: { industry: "SaaS", seat_count: "10" },
    engagement: { replies: 1 },
    interest: "Interested",
  }),
  // Wrong Person.
  lead(2, {
    custom: { industry: "SaaS", seat_count: "40" },
    engagement: { replies: 1 },
    interest: "Wrong Person",
  }),
  lead(3, { custom: { industry: "SaaS" } }),
  // The vendor counts one reply, and it is an out-of-office.
  lead(4, {
    custom: { industry: "SaaS" },
    engagement: { replies: 1 },
    interest: "Out of Office",
  }),
  lead(5, { custom: { industry: "saas" } }),
  lead(6, { custom: { industry: "Retail" } }),
  // Replied, and the reply says they left the company.
  lead(7, { custom: { industry: "Retail" }, engagement: { replies: 1 } }),
  lead(8, { custom: { industry: "Retail" } }),
  lead(9, {}),
  lead(10, {}),
];

const DATA: MemoryData = {
  campaigns: [{ id: "c1", name: "Founders Q4", status: "active" }],
  leads: LEADS,
  lists: [
    { id: "L1", name: "Founders" },
    { id: "L2", name: "Agencies" },
  ],
  messages: [
    {
      campaignId: "c1",
      direction: "in",
      id: "r4",
      isAuto: true,
      leadId: "l4",
      sentAt: "2026-11-05T10:00:00.000Z",
    },
    {
      campaignId: "c1",
      direction: "in",
      id: "r7",
      leadId: "l7",
      leftCompany: true,
      sentAt: "2026-11-05T11:00:00.000Z",
    },
  ],
};

const run = (input: Record<string, unknown> = {}, data = DATA) =>
  single(data).insights.segmentSignals(
    { campaign: CAMPAIGN, ...input },
    { now: NOW }
  );

const counts = (group: {
  leads: number;
  replied: number | null;
  positive: number | null;
  wrongPerson: number | null;
  leftCompany: number | null;
}) => [
  group.leads,
  group.replied,
  group.positive,
  group.wrongPerson,
  group.leftCompany,
];

test("segment_signals groups by field value, list and domain with per-person counts", async () => {
  const { data, insight, meta } = await run({
    max_values: 5,
    min_group_size: 3,
  });

  assert.equal(insight, "segment_signals");
  assert.equal(data.campaign, CAMPAIGN);
  assert.equal(meta.complete, true);

  // Industry has the best coverage (8 of 10); personalization and seat_count are skipped.
  assert.deepEqual(
    data.fields.map((each) => [
      each.key,
      each.coverage.count,
      each.coverage.of,
    ]),
    [["industry", 8, 10]]
  );

  const [industry] = data.fields;
  assert.ok(industry);
  assert.equal(industry.ungrouped, 2);
  assert.equal(industry.groupsTotal, 2);

  // [leads, replied, positive, wrongPerson, leftCompany]. The out-of-office lead (l4) is not a person replying.
  const saas = industry.groups.find((each) => each.value === "SaaS");
  const retail = industry.groups.find((each) => each.value === "Retail");
  assert.ok(saas);
  assert.ok(retail);
  assert.deepEqual(counts(saas), [5, 2, 1, 1, 0]);
  assert.deepEqual(counts(retail), [3, 1, 0, 0, 1]);
  assert.equal(saas.status, "ok");
  assert.equal(saas.basis, "contacted");
  assert.equal(saas.base, 5);
  assert.equal(saas.replyRate?.count, 2);
  assert.equal(saas.replyRate?.of, 5);
  assert.equal(saas.replyRate?.rate, 0.4);
  assert.equal(saas.positiveRate?.count, 1);
  // A fixed rule (the out-of-office lead, a label read by pattern) decided counts in both groups.
  assert.equal(saas.evidence, "derived");
  assert.equal(retail.evidence, "derived");

  const { lists, domains } = data;
  assert.ok(lists);
  assert.ok(domains);
  const byList = new Map(lists.groups.map((each) => [each.value, each]));
  assert.equal(byList.get("memory:agency:L1")?.name, "Founders");
  assert.equal(byList.get("memory:agency:L2")?.name, "Agencies");
  assert.deepEqual(
    counts(byList.get("memory:agency:L1") ?? saas),
    [6, 2, 1, 1, 0]
  );
  assert.deepEqual(
    counts(byList.get("memory:agency:L2") ?? saas),
    [4, 1, 0, 0, 1]
  );

  // The website's host wins: scheme, www and path are dropped, case is folded.
  const byDomain = new Map(domains.groups.map((each) => [each.value, each]));
  assert.deepEqual(counts(byDomain.get("a.example") ?? saas), [6, 2, 1, 1, 0]);
  assert.deepEqual(counts(byDomain.get("b.example") ?? saas), [4, 1, 0, 0, 1]);

  assert.deepEqual(data.totals, {
    autoOnly: 1,
    leadsRead: 10,
    leftCompany: 1,
    moreLeadsExist: false,
    positive: 1,
    repliesRead: 2,
    replied: 3,
    wrongPerson: 1,
  });
});

test("segment_signals gives null, never 0, where the tool reports no reply state", async () => {
  const bare: MemoryData = {
    campaigns: DATA.campaigns ?? [],
    leads: Array.from({ length: 4 }, (_, index) => ({
      campaignId: "c1",
      custom: { industry: "SaaS" },
      id: `x${index}`,
    })),
  };

  const { data } = await run({ min_group_size: 1 }, bare);
  const group = data.fields[0]?.groups[0];
  assert.ok(group);
  assert.equal(group.basis, "leads");
  assert.equal(group.leads, 4);
  assert.equal(group.replied, null);
  assert.equal(group.replyRate, null);
  assert.equal(data.totals.replied, null);
});

test("segment_signals divides by all leads when engagement has no contact time", async () => {
  // EmailBison's shape: engagement counts on every lead, no contact time on any.
  const undated: MemoryData = {
    campaigns: DATA.campaigns ?? [],
    leads: Array.from({ length: 4 }, (_, index) => ({
      campaignId: "c1",
      custom: { industry: "SaaS" },
      engagement: { replies: index === 0 ? 1 : 0 },
      id: `x${index}`,
    })),
  };

  const { data } = await run({ min_group_size: 1 }, undated);
  const group = data.fields[0]?.groups[0];
  assert.ok(group);
  assert.equal(group.basis, "leads");
  assert.equal(group.base, 4);
  assert.equal(group.replied, 1);
  assert.equal(group.replyRate?.rate, 0.25);
});

test("segment_signals skips sparse and free-text custom fields with a reason", async () => {
  const { data } = await run({ max_values: 5, min_group_size: 3 });

  assert.deepEqual(
    data.skippedFields.map((each) => [
      each.key,
      each.reason,
      each.leadsWithValue,
      each.coverage,
      each.distinctValues,
    ]),
    [
      ["personalization", "too_many_values", 10, 1, 10],
      ["seat_count", "sparse", 2, 0.2, 2],
    ]
  );
  assert.deepEqual(
    data.fields.map((each) => each.key),
    ["industry"]
  );
});

test("segment_signals groups a sparse key once min_coverage allows it", async () => {
  const { data } = await run({
    max_values: 5,
    min_coverage: 0.1,
    min_group_size: 1,
  });

  assert.deepEqual(
    data.fields.map((each) => each.key),
    ["industry", "seat_count"]
  );
});

test("segment_signals reports groups under min_group_size as insufficient with no rates", async () => {
  const { data } = await run({ max_values: 5 });

  for (const group of [
    ...(data.fields[0]?.groups ?? []),
    ...(data.lists?.groups ?? []),
    ...(data.domains?.groups ?? []),
  ]) {
    assert.equal(group.status, "insufficient");
    assert.equal(group.replyRate, null);
    assert.equal(group.positiveRate, null);
  }

  const saas = data.fields[0]?.groups.find((each) => each.value === "SaaS");
  assert.deepEqual(
    counts(
      saas ?? {
        leads: -1,
        leftCompany: null,
        positive: null,
        replied: null,
        wrongPerson: null,
      }
    ),
    [5, 2, 1, 1, 0]
  );
  assert.equal(data.fields[0]?.insufficient, 2);
});

test("segment_signals says how many leads it read when max_leads stops the read", async () => {
  const { data, meta } = await run({ max_leads: 4, min_group_size: 1 });

  assert.equal(meta.complete, false);
  assert.ok(
    meta.notes.includes(
      "Stopped at 4 leads of a campaign (max_leads); more exist."
    )
  );
  assert.equal(data.totals.leadsRead, 4);
  assert.equal(data.totals.moreLeadsExist, true);

  for (const group of data.lists?.groups ?? []) {
    assert.equal(group.evidence, "sampled");
  }
});

test("segment_signals refuses out-of-range input before any request", async () => {
  for (const input of [{ min_coverage: 1.5 }, { max_values: 1 }]) {
    await assert.rejects(
      run(input),
      (error: unknown) =>
        error instanceof OutboundError && error.code === "Invalid"
    );
  }
});

test("segment_signals refuses an unknown campaign", async () => {
  await assert.rejects(
    single(DATA).insights.segmentSignals({ campaign: "nope" }, { now: NOW }),
    (error: unknown) =>
      error instanceof OutboundError && error.code === "NotFound"
  );
});

test("segment_signals is refused while redact masks custom fields, and runs on hashes", async () => {
  const masked = createOutbound({
    adapter: memory({ data: DATA, workspaceId: "agency" }),
    plugins: [redact(), insights()],
  });

  await assert.rejects(
    masked.insights.segmentSignals({ campaign: CAMPAIGN }, { now: NOW }),
    (error: unknown) =>
      error instanceof OutboundError && error.code === "Unsupported"
  );

  const hashed = createOutbound({
    adapter: memory({ data: DATA, workspaceId: "agency" }),
    plugins: [redact({ strategy: "hash" }), insights()],
  });

  const { data } = await hashed.insights.segmentSignals(
    { campaign: CAMPAIGN, max_values: 5, min_group_size: 3 },
    { now: NOW }
  );

  assert.equal(data.fields[0]?.key, "industry");
});

test("segment_signals says so when no lead names its list", async () => {
  const none: MemoryData = {
    ...DATA,
    leads: LEADS.map((each) => ({ ...each, listIds: [] })),
  };

  const { data, meta } = await run({ min_group_size: 3 }, none);

  assert.equal(data.lists?.groupsTotal, 0);
  assert.equal(data.lists?.ungrouped, 10);
  assert.ok(meta.notes.includes("No lead read names the list it came from."));
});

test("segment_signals says so when the tool cannot list a campaign's replies, and leaves left-company unknown", async () => {
  const { data, meta } = await single(DATA, {
    "replies.list": false,
  }).insights.segmentSignals(
    { campaign: CAMPAIGN, max_values: 5, min_group_size: 3 },
    { now: NOW }
  );

  assert.equal(data.totals.repliesRead, null);
  assert.equal(data.totals.leftCompany, null);
  // The vendor's per-lead counts stand, and its out-of-office label still keeps l4 out.
  assert.equal(data.totals.replied, 3);
  assert.ok(
    meta.notes.some((note) => note.includes("cannot list a campaign's replies"))
  );
});
