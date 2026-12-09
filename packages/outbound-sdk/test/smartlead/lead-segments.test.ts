import assert from "node:assert/strict";
import { test } from "node:test";

import { harness } from "../helpers/adapter-suite.ts";
import { CAMPAIGN, suite, urlOf } from "./suite.ts";

test("smartlead: a custom field holding an array or object is named, not read, and a lead names no list", async () => {
  const { outbound, settle } = harness(suite, (request) =>
    urlOf(request).pathname.endsWith("/leads")
      ? Response.json({
          data: [
            {
              created_at: "2025-11-25T12:54:54.000Z",
              lead: {
                custom_fields: {
                  industry: "SaaS",
                  seats: 12,
                  tech: ["a", "b"],
                  where: { city: "Example City" },
                },
                email: "person1@example.com",
                id: 7,
              },
              status: "STARTED",
            },
          ],
          total_leads: 1,
        })
      : undefined
  );

  const page = await settle(outbound.campaign(CAMPAIGN).leads.list());
  const [lead] = page.items;
  assert.ok(lead);
  assert.deepEqual(lead.custom, { industry: "SaaS", seats: "12" });
  assert.deepEqual(lead.customNonScalar, ["tech", "where"]);
  assert.equal(lead.listRef, null);
});
