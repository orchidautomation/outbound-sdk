import assert from "node:assert/strict";
import { test } from "node:test";

import { OutboundError } from "../../src/index.ts";
import { instantly } from "../../src/instantly/index.ts";
import { harness } from "../helpers/adapter-suite.ts";
import { fixture } from "../helpers/fixtures.ts";
import type { RecordedRequest } from "../helpers/http.ts";
import { CAMPAIGN, KEY, suite } from "./suite.ts";

const pathOf = (request: RecordedRequest): string =>
  `${request.method} ${new URL(request.url).pathname}`;

const campaignWith = (fields: Record<string, unknown>) => ({
  ...(fixture("instantly", "getCampaign.json") as object),
  ...fields,
});

test("instantly: listed campaigns carry the names of their tags", async () => {
  const { outbound, requests, settle } = harness(suite);
  const page = await settle(outbound.campaigns.list());

  assert.deepEqual(
    page.items.map((campaign) => campaign.tags),
    [["Important", "Agency"], []],
    "the mapping gives the tag id, the tag gives its name"
  );
  assert.deepEqual(requests.map(pathOf), [
    "GET /api/v2/campaigns",
    "GET /api/v2/custom-tag-mappings",
    "GET /api/v2/custom-tags",
  ]);

  const mappings = new URL(requests[1]?.url ?? "").searchParams;
  assert.equal(
    mappings.get("resource_ids"),
    `${CAMPAIGN},01a1d77f-5e23-7a9a-9112-a6f7089f3290`
  );
  assert.equal(mappings.get("limit"), "100");

  const tags = new URL(requests[2]?.url ?? "").searchParams;
  assert.equal(
    tags.get("tag_ids"),
    "01a1d77f-5e57-7861-bab6-41dac7e7804a,01a1d77f-5e57-7861-bab6-41dac7e7804c",
    "each tag id is asked for once"
  );
  assert.equal(
    requests.length,
    3,
    "Instantly sends a next marker on a last page too; a page that is not full ends the lookup"
  );
});

test("instantly: a full page of tag names is followed to the next", async () => {
  const names = Array.from({ length: 100 }, (_, index) => ({
    id: `filler-${index}`,
    label: `Filler ${index}`,
  }));

  const { outbound, requests, settle } = harness(suite, (request) => {
    const url = new URL(request.url);

    if (url.pathname !== "/api/v2/custom-tags") {
      return;
    }

    return url.searchParams.has("starting_after")
      ? Response.json({
          items: [
            { id: "01a1d77f-5e57-7861-bab6-41dac7e7804a", label: "Late" },
          ],
        })
      : Response.json({ items: names, next_starting_after: "filler-99" });
  });

  const page = await settle(outbound.campaigns.list());
  assert.deepEqual(page.items[0]?.tags, ["Late"], "found on the second page");
  assert.equal(
    new URL(requests[3]?.url ?? "").searchParams.get("starting_after"),
    "filler-99"
  );
});

test("instantly: a full page of tag assignments is read again in halves, not by its marker", async () => {
  const second = "01a1d77f-5e23-7a9a-9112-a6f7089f3290";

  const filler = Array.from({ length: 100 }, (_, index) => ({
    resource_id: `other-${index}`,
    tag_id: "01a1d77f-5e57-7861-bab6-41dac7e7804a",
  }));

  const { outbound, requests, settle } = harness(suite, (request) => {
    const url = new URL(request.url);

    if (url.pathname !== "/api/v2/custom-tag-mappings") {
      return;
    }

    const ids = url.searchParams.get("resource_ids")?.split(",") ?? [];

    // A full page whose marker leads to an empty page, as seen live.
    if (ids.length > 1) {
      return url.searchParams.has("starting_after")
        ? Response.json({ items: [] })
        : Response.json({ items: filler, next_starting_after: "other-99" });
    }

    return Response.json({
      items: [
        {
          resource_id: ids[0],
          tag_id:
            ids[0] === second
              ? "01a1d77f-5e57-7861-bab6-41dac7e7804c"
              : "01a1d77f-5e57-7861-bab6-41dac7e7804a",
        },
      ],
    });
  });

  const page = await settle(outbound.campaigns.list());

  assert.deepEqual(
    page.items.map((campaign) => campaign.tags),
    [["Important"], ["Agency"]],
    "each half fits a page, so no assignment is lost"
  );
  assert.equal(
    requests.filter((request) => pathOf(request).endsWith("mappings")).length,
    3
  );
});

