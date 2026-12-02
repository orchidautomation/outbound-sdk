// bounces_by_recipient_domain (OUT-253): leads grouped by recipient domain
// with a bounce rate and interval, from vendor lead data only.

import assert from "node:assert/strict";
import { test } from "node:test";

import { combine } from "../../src/combine/index.ts";
import { createOutbound } from "../../src/index.ts";
import { insights } from "../../src/insights/index.ts";
import { memory } from "../../src/memory/index.ts";
import type { MemoryData, MemoryLead } from "../../src/memory/index.ts";
import { NOW, single } from "./helpers.ts";
import { refused } from "./senders-helpers.ts";

/** `count` leads at `domain`, the first `bounced` of them bounced and the rest known clean. */
const leadsAt = (
  domain: string,
  count: number,
  bounced: number,
  extra: Partial<MemoryLead> = {}
): MemoryLead[] =>
  Array.from({ length: count }, (_, index) => ({
    bounced: index < bounced,
    campaignId: "c1",
    email: `person${index}@${domain}`,
    id: `${domain}-${index}`,
    ...extra,
  }));

const verify = (index: number): MemoryLead => ({
  campaignId: "c1",
  email: `person${index}@verify.example`,
  id: `verify-${index}`,
});

const CAMPAIGNS = [
  { id: "c1", name: "Founders", tags: ["acme"] },
  { id: "c2", name: "Agencies", tags: ["other"] },
];

const DATA: MemoryData = {
  campaigns: CAMPAIGNS,
  leads: [
    ...leadsAt("gateway.example", 100, 80),
    ...leadsAt("clean.example", 100, 1),
    ...leadsAt("small.example", 5, 5),
  ],
};

test("lists the domain that bounces first, with its counts and Wilson interval", async () => {
  const { data, insight } = await single(
    DATA
  ).insights.bouncesByRecipientDomain({}, { now: NOW });

  assert.equal(insight, "bounces_by_recipient_domain");
  assert.deepEqual(
    data.domains.map(({ bounced, domain, leads, rate }) => ({
      bounced,
      domain,
      leads,
      rate,
    })),
    [
      { bounced: 80, domain: "gateway.example", leads: 100, rate: 0.8 },
      { bounced: 1, domain: "clean.example", leads: 100, rate: 0.01 },
    ]
  );

  // Wilson 95% interval for 80 of 100 (worked by hand from the textbook formula).
  const [worst] = data.domains;

  assert.equal(worst?.low, 0.7112);
  assert.equal(worst?.high, 0.8666);
  assert.equal(data.totals.checked, 205);
  assert.equal(data.totals.bounced, 86);
});

test("a domain under min_leads is listed apart, not among the judged ones", async () => {
  const { data } = await single(DATA).insights.bouncesByRecipientDomain(
    {},
    { now: NOW }
  );

  assert.deepEqual(
    data.tooFew.map((row) => [row.domain, row.leads, row.bounced]),
    [["small.example", 5, 5]]
  );
  assert.ok(!data.domains.some((row) => row.domain === "small.example"));
  assert.equal(data.totals.tooFew, 1);

  const loose = await single(DATA).insights.bouncesByRecipientDomain(
    { min_leads: 1 },
    { now: NOW }
  );

  assert.equal(loose.data.tooFew.length, 0);
  assert.equal(loose.data.domains[0]?.domain, "small.example");
});

test("max_leads stops the read: the answer is incomplete and a note names the cap", async () => {
  const { data, meta } = await single(DATA).insights.bouncesByRecipientDomain(
    { max_leads: 120 },
    { now: NOW }
  );

  assert.equal(meta.complete, false);
  assert.ok(meta.notes.some((note) => note.includes("max_leads")));
  assert.equal(data.totals.leadsRead, 120);

  const whole = await single(DATA).insights.bouncesByRecipientDomain(
    {},
    { now: NOW }
  );

  assert.equal(whole.meta.complete, true);
});

