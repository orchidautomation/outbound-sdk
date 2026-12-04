import assert from "node:assert/strict";
import { test } from "node:test";

import { updateBranch, updateDecision } from "./update-branch.mjs";

const repository = "orchidautomation/outbound-sdk";

// A fake `gh`: answers `pr view` with the given pull request (or throws),
// optionally fails `pr update-branch`, and records every call so a test can
// prove update-branch never ran.
const fakeGh = (view, updateError) => {
  const calls = [];

  const run = (command, args) => {
    calls.push([command, ...args]);

    if (args[1] === "view") {
      if (view instanceof Error) {
        throw view;
      }

      return JSON.stringify(view);
    }

    if (updateError) {
      throw updateError;
    }

    return "";
  };

  return { calls, run };
};

const updates = (calls) => calls.filter((call) => call[2] === "update-branch");

test("a pull request Pullfrog autofix holds is not updated", () => {
  const gh = fakeGh({ state: "OPEN", labels: [{ name: "autofix:running" }] });
  const result = updateBranch({ number: 812, repository, run: gh.run });
  assert.equal(result.updated, false);
  assert.match(result.reason, /autofix:running/u);
  assert.deepEqual(updates(gh.calls), []);
});

test("an open pull request without the autofix label is updated once", () => {
  const gh = fakeGh({ state: "OPEN", labels: [{ name: "needs-human" }] });
  const result = updateBranch({ number: 812, repository, run: gh.run });
  assert.equal(result.updated, true);
  assert.deepEqual(updates(gh.calls), [
    ["gh", "pr", "update-branch", "812", "--repo", repository],
  ]);
});

test("a merged or closed pull request is not updated", () => {
  assert.equal(updateDecision({ state: "MERGED", labels: [] }).update, false);
  assert.equal(updateDecision({ state: "CLOSED", labels: [] }).update, false);
});

test("a pull request that cannot be read is not updated", () => {
  const gh = fakeGh(new Error("HTTP 502"));
  const result = updateBranch({ number: 812, repository, run: gh.run });
  assert.equal(result.updated, false);
  assert.match(result.reason, /could not read #812: HTTP 502/u);
  assert.deepEqual(updates(gh.calls), []);
});

test("an update GitHub refuses is reported, not thrown", () => {
  const gh = fakeGh({ state: "OPEN", labels: [] }, new Error("merge conflict"));
  const result = updateBranch({ number: 812, repository, run: gh.run });
  assert.equal(result.updated, false);
  assert.match(result.reason, /GitHub refused the update: merge conflict/u);
  assert.equal(updates(gh.calls).length, 1);
});