test("instantly: one campaign carries its tags too", async () => {
  const { outbound, requests, settle } = harness(suite);
  const campaign = await settle(outbound.campaigns.get(CAMPAIGN));
  assert.deepEqual(campaign.tags, ["Important", "Agency"]);
  assert.equal(
    new URL(requests[1]?.url ?? "").searchParams.get("resource_ids"),
    CAMPAIGN
  );
});

test("instantly: campaigns with no tag assignments ask for no tag names", async () => {
  const { outbound, requests, settle } = harness(suite, (request) =>
    new URL(request.url).pathname === "/api/v2/custom-tag-mappings"
      ? Response.json({ items: [] })
      : undefined
  );

  const page = await settle(outbound.campaigns.list());
  assert.deepEqual(page.items[0]?.tags, []);
  assert.deepEqual(requests.map(pathOf), [
    "GET /api/v2/campaigns",
    "GET /api/v2/custom-tag-mappings",
  ]);
});

test("instantly: an empty page of campaigns asks for no tags", async () => {
  const { outbound, requests, settle } = harness(suite, () =>
    Response.json({ items: [] })
  );

  assert.deepEqual((await settle(outbound.campaigns.list())).items, []);
  assert.equal(requests.length, 1);
});

test("instantly: a tag assignment whose tag is gone is left out, not invented", async () => {
  const { outbound, settle } = harness(suite, (request) =>
    new URL(request.url).pathname === "/api/v2/custom-tags"
      ? Response.json({ items: [{ id: "tag-without-a-label" }] })
      : undefined
  );

  assert.deepEqual((await settle(outbound.campaigns.get(CAMPAIGN))).tags, []);
});

test("instantly: more tag assignments than the adapter reads is an error, not missing tags", async () => {
  const { outbound, requests, settle } = harness(suite, (request) =>
    new URL(request.url).pathname === "/api/v2/custom-tag-mappings"
      ? Response.json({
          // Full pages, each with a next marker: the list never ends.
          items: Array.from({ length: 100 }, () => ({
            resource_id: CAMPAIGN,
            tag_id: "t",
          })),
          next_starting_after: "more",
        })
      : undefined
  );

  await assert.rejects(
    async () => await settle(outbound.campaigns.list({ retries: 0 })),
    (error) =>
      OutboundError.is(error) &&
      error.code === "Provider" &&
      /custom-tag-mappings/u.test(error.message)
  );
  assert.equal(
    requests.filter((request) => request.url.includes("/custom-tag-mappings"))
      .length,
    11,
    "the full page of both campaigns is split, then ten pages of the first campaign's own are read before giving up"
  );
});

test("instantly: with the tags capability off, campaigns make no tag requests", async () => {
  const { outbound, requests, settle } = harness({
    ...suite,
    make: () =>
      instantly({
        apiKey: KEY,
        capabilities: { tags: false },
        workspaceId: "client-a",
      }),
  });

  const page = await settle(outbound.campaigns.list());
  assert.deepEqual(page.items[0]?.tags, []);
  assert.deepEqual((await settle(outbound.campaigns.get(CAMPAIGN))).tags, []);
  assert.deepEqual(requests.map(pathOf), [
    "GET /api/v2/campaigns",
    `GET /api/v2/campaigns/${CAMPAIGN}`,
  ]);
});