test("leads with no reported bounce status are unknown, never clean, and a lead without an address is counted apart", async () => {
  const silent: MemoryLead[] = Array.from({ length: 30 }, (_, index) => ({
    campaignId: "c1",
    email: `quiet${index}@silent.example`,
    id: `silent-${index}`,
  }));

  const { data, meta } = await single({
    campaigns: CAMPAIGNS,
    leads: [
      ...leadsAt("known.example", 30, 3),
      ...silent,
      {
        campaignId: "c1",
        id: "no-email",
        linkedinUrl: "https://example.com/p",
      },
    ],
  }).insights.bouncesByRecipientDomain({}, { now: NOW });

  assert.deepEqual(
    data.domains.map((row) => row.domain),
    ["known.example"]
  );
  assert.equal(data.unknown.leads, 30);
  assert.deepEqual(data.unknown.providers, [
    {
      leads: 30,
      provider: "memory",
      reason: "Some of this tool's leads carry no bounce status.",
    },
  ]);
  assert.equal(data.totals.noEmail, 1);
  assert.equal(data.totals.checked, 30);
  assert.equal(data.totals.bounced, 3);
  assert.ok(meta.notes.some((note) => note.includes("not counted as clean")));
});

test("a tool that only ever marks a lead bounced, as EmailBison does, yields unknown and no rates", async () => {
  // true on a bounced lead, null on every other: no lead is ever marked clean.
  const flagged: MemoryLead[] = Array.from({ length: 40 }, (_, index) =>
    index < 10 ? { ...verify(index), status: "bounced" } : verify(index)
  );

  const outbound = createOutbound({
    adapter: combine([
      memory({
        data: { campaigns: CAMPAIGNS, leads: flagged },
        name: "bisonlike",
        workspaceId: "agency",
      }),
      memory({
        data: { campaigns: CAMPAIGNS, leads: leadsAt("known.example", 30, 3) },
        name: "instantlike",
        workspaceId: "agency",
      }),
    ]),
    plugins: [insights()],
  });

  const { data } = await outbound.insights.bouncesByRecipientDomain(
    {},
    { now: NOW }
  );

  assert.deepEqual(
    data.domains.map((row) => [row.domain, row.bounced, row.leads]),
    [["known.example", 3, 30]]
  );
  assert.deepEqual(
    data.unknown.providers.map(({ leads, provider }) => [provider, leads]),
    [["bisonlike", 40]]
  );
  assert.match(
    data.unknown.providers[0]?.reason ?? "",
    /marks a lead bounced when it bounced and says nothing otherwise/u
  );
});

test("a campaign scope leaves out other campaigns' leads, and a domain is one domain in any case", async () => {
  const data: MemoryData = {
    campaigns: CAMPAIGNS,
    leads: [
      ...leadsAt("acme.example", 25, 5, { campaignId: "c1" }),
      ...leadsAt("other.example", 25, 25, { campaignId: "c2" }),
      ...leadsAt("MIXED.example", 12, 6, { campaignId: "c1" }),
      ...leadsAt("mixed.EXAMPLE", 12, 6, { campaignId: "c1", id: "again" }),
    ].map((lead, index) => ({ ...lead, id: `${lead.id}-${index}` })),
  };

  const scoped = await single(data).insights.bouncesByRecipientDomain(
    { tag: "acme" },
    { now: NOW }
  );

  assert.deepEqual(
    scoped.data.domains.map((row) => [row.domain, row.leads, row.bounced]),
    [
      ["mixed.example", 24, 12],
      ["acme.example", 25, 5],
    ]
  );

  const byId = await single(data).insights.bouncesByRecipientDomain(
    { campaign_ids: ["c2"] },
    { now: NOW }
  );

  assert.deepEqual(
    byId.data.domains.map((row) => row.domain),
    ["other.example"]
  );
});

test("an adapter with no lead listing is refused before any request", async () => {
  await refused(
    () =>
      single(DATA, {
        "leads.list": false,
      }).insights.bouncesByRecipientDomain({}, { now: NOW }),
    "leads.list"
  );
});

test("from and to read only the leads created in the range", async () => {
  const dated = [
    ...leadsAt("old.example", 30, 30, {
      createdAt: "2026-09-01T10:00:00.000Z",
    }),
    ...leadsAt("new.example", 30, 3, { createdAt: "2026-11-05T10:00:00.000Z" }),
  ];

  const { data } = await single({
    campaigns: CAMPAIGNS,
    leads: dated,
  }).insights.bouncesByRecipientDomain(
    { from: "2026-11-01", to: "2026-11-10" },
    { now: NOW }
  );

  assert.deepEqual(
    data.domains.map((row) => row.domain),
    ["new.example"]
  );
});
