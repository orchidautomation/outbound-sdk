import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

const repositoryRoot = path.resolve(import.meta.dirname, "..");
const read = (file) => readFileSync(path.join(repositoryRoot, file), "utf-8");

// VM Bridge runs vb-init.sh without the checkout, so it cannot read
// .node-version itself; this keeps the two in step.
test("vb-init.sh installs the Node that .node-version pins", () => {
  const pinned = read(".node-version").trim().replace(/^v/u, "");
  const installed = /^version=(\S+)$/mu.exec(read("vb-init.sh"))?.[1];

  assert.equal(installed, pinned);
});