test("instantly: a campaign's settings come from the campaign object", async () => {
  const { outbound, requests, settle } = harness(suite);
  const settings = await settle(outbound.campaign(CAMPAIGN).settings());
  assert.deepEqual(requests.map(pathOf), [
    `GET /api/v2/campaigns/${CAMPAIGN}`,
    "GET /api/v2/custom-tags",
  ]);
  assert.deepEqual(settings.senderSelection, {
    senders: ["person1@example.com"],
    tags: [{ id: "01a1d77f-5e57-7861-bab6-41dac7e7804b", label: "Warm pool" }],
  });
  assert.equal(settings.sourceId, CAMPAIGN);
  assert.equal(settings.campaignRef, `instantly:client-a:${CAMPAIGN}`);
  assert.equal(settings.dailyLimit, 120, "daily_limit");
  assert.equal(settings.dailyNewLeads, 35, "daily_max_leads");
  assert.equal(settings.gapMinutes, 7, "email_gap");
  assert.equal(settings.plainText, true, "text_only");
  assert.equal(settings.stopOnReply, true);
  assert.equal(settings.stopOnAutoReply, false);
  assert.deepEqual(settings.tracking, { clicks: false, opens: true });
  assert.equal(settings.startDate, "2025-09-25");
  assert.equal(settings.endDate, "2025-12-19");
  assert.deepEqual(settings.schedule, [
    {
      days: [1, 2, 3, 4, 5],
      from: "09:00",
      name: "Weekdays",
      timezone: "America/Chicago",
      to: "17:30",
    },
    {
      days: [6],
      from: "10:15",
      name: "Saturday morning",
      timezone: "Etc/GMT+12",
      to: "12:45",
    },
  ]);
});

test("instantly: a setting the campaign leaves out is null, and a malformed time is not passed on", async () => {
  const { outbound, settle } = harness(suite, () =>
    Response.json({
      campaign_schedule: {
        end_date: "soon",
        schedules: [{ days: { 7: true, x: true }, timing: { from: "9am" } }],
      },
      id: CAMPAIGN,
    })
  );

  const settings = await settle(outbound.campaign(CAMPAIGN).settings());
  assert.equal(settings.dailyLimit, null);
  assert.equal(settings.dailyNewLeads, null);
  assert.equal(settings.gapMinutes, null);
  assert.equal(settings.plainText, null);
  assert.equal(settings.stopOnReply, null);
  assert.deepEqual(settings.tracking, { clicks: null, opens: null });
  assert.equal(settings.startDate, null);
  assert.equal(settings.endDate, null);
  assert.deepEqual(settings.schedule, [
    { days: [], from: null, name: null, timezone: null, to: null },
  ]);
});

const reading = (fields: Record<string, unknown>) =>
  harness(suite, (request) =>
    new URL(request.url).pathname === `/api/v2/campaigns/${CAMPAIGN}`
      ? Response.json(campaignWith(fields))
      : undefined
  );

test("instantly: settings show the senders and tags a campaign sends from", async () => {
  const TAG = "01a1d77f-5e57-7861-bab6-41dac7e7804b";

  const byAddress = reading({
    email_list: ["One@Example.com"],
    email_tag_list: [],
  });

  assert.deepEqual(
    (await byAddress.settle(byAddress.outbound.campaign(CAMPAIGN).settings()))
      .senderSelection,
    { senders: ["one@example.com"], tags: [] }
  );
  assert.equal(byAddress.requests.length, 1, "no tag, no label lookup");

  const byTag = reading({ email_list: [], email_tag_list: [TAG] });

  assert.deepEqual(
    (await byTag.settle(byTag.outbound.campaign(CAMPAIGN).settings()))
      .senderSelection,
    { senders: [], tags: [{ id: TAG, label: "Warm pool" }] }
  );
  assert.equal(byTag.requests.length, 2, "the campaign, then the tag labels");
  assert.equal(
    new URL(byTag.requests[1]?.url ?? "").searchParams.get("tag_ids"),
    TAG
  );
});

