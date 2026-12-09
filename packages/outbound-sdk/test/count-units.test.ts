// What `outbound.countUnits` says per provider and how a declaration reads as
// a sentence. Expected sentences are written out from the glossary's units.

import assert from "node:assert/strict";
import { test } from "node:test";

import { combine } from "../src/combine/index.ts";
import { heyreach } from "../src/heyreach/index.ts";
import { createOutbound } from "../src/index.ts";
import { instantly } from "../src/instantly/index.ts";
import { describeCountUnits } from "../src/internal/index.ts";
import { memory } from "../src/memory/index.ts";

const KEYS = { apiKey: "test_key_0123456789abcdef" };

test("countUnits is keyed by provider, and null for an adapter that declares nothing", () => {
  const one = createOutbound({ adapter: instantly(KEYS) });

  assert.deepEqual(Object.keys(one.countUnits), ["instantly"]);
  assert.deepEqual(one.countUnits.instantly?.replied, {
    unit: "people",
    verified: true,
  });

  const both = createOutbound({
    adapter: combine([
      memory({ name: "declared" }),
      { ...memory({ name: "silent" }), countUnits: undefined },
    ]),
  });

  assert.deepEqual(Object.keys(both.countUnits), ["declared", "silent"]);
  assert.equal(both.countUnits.silent, null);
  assert.equal(both.countUnits.declared?.automaticInReplied, "excluded");
});

test("a unit the vendor does not document says so, and an unstated automatic basis too", () => {
  assert.equal(
    describeCountUnits("heyreach", heyreach(KEYS).countUnits),
    "Reply counts on heyreach: replied is messages (heyreach does not document it), heyreach does not say whether automatic replies are in it; positive is people the tool marked interested, not reply messages (heyreach does not document it)."
  );
});

test("a provider with no declaration is said to have none", () => {
  assert.equal(
    describeCountUnits("plain", null),
    "plain does not declare what its reply counts count."
  );
});
