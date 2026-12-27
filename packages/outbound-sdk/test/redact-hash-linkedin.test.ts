// A LinkedIn profile URL is a person's id on tools such as HeyReach, so its
// field, ref, sourceId and identity personKey must share one token in both
// strategies. The token is made from the normalized profile slug, never the
// raw URL.

import assert from "node:assert/strict";
import { mock, test } from "node:test";

import { identity } from "../src/identity/index.ts";
import type { PersonLead } from "../src/identity/index.ts";
import type { OutboundEvent } from "../src/index.ts";
import { createOutbound } from "../src/index.ts";
import { memory } from "../src/memory/index.ts";
import { MASK, redact } from "../src/redact/index.ts";
import type { RedactOptions } from "../src/redact/index.ts";

// A test key only, with no meaning outside this file.
const KEY = "test-key-0123456789abcdef0123456789abcdef";
const PROFILE = "https://www.linkedin.com/in/Example-Person-1/";
const VARIANT = "http://linkedin.com/in/example-person-1?trk=public";
const TOKEN = /^redacted:[0-9a-f]{16}$/u;

const leadWith = async (
  options: RedactOptions,
  profile: string
): Promise<{ lead: PersonLead; hashUrl: (value: string) => string }> => {
  const outbound = createOutbound({
    adapter: memory({
      data: {
        campaigns: [{ id: "c1", name: "Founders" }],
        leads: [{ campaignId: "c1", id: profile, linkedinUrl: profile }],
      },
      name: "mailtool",
      workspaceId: "agency",
    }),
    plugins: [redact(options), identity()],
  });

  const [lead] = (await outbound.leads.list()).items as readonly PersonLead[];

  assert.ok(lead);

  return { hashUrl: outbound.redacted.hash, lead };
};

for (const [label, options] of [
  ["mask", { key: KEY, strategy: "mask" }],
  ["hash", { key: KEY, strategy: "hash" }],
  ["unkeyed hash", { strategy: "hash" }],
] as const satisfies readonly (readonly [string, RedactOptions])[]) {
  test(`${label}: a LinkedIn field, ref, sourceId and personKey share one token`, async () => {
    const warn = mock.method(console, "warn", () => {});

    try {
      const { lead } = await leadWith(options, PROFILE);

      assert.match(lead.sourceId, TOKEN);
      assert.equal(lead.ref, `mailtool:agency:${lead.sourceId}`);
      assert.equal(lead.sourceId, lead.linkedinUrl);
      assert.equal(lead.personKey, `linkedin:${lead.linkedinUrl}`);
      assert.deepEqual(lead.personKeys, [lead.personKey]);
    } finally {
      warn.mock.restore();
    }
  });
}

test("under one key, mask and hash give a profile the same token whatever its URL form", async () => {
  const masked = await leadWith({ key: KEY, strategy: "mask" }, PROFILE);
  const hashed = await leadWith({ key: KEY, strategy: "hash" }, VARIANT);

  const hashedToken = hashed.lead.linkedinUrl;

  assert.ok(hashedToken !== null);
  assert.match(hashedToken, TOKEN);
  assert.equal(masked.lead.linkedinUrl, hashedToken);
  assert.equal(masked.lead.ref, hashed.lead.ref);
  assert.equal(masked.lead.personKey, hashed.lead.personKey);
  assert.equal(hashed.hashUrl(PROFILE), hashedToken);
  assert.equal(hashed.hashUrl(VARIANT), hashedToken);
  assert.equal(masked.hashUrl(PROFILE), MASK);
});

test("keyed hash gives an uppercase email field and its id the same lowercased token as mask", () => {
  const event: OutboundEvent = {
    campaignRef: null,
    data: { leadEmail: "Outreach@Example.com" },
    id: "e1",
    leadRef: null,
    messageRef: null,
    occurredAt: null,
    provider: "mailtool",
    raw: null,
    schemaVersion: 1,
    senderRef: "Outreach@Example.com",
    type: "reply.received",
    workspaceId: "agency",
  };

  const masked = redact({ key: KEY }).event?.(event);
  const hashed = redact({ key: KEY, strategy: "hash" }).event?.(event);

  assert.match(masked?.senderRef ?? "", TOKEN);
  assert.equal(hashed?.senderRef, masked?.senderRef);
  assert.deepEqual(hashed?.data, masked?.data);
});