test("instantly: a tag Instantly no longer has keeps its id with a null label", async () => {
  const GONE = "01a1d77f-5e57-7861-bab6-41dac7e7809z";

  const { outbound, settle } = harness(suite, (request) =>
    new URL(request.url).pathname === `/api/v2/campaigns/${CAMPAIGN}`
      ? Response.json(
          campaignWith({ email_list: ["bad address"], email_tag_list: [GONE] })
        )
      : undefined
  );

  const settings = await settle(outbound.campaign(CAMPAIGN).settings());

  assert.deepEqual(settings.senderSelection, {
    senders: [],
    tags: [{ id: GONE, label: null }],
  });
  assert.ok(
    settings.meta.notes.some((note) => note.includes("did not return")),
    "the missing label is noted"
  );
  assert.ok(
    settings.meta.notes.some((note) => note.includes("not email addresses")),
    "the entry that is no address is noted"
  );
});

// Status values and names from the API reference's x-enumDescriptions, with the
// grouping documented in docs/research/instantly.md: the negative values are
// Instantly pausing the campaign, and 4 (running subsequences) is still active.
const MAPPED = [
  [-99, "paused"],
  [-2, "paused"],
  [-1, "paused"],
  [0, "draft"],
  [1, "active"],
  [2, "paused"],
  [3, "completed"],
  [4, "active"],
] as const;

const mappingsOf = (request: RecordedRequest): Response | undefined =>
  new URL(request.url).pathname.startsWith("/api/v2/account-campaign-mappings/")
    ? Response.json({
        items: MAPPED.map(([status], index) => ({
          campaign_id: `01a1d77f-5e23-7a9a-9112-00000000000${index}`,
          campaign_name: `Campaign ${index}`,
          status,
          timestamp_created: "2026-11-14T00:40:11.043Z",
        })),
      })
    : undefined;

test("instantly: a sender's campaigns name every Instantly status, and keep the number in raw", async () => {
  const { outbound, settle } = harness(suite, mappingsOf);

  const page = await settle(
    outbound.sender("person1@example.com").campaigns.list()
  );

  assert.deepEqual(
    page.items.map((item) => item.status),
    MAPPED.map(([, name]) => name)
  );
  assert.deepEqual(
    page.items.map((item) => (item.raw as { status: number }).status),
    MAPPED.map(([status]) => status)
  );
});

test("instantly: native senderCampaigns returns Instantly's numbers unchanged", async () => {
  const { outbound, settle } = harness(suite, mappingsOf);

  const answer = await settle(
    outbound.native.read("senderCampaigns", { email: "person1@example.com" })
  );

  const { items } = answer.data as { items: { status: number }[] };

  assert.deepEqual(
    items.map((item) => item.status),
    MAPPED.map(([status]) => status)
  );
});

test("instantly: every campaign's settings are listed from one campaigns page and one tag lookup", async () => {
  const { outbound, requests, settle } = harness(suite);
  const settings = await settle(outbound.campaignSettings.list());

  assert.deepEqual(requests.map(pathOf), [
    "GET /api/v2/campaigns",
    "GET /api/v2/custom-tags",
  ]);
  assert.deepEqual(
    new URL(requests[1]?.url ?? "").searchParams.get("tag_ids")?.split(","),
    [
      "01a1d77f-5e57-7861-bab6-41dac7e7804b",
      "01a1d77f-5e23-7a9a-9112-a6f85488b00d",
    ],
    "each tag id any campaign names is asked for once"
  );
  assert.deepEqual(
    settings.items.map((item) => item.campaignRef),
    [
      `instantly:client-a:${CAMPAIGN}`,
      "instantly:client-a:01a1d77f-5e23-7a9a-9112-a6f7089f3290",
    ],
    "in the order the campaigns are listed"
  );
  assert.deepEqual(settings.items[0]?.senderSelection, {
    senders: ["person1@example.com"],
    tags: [{ id: "01a1d77f-5e57-7861-bab6-41dac7e7804b", label: "Warm pool" }],
  });
  assert.deepEqual(
    settings.items[1]?.senderSelection?.senders,
    ["person11@example.com"],
    "a repeated address is kept once"
  );
});

