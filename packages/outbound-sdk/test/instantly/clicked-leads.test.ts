// The leads that clicked a link, listed with the `filter`
// FILTER_VAL_LINK_CLICKED of POST /leads/list instead of by walking every
// lead (OUT-36).

import assert from "node:assert/strict";
import { test } from "node:test";

import { createOutbound } from "../../src/index.ts";
import { memory } from "../../src/memory/index.ts";
import { harness } from "../helpers/adapter-suite.ts";
import { fixture } from "../helpers/fixtures.ts";
import { suite } from "./suite.ts";

const ID = "01a1d77f-5156-7723-b616-dca4fb9915";

const [LEAD = {}] = (
  fixture("instantly", "listLeadsByEmail.json") as {
    items: Record<string, unknown>[];
  }
).items;

const lead = (
  id: string,
  extra: Record<string, unknown>
): Record<string, unknown> => ({
  ...LEAD,
  email: `person${id}@example.com`,
  id: `${ID}${id}`,
  ...extra,
});

test("instantly: the leads that clicked are listed with FILTER_VAL_LINK_CLICKED, keeping only the leads with clicks", async () => {
  // One page that is not full, with a cursor as Instantly sends on a last page.
  const { outbound, requests, settle } = harness(suite, () =>
    Response.json({
      items: [
        lead("01", { email_click_count: 3 }),
        lead("02", { email_click_count: 0 }),
      ],
      next_starting_after: `${ID}02`,
    })
  );

  assert.equal(outbound.capabilities["leads.byClick"], true);

  const leads = await settle(
    outbound.leads.listAll({ clicked: true }).toArray()
  );

  assert.deepEqual(
    leads.map((each) => [each.email, each.engagement?.clicks]),
    [["person01@example.com", 3]]
  );
  assert.equal(requests.length, 1, "a page that is not full ends the walk");
  assert.deepEqual(JSON.parse(requests[0]?.body ?? "{}"), {
    filter: "FILTER_VAL_LINK_CLICKED",
    limit: 100,
  });
});

test("instantly: a full page of clicked leads is followed by the next page's cursor", async () => {
  const { outbound, requests, settle } = harness(suite, (request) =>
    JSON.parse(request.body ?? "{}").starting_after === undefined
      ? Response.json({
          items: [lead("01", { email_click_count: 1 })],
          next_starting_after: `${ID}01`,
        })
      : Response.json({ items: [] })
  );

  const leads = await settle(
    outbound.leads.listAll({ clicked: true, limit: 1 }).toArray()
  );

  assert.deepEqual(
    leads.map((each) => each.email),
    ["person01@example.com"]
  );
  assert.deepEqual(
    requests.map((request) => JSON.parse(request.body ?? "{}")),
    [
      { filter: "FILTER_VAL_LINK_CLICKED", limit: 1 },
      {
        filter: "FILTER_VAL_LINK_CLICKED",
        limit: 1,
        starting_after: `${ID}01`,
      },
    ]
  );
});

test("the clicked filter takes true only, not with interest or status, and needs leads.byClick, before any request", async () => {
  const { outbound, requests } = harness(suite, () =>
    Response.json({ items: [] })
  );

  await assert.rejects(
    async () =>
      await outbound.leads.list({
        // SAFETY: a caller outside TypeScript can pass any value.
        clicked: false as true,
      }),
    { code: "Invalid", message: "clicked takes true, not false" }
  );

  for (const other of [
    { interest: "positive" },
    { status: "active" },
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- one combination at a time keeps a failure readable.
    await assert.rejects(
      async () => await outbound.leads.list({ clicked: true, ...other }),
      {
        code: "Invalid",
        message:
          "Leads can be listed by clicks, by interest or by status, one at a time",
      }
    );
  }

  const without = createOutbound({
    adapter: memory({ capabilities: { "leads.byClick": false }, data: {} }),
  });

  await assert.rejects(
    async () => await without.leads.list({ clicked: true }),
    { code: "Unsupported" }
  );
  assert.equal(requests.length, 0);
});
