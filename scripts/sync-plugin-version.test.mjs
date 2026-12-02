import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import {
  syncedText,
  syncPluginVersion,
  versionProblems,
} from "./sync-plugin-version.mjs";

const marketplace = (entryVersion, args) => ({
  name: "outbound-sdk",
  owner: { name: "Orchid Automation" },
  plugins: [
    {
      mcpServers: { outbound: { args, command: "npx" } },
      name: "outbound-sdk",
      source: "./skills",
      version: entryVersion,
    },
  ],
});

const text = (entryVersion, pin) =>
  `${JSON.stringify(marketplace(entryVersion, ["-y", `outbound-sdk@${pin}`, "mcp"]), null, 2)}\n`;

test("accepts a plugin whose version and pin equal the package version", () => {
  assert.deepEqual(
    versionProblems(
      marketplace("1.2.3", ["-y", "outbound-sdk@1.2.3", "mcp"]),
      "1.2.3"
    ),
    []
  );
});

test("rejects an entry version, a pin or a missing pin that differs", () => {
  assert.equal(
    versionProblems(
      marketplace("1.2.2", ["-y", "outbound-sdk@1.2.3", "mcp"]),
      "1.2.3"
    ).length,
    1
  );
  assert.equal(
    versionProblems(
      marketplace("1.2.3", ["-y", "outbound-sdk@1.2.2", "mcp"]),
      "1.2.3"
    ).length,
    1
  );
  assert.equal(
    versionProblems(
      marketplace("1.2.3", ["-y", "outbound-sdk", "mcp"]),
      "1.2.3"
    ).length,
    1
  );
  assert.equal(versionProblems({ plugins: [] }, "1.2.3").length, 2);
});

test("sets both versions and changes nothing else", () => {
  const before = text("1.2.2", "1.2.2");

  assert.equal(syncedText(before, "1.3.0"), text("1.3.0", "1.3.0"));
  assert.equal(
    syncedText(text("1.3.0", "1.3.0"), "1.3.0"),
    text("1.3.0", "1.3.0")
  );
});

test("refuses a file it cannot update", () => {
  assert.throws(
    () =>
      syncedText(
        JSON.stringify(marketplace("1.2.2", ["-y", "other@1.2.2"])),
        "1.3.0"
      ),
    /no single outbound-sdk@<version> pin/u
  );
});

test("reads the package version and writes the marketplace file", () => {
  const root = mkdtempSync(path.join(tmpdir(), "plugin-version-"));
  const file = path.join(root, ".claude-plugin", "marketplace.json");

  mkdirSync(path.dirname(file));
  mkdirSync(path.join(root, "packages", "outbound-sdk"), { recursive: true });
  writeFileSync(file, text("0.1.0", "0.1.0"));
  writeFileSync(
    path.join(root, "packages", "outbound-sdk", "package.json"),
    JSON.stringify({ version: "0.2.0" })
  );

  assert.deepEqual(syncPluginVersion(root), {
    changed: true,
    version: "0.2.0",
  });
  assert.equal(readFileSync(file, "utf-8"), text("0.2.0", "0.2.0"));
  assert.deepEqual(syncPluginVersion(root), {
    changed: false,
    version: "0.2.0",
  });
});