test("instantly: a page of campaigns that names no tag makes no tag lookup", async () => {
  const { outbound, requests, settle } = harness(suite, (request) =>
    new URL(request.url).pathname === "/api/v2/campaigns"
      ? Response.json({
          items: [
            campaignWith({ email_list: ["a@example.com"], email_tag_list: [] }),
          ],
        })
      : undefined
  );

  const settings = await settle(outbound.campaignSettings.list());

  assert.deepEqual(requests.map(pathOf), ["GET /api/v2/campaigns"]);
  assert.deepEqual(settings.items[0]?.senderSelection, {
    senders: ["a@example.com"],
    tags: [],
  });
});

test("instantly: subsequences are listed for one campaign, and the first step waits its pre_delay", async () => {
  const { outbound, requests, settle } = harness(suite);

  const page = await settle(
    outbound.campaign(CAMPAIGN).subsequences.list({ limit: 2 })
  );

  const url = new URL(requests[0]?.url ?? "");
  assert.equal(url.pathname, "/api/v2/subsequences");
  assert.equal(url.searchParams.get("parent_campaign"), CAMPAIGN);
  assert.equal(url.searchParams.get("limit"), "2");
  assert.deepEqual(
    page.items.map((each) => [
      each.sourceId,
      each.kind,
      each.name,
      each.campaignRef,
    ]),
    [
      [
        "01a1d77f-5e80-7e44-bbfc-1c968e7cfe01",
        "subsequence",
        "Interested follow-up",
        `instantly:client-a:${CAMPAIGN}`,
      ],
      [
        "01a1d77f-5e80-7e44-bbfc-1c968e7cfe02",
        "subsequence",
        "Out of office follow-up",
        `instantly:client-a:${CAMPAIGN}`,
      ],
    ]
  );

  const steps = page.items.map((each) =>
    each.steps.map((step) => [
      step.parentIndex,
      step.delayDays,
      step.variants[0]?.subject,
      step.variants[0]?.body,
    ])
  );

  assert.deepEqual(steps, [
    [
      // pre_delay of 90 minutes, then the first step's delay of 3 days.
      [
        null,
        0.0625,
        "Great to hear, {{firstName}}",
        "Here is a link to book a time.",
      ],
      [0, 3, "Did the times work?", "Happy to send more options."],
    ],
    // A subsequence without pre_delay does not say how long it waits.
    [[null, null, "Welcome back", "Picking this up now that you are back."]],
  ]);

  await settle(
    outbound.campaign(CAMPAIGN).subsequences.list({ cursor: page.cursor })
  );
  assert.equal(
    new URL(requests[1]?.url ?? "").searchParams.get("starting_after"),
    "01a1d77f-5e80-7e44-bbfc-1c968e7cfe02"
  );
});

test("instantly: a subsequence without a parent in its payload belongs to the campaign asked for", async () => {
  const { outbound, settle } = harness(suite, () =>
    Response.json({ items: [{ id: "sub-1", sequences: [] }] })
  );

  const [subsequence] = (
    await settle(outbound.campaign(CAMPAIGN).subsequences.list())
  ).items;

  assert.equal(subsequence?.campaignRef, `instantly:client-a:${CAMPAIGN}`);
  assert.equal(subsequence?.name, null);
  assert.deepEqual(subsequence?.steps, []);
});

