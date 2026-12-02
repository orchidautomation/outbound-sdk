import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { workflowViolations } from "./check-vendor-drift-workflow.mjs";

const workflow = readFileSync(
  new URL("../.github/workflows/vendor-drift.yml", import.meta.url),
  "utf-8"
);

test("vendor drift workflow keeps the model read-only and publishes a scoped patch", () => {
  assert.deepEqual(workflowViolations(workflow), []);
});

test("rejects write-capable model jobs, issue bodies, missing providers, and unsafe publishers", () => {
  const unsafe = workflow
    .replace("      contents: read", "      contents: write")
    .replace("persist-credentials: false", "persist-credentials: true")
    .replace("--permission-mode dontAsk", "--permission-mode auto")
    .replace(
      "mcp__*,Bash,Write,NotebookEdit",
      "mcp__github__*,Bash,Write,NotebookEdit"
    )
    .replace(
      `Edit(packages/outbound-sdk/src/\${{ matrix.vendor }}/map*.ts)`,
      "Edit"
    )
    .replace(
      "GitHub issues or comments.",
      "open issues labelled unknown-webhook."
    )
    .replace("- vendor: emailbison", "- vendor: invalidprovider")
    .replace(
      "git push --set-upstream origin",
      "npm run check && git push --set-upstream origin"
    )
    .replace("git diff --name-only -z", "git diff --name-only")
    .replace("git apply --numstat -z", "git apply --numstat")
    .replace("--agent-patch", "");

  const failures = workflowViolations(unsafe);

  assert.ok(failures.includes("drift job permissions are not read-only"));
  assert.ok(failures.includes("drift checkout persists credentials"));
  assert.ok(failures.includes("Claude tools are not explicitly restricted"));
  assert.ok(failures.includes("drift job reads or writes issue bodies"));
  assert.ok(failures.includes("EmailBison is missing from the drift matrix"));
  assert.ok(
    failures.includes(
      "publisher does not safely validate and publish a fixed-branch patch"
    )
  );
  assert.ok(
    failures.includes("publisher executes project code with write permissions")
  );
});
