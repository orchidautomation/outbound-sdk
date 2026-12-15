import assert from "node:assert/strict";
import { test } from "node:test";

import { harness } from "../helpers/adapter-suite.ts";
import { fixture } from "../helpers/fixtures.ts";
import { LEAD, suite } from "./suite.ts";

const LIST_ID = "01a1d77f-5158-772f-ad63-67dfbd8ffdfa";

test("instantly: a lead names the list it came from by ref", async () => {
  const { outbound, settle } = harness(suite);
  const lead = await settle(outbound.leads.get(LEAD));

  assert.equal(lead.listRef, `instantly:${lead.workspaceId}:${LIST_ID}`);
  assert.equal(lead.listRef?.split(":").at(-1), LIST_ID);
});

test("instantly: a lead with no list_id has no list, and a custom field holding an object or array is named, not read", async () => {
  const { list_id: _list, ...rest } = fixture(
    "instantly",
    "getLead.json"
  ) as Record<string, unknown>;

  const { outbound, settle } = harness(suite, (request) =>
    new URL(request.url).pathname.endsWith(`/leads/${LEAD}`)
      ? Response.json({
          ...rest,
          payload: {
            industry: "SaaS",
            nested: { depth: 1 },
            seats: 12,
            tags: ["a", "b"],
            unset: null,
          },
        })
      : undefined
  );

  const lead = await settle(outbound.leads.get(LEAD));
  assert.equal(lead.listRef, null);
  assert.deepEqual(lead.custom, { industry: "SaaS", seats: "12" });
  // A null value is no value, not a non-scalar one.
  assert.deepEqual(lead.customNonScalar, ["nested", "tags"]);
});

test("instantly: a lead whose custom fields are all scalar carries no customNonScalar", async () => {
  const { outbound, settle } = harness(suite);
  const lead = await settle(outbound.leads.get(LEAD));

  assert.equal("customNonScalar" in lead, false);
});