test("instantly: a campaign's senders are the mailboxes it names by address or by tag", async () => {
  const { outbound, requests, settle } = harness(suite);

  const senders = await settle(
    outbound.campaign(CAMPAIGN).senders.listAll().toArray()
  );

  assert.deepEqual(
    senders.map((sender) => sender.address),
    ["person1@example.com", "person11@example.com"],
    "one is in email_list, one carries a tag in email_tag_list; the third has another tag"
  );
  assert.deepEqual(requests.map(pathOf), [
    `GET /api/v2/campaigns/${CAMPAIGN}`,
    "GET /api/v2/accounts",
    `GET /api/v2/campaigns/${CAMPAIGN}`,
    "GET /api/v2/accounts",
  ]);

  const accounts = new URL(requests[1]?.url ?? "").searchParams;
  assert.equal(accounts.get("include_tags"), "true");
  assert.equal(accounts.get("tag_ids"), null);
});

test("instantly: a campaign that names tags only lets Instantly filter the mailboxes", async () => {
  const { outbound, requests, settle } = harness(suite, (request) =>
    new URL(request.url).pathname === `/api/v2/campaigns/${CAMPAIGN}`
      ? Response.json(
          campaignWith({ email_list: [], email_tag_list: ["tag-a", "tag-b"] })
        )
      : undefined
  );

  const page = await settle(outbound.campaign(CAMPAIGN).senders.list());
  assert.equal(page.items.length, 2, "every mailbox Instantly returns is kept");
  const accounts = new URL(requests[1]?.url ?? "").searchParams;
  assert.equal(accounts.get("tag_ids"), "tag-a,tag-b");
  assert.equal(accounts.get("include_tags"), null);
});

test("instantly: a campaign that names addresses only does not ask for tags", async () => {
  const { outbound, requests, settle } = harness(suite, (request) =>
    new URL(request.url).pathname === `/api/v2/campaigns/${CAMPAIGN}`
      ? Response.json(campaignWith({ email_tag_list: [] }))
      : undefined
  );

  const page = await settle(outbound.campaign(CAMPAIGN).senders.list());
  assert.deepEqual(
    page.items.map((sender) => sender.address),
    ["person1@example.com"]
  );
  assert.equal(
    new URL(requests[1]?.url ?? "").searchParams.get("include_tags"),
    null
  );
});

test("instantly: a campaign with no mailboxes makes no accounts request", async () => {
  const { outbound, requests, settle } = harness(suite, () =>
    Response.json({ id: CAMPAIGN })
  );

  const page = await settle(outbound.campaign(CAMPAIGN).senders.list());
  assert.deepEqual(page.items, []);
  assert.equal(requests.length, 1);
});

// OUTB-25: 110 campaigns took 8 requests. Instantly's `limit` is at most 100
// (docs/research/instantly.md, fetched 2026-11-18), so each page asks for 100;
// the rest of the cost is each page's two tag lookups.
test("instantly: campaigns are read 100 to a page, the most Instantly allows", async () => {
  const campaigns = Array.from({ length: 110 }, (_, index) =>
    campaignWith({
      id: `01a1d77f-5e23-7a9a-9112-${String(index).padStart(12, "0")}`,
      name: `Campaign ${index}`,
    })
  );

  const { outbound, requests, settle } = harness(suite, (request) => {
    const url = new URL(request.url);

    if (url.pathname === "/api/v2/custom-tag-mappings") {
      return Response.json({ items: [] });
    }

    if (url.pathname !== "/api/v2/campaigns") {
      return;
    }

    const after = url.searchParams.get("starting_after");
    const at = after === null ? 0 : Number(after.slice(-12)) + 1;

    const items = campaigns.slice(
      at,
      at + Number(url.searchParams.get("limit"))
    );

    const last = items.at(-1) as { id: string } | undefined;

    return Response.json(
      last === undefined || items.length < 100
        ? { items }
        : { items, next_starting_after: last.id }
    );
  });

  const all = await settle(outbound.campaigns.listAll().toArray());
  assert.equal(all.length, 110);

  const pages = requests.filter(
    (request) => new URL(request.url).pathname === "/api/v2/campaigns"
  );

  assert.deepEqual(
    pages.map((request) => new URL(request.url).searchParams.get("limit")),
    ["100", "100"]
  );
});
