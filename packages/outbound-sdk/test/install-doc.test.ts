// The pages a person meets first, and the CLI help, start with the one-line
// setup: through a global install, which gives the CLI too, or through npx.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

import { run } from "../src/cli/index.ts";

const ROOT = path.resolve(import.meta.dirname, "../../..");

const GLOBAL = "npm i -g outbound-sdk && outbound install";
const NPX = "npx -y outbound-sdk install";

for (const page of [
  "README.md",
  "packages/outbound-sdk/README.md",
  "site/content/docs/installation.mdx",
]) {
  test(`${page}: the first code block is the one-line setup`, () => {
    const text = readFileSync(path.join(ROOT, page), "utf-8");

    const first =
      /^```\w*\n(?<body>[\s\S]*?)^```$/mu.exec(text)?.groups?.body ?? "";

    assert.ok(first.startsWith(GLOBAL), `starts with ${GLOBAL}:\n${first}`);
    assert.ok(first.includes(NPX), `offers ${NPX}:\n${first}`);
  });
}

test("the help leads with the one-line setup, before the command list", async () => {
  const out: string[] = [];

  const code = await run(["--help"], {
    stderr: () => {},
    stdout: (text) => {
      out.push(text);
    },
  });

  const help = out.join("\n");
  const [before = ""] = help.split("Usage: outbound <command>");

  assert.equal(code, 0);
  assert.ok(before.includes(GLOBAL), before);
  assert.ok(before.includes(NPX), before);
});
