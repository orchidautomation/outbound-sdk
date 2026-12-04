import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";

import { dependencyProblem, nodeProblem, problems } from "./setup.mjs";

const roots = [];

after(() => {
  for (const root of roots) {
    rmSync(root, { force: true, recursive: true });
  }
});

const fixture = (pin, { modules = false } = {}) => {
  const root = mkdtempSync(path.join(tmpdir(), "outbound-setup-"));
  roots.push(root);
  writeFileSync(path.join(root, ".node-version"), pin);

  if (modules) {
    mkdirSync(path.join(root, "node_modules"));
  }

  return root;
};

test("accepts the pinned Node, with or without a leading v", () => {
  assert.equal(nodeProblem("24.15.0\n", "24.15.0"), null);
  assert.equal(nodeProblem("v24.15.0", "24.15.0"), null);
});

test("rejects any other Node and says how to fix it", () => {
  assert.match(
    nodeProblem("24.15.0\n", "22.11.0"),
    /Node 22\.11\.0 is running, but \.node-version pins 24\.15\.0/u
  );
  // A newer patch is still not the pin: CI and agents run the exact version.
  assert.match(nodeProblem("24.15.0", "24.15.1") ?? "", /pins 24\.15\.0/u);
});

test("reports missing or mismatched dependencies", () => {
  assert.match(
    dependencyProblem(fixture("24.15.0")),
    /node_modules is missing/u
  );
  const root = fixture("24.15.0", { modules: true });
  assert.equal(
    dependencyProblem(root, () => ({ status: 0 })),
    null
  );
  assert.match(
    dependencyProblem(root, () => ({ status: 1 })),
    /does not match package-lock\.json/u
  );
});

test("checks Node before the installed tree", () => {
  assert.deepEqual(
    problems(fixture("20.0.0"), "24.15.0").map((problem) =>
      problem.slice(0, 11)
    ),
    ["Node 24.15."]
  );
});

test("--check changes nothing and exits 1 when Node is wrong", () => {
  const root = fixture("1.0.0");
  spawnSync("git", ["init", "-q"], { cwd: root });

  const result = spawnSync(
    process.execPath,
    [path.join(import.meta.dirname, "setup.mjs"), "--check"],
    { cwd: root, encoding: "utf-8" }
  );

  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /pins 1\.0\.0/u);
});
