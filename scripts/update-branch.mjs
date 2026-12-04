#!/usr/bin/env node

// Brings a pull request up to date with its base (`gh pr update-branch`), the
// fix a red `main-current` status names (docs/code-review.md), but
// never while Pullfrog autofix is working on it. Updating the branch mid-run
// races the fix Pullfrog is about to push and spends one of the pull request's
// autofix runs (scripts/pullfrog-autofix.mjs, maxAutofixRuns). The workflow
// removes the label when its run ends, so run this again afterwards.
//
// Usage: node scripts/update-branch.mjs <number>
// Reads GITHUB_REPOSITORY (default orchidautomation/outbound-sdk).

import { execFileSync } from "node:child_process";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { labels } from "./pullfrog-autofix.mjs";

// Whether to update a pull request, from `gh pr view --json state,labels`.
export const updateDecision = (pull) => {
  if (pull.state !== "OPEN") {
    return {
      update: false,
      reason: `the pull request is ${String(pull.state).toLowerCase()}`,
    };
  }

  const names = (pull.labels ?? []).map((label) => label.name);

  if (names.includes(labels.running)) {
    return {
      update: false,
      reason: `Pullfrog autofix is running (label ${labels.running}); run this again once the label is gone`,
    };
  }

  return { update: true, reason: "no autofix run holds the pull request" };
};

// Reads the pull request, then updates it only when updateDecision allows.
// A read that fails refuses: an unknown label state is never treated as clear.
// An autofix run that starts in the moment between the read and the update can
// still race it; the label is added as the run starts, so that window is the
// length of this function, not of the run.
export const updateBranch = ({ number, repository, run = execFileSync }) => {
  let pull;

  try {
    const json = run(
      "gh",
      [
        "pr",
        "view",
        String(number),
        "--repo",
        repository,
        "--json",
        "state,labels",
      ],
      { encoding: "utf-8" }
    );

    pull = JSON.parse(json);
  } catch (error) {
    return {
      updated: false,
      reason: `could not read #${number}: ${error.message}`,
    };
  }

  const decision = updateDecision(pull);

  if (!decision.update) {
    return { updated: false, reason: decision.reason };
  }

  try {
    run("gh", ["pr", "update-branch", String(number), "--repo", repository], {
      encoding: "utf-8",
    });
  } catch (error) {
    // A conflict, missing permission or closed race: report it, do not retry.
    return {
      updated: false,
      reason: `GitHub refused the update: ${error.message}`,
    };
  }

  return { updated: true, reason: decision.reason };
};

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
) {
  const number = Number(process.argv[2]);

  if (!Number.isSafeInteger(number) || number <= 0) {
    console.error(
      "Usage: node scripts/update-branch.mjs <pull request number>"
    );
    process.exit(2);
  }

  const repository =
    process.env.GITHUB_REPOSITORY || "orchidautomation/outbound-sdk";

  const result = updateBranch({ number, repository });
  console.log(
    `#${number}: ${result.updated ? "updated" : "not updated"}, ${result.reason}.`
  );
  process.exit(result.updated ? 0 : 1);
}
