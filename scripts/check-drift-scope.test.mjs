import assert from "node:assert/strict";
import { test } from "node:test";

import {
  outOfScope,
  inferVendor,
  parseFileList,
  parseNumstatPaths,
} from "./check-drift-scope.mjs";

test("accepts a vendor's mapping, capabilities, webhooks, fixtures, tests and research note", () => {
  assert.deepEqual(
    outOfScope("instantly", [
      "packages/outbound-sdk/src/instantly/map.ts",
      "packages/outbound-sdk/src/instantly/map-stats.ts",
      "packages/outbound-sdk/src/instantly/capabilities.ts",
      "packages/outbound-sdk/src/instantly/webhooks.ts",
      "packages/outbound-sdk/test/instantly/stats.test.ts",
      "fixtures/instantly/listCampaigns.json",
      "docs/research/instantly.md",
      ".changeset/quiet-moons-wave.md",
    ]),
    []
  );
});

test("accepts EmailBison paths and rejects a different vendor", () => {
  assert.deepEqual(
    outOfScope("emailbison", [
      "packages/outbound-sdk/src/emailbison/map.ts",
      "packages/outbound-sdk/src/emailbison/capabilities.ts",
      "packages/outbound-sdk/test/emailbison/webhooks.test.ts",
      "fixtures/emailbison/webhook.LEAD_REPLIED.json",
      "docs/research/emailbison.md",
      ".changeset/quiet-moons-wave.md",
    ]),
    []
  );
  assert.deepEqual(
    outOfScope("emailbison", ["packages/outbound-sdk/src/heyreach/map.ts"]),
    ["packages/outbound-sdk/src/heyreach/map.ts"]
  );
});

test("parses newline and NUL separated paths without splitting a NUL-delimited filename", () => {
  assert.deepEqual(parseFileList("first.ts\nsecond.ts\n"), [
    "first.ts",
    "second.ts",
  ]);
  assert.deepEqual(parseFileList("first\nname.ts\0second.ts\0"), [
    "first\nname.ts",
    "second.ts",
  ]);
});

test("parses git numstat paths, including tabs, newlines and renames", () => {
  assert.deepEqual(
    parseNumstatPaths(
      "2\t0\tpackages/outbound-sdk/src/emailbison/map.ts\0" +
        "0\t0\t\0fixtures/emailbison/old\tname.json\0" +
        "fixtures/emailbison/new\nname.json\0"
    ),
    [
      "packages/outbound-sdk/src/emailbison/map.ts",
      "fixtures/emailbison/old\tname.json",
      "fixtures/emailbison/new\nname.json",
    ]
  );
});

test("rejects a patch path that could change Git's file processing", () => {
  assert.deepEqual(
    outOfScope("instantly", parseNumstatPaths("1\t0\t.gitattributes\0")),
    [".gitattributes"]
  );
});

test("agent patches cannot supply their own changeset", () => {
  assert.deepEqual(
    outOfScope("instantly", [".changeset/model-authored.md"], {
      allowChangeset: false,
    }),
    [".changeset/model-authored.md"]
  );
  assert.deepEqual(outOfScope("instantly", [".changeset/publisher.md"]), []);
});

test("rejects the core, another vendor, the client and anything else", () => {
  const rejected = [
    "packages/outbound-sdk/src/internal/engine/request.ts",
    "packages/outbound-sdk/src/smartlead/map.ts",
    "packages/outbound-sdk/src/instantly/client.ts",
    "packages/outbound-sdk/src/instantly/adapter.ts",
    "fixtures/smartlead/getCampaign.json",
    "docs/research/smartlead.md",
    "package.json",
    ".github/workflows/ci.yml",
    "scripts/check-drift-scope.mjs",
    "AGENTS.md",
  ];

  assert.deepEqual(outOfScope("instantly", rejected), rejected);
});

test("rejects a vendor name that could escape its folder", () => {
  assert.deepEqual(outOfScope("../internal", ["x"]), [
    '"../internal" is not a vendor name',
  ]);
  assert.deepEqual(outOfScope("", []), ['"" is not a vendor name']);
});

test("infers exactly one vendor from adapter paths for trusted Pullfrog PR checks", () => {
  assert.equal(
    inferVendor([
      "packages/outbound-sdk/src/instantly/map.ts",
      "packages/outbound-sdk/test/instantly/map.test.ts",
      ".changeset/vendor-drift.md",
    ]),
    "instantly"
  );
  assert.equal(
    inferVendor([
      "packages/outbound-sdk/src/instantly/map.ts",
      "packages/outbound-sdk/src/smartlead/map.ts",
    ]),
    undefined
  );
  assert.equal(inferVendor([".changeset/vendor-drift.md"]), undefined);
  assert.equal(
    inferVendor(["packages/outbound-sdk/src/future-provider/map.ts"]),
    undefined
  );
});
