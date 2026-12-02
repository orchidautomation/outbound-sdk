// One LinkedIn profile gives one person key (OUT-243). An old /pub/ URL keeps
// every path segment, because the unique part is in the trailing ones, and only
// a linkedin.com host gives a key at all.

import assert from "node:assert/strict";
import { test } from "node:test";

import { identity } from "../src/identity/index.ts";
import { createOutbound, profileSlug } from "../src/index.ts";
import { memory } from "../src/memory/index.ts";
import { redact } from "../src/redact/index.ts";

const PUB_ONE = "http://www.linkedin.com/pub/sam-placeholder/12/345/678";
const PUB_TWO = "http://www.linkedin.com/pub/sam-placeholder/9a/bcd/ef0";
const TRACKER = "https://tracker.example/?next=linkedin.com/in/someone-else";

const data = {
  campaigns: [{ id: "c1", name: "One" }],
  leads: [
    {
      campaignId: "c1",
      email: "person.one@a.example",
      id: "l1",
      linkedinUrl: PUB_ONE,
    },
    {
      campaignId: "c1",
      email: "person.two@b.example",
      id: "l2",
      linkedinUrl: PUB_TWO,
    },
    {
      campaignId: "c1",
      email: "person.three@c.example",
      id: "l3",
      linkedinUrl: TRACKER,
    },
  ],
};

test("two /pub/ profiles with one name slug have two slugs", () => {
  assert.equal(profileSlug(PUB_ONE), "sam-placeholder/12/345/678");
  assert.equal(profileSlug(PUB_TWO), "sam-placeholder/9a/bcd/ef0");
  assert.equal(
    profileSlug("https://LinkedIn.com/pub/Sam-Placeholder/12/345/678/?trk=x"),
    "sam-placeholder/12/345/678",
    "scheme, host case, trailing slash and query do not change it"
  );
});

test("a profile slug needs a linkedin.com host and a slug", () => {
  assert.equal(profileSlug(TRACKER), null);
  assert.equal(profileSlug("https://linkedin.com.evil.example/in/x"), null);
  assert.equal(profileSlug("https://evil.example/linkedin.com/in/x"), null);
  assert.equal(profileSlug("https://notlinkedin.com/in/x"), null);
  assert.equal(profileSlug("ftp://linkedin.com/in/x"), null);
  assert.equal(profileSlug("https://www.linkedin.com/pub/"), null);
  assert.equal(profileSlug("https://www.linkedin.com/in/"), null);
  assert.equal(profileSlug("https://www.linkedin.com/company/acme"), null);
});

test("a /in/ profile keeps the slug it had, with or without a scheme or subdomain", () => {
  assert.equal(profileSlug("linkedin.com/in/Jane-Doe"), "jane-doe");
  assert.equal(profileSlug("https://uk.linkedin.com/in/jane-doe/"), "jane-doe");
  assert.equal(
    profileSlug("https://www.linkedin.com/in/jane-doe/details/x"),
    "jane-doe"
  );
});

test("two people at two /pub/ URLs stay two people under identity", async () => {
  const outbound = createOutbound({
    adapter: memory({ data }),
    plugins: [identity()],
  });

  const leads = (await outbound.leads.list()).items;

  const keys = (id: string) =>
    (
      leads.find((lead) => lead.sourceId === id) as
        | { personKeys?: string[] }
        | undefined
    )?.personKeys;

  assert.deepEqual(keys("l1"), [
    "email:person.one@a.example",
    "linkedin:sam-placeholder/12/345/678",
  ]);
  assert.deepEqual(keys("l2"), [
    "email:person.two@b.example",
    "linkedin:sam-placeholder/9a/bcd/ef0",
  ]);
  assert.deepEqual(
    keys("l3"),
    ["email:person.three@c.example"],
    "a URL that only mentions linkedin.com is not a profile"
  );

  const one = await outbound.person("person.one@a.example");

  assert.deepEqual(
    one.records.map((record) => record.email),
    ["person.one@a.example"]
  );
});

test("a /pub/ profile finds its own record, by its URL", async () => {
  const outbound = createOutbound({
    adapter: memory({ data }),
    plugins: [identity()],
  });

  const person = await outbound.person(PUB_TWO);

  assert.deepEqual(
    person.records.map((record) => record.email),
    ["person.two@b.example"]
  );
});

test("two /pub/ profiles get two redact tokens", async () => {
  const outbound = createOutbound({
    adapter: memory({ data }),
    plugins: [redact({ key: "k".repeat(32) })],
  });

  const leads = (await outbound.leads.list()).items;
  const url = (index: number) => leads[index]?.linkedinUrl;

  assert.notEqual(url(0), url(1));
  assert.match(String(url(0)), /^redacted:[0-9a-f]{16}$/u);
});

test("a profile URL is found inside text, but only when its host starts there", () => {
  assert.equal(
    profileSlug("see https://www.linkedin.com/in/Jane-Doe, thanks"),
    "jane-doe"
  );
  assert.equal(profileSlug("crm: linkedin.com/in/jane-doe."), "jane-doe");
  assert.equal(
    profileSlug("(http://www.linkedin.com/pub/sam-placeholder/12/345/678)"),
    "sam-placeholder/12/345/678"
  );
  assert.equal(profileSlug("see https://notlinkedin.com/in/jane"), null);
  assert.equal(
    profileSlug("see https://linkedin.com.evil.example/in/jane"),
    null
  );
  assert.equal(
    profileSlug("see https://evil.example/?next=linkedin.com/in/jane"),
    null
  );
  assert.equal(
    profileSlug("see https://evil.example/linkedin.com/in/jane"),
    null
  );
});
