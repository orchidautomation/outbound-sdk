import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { outOfScope } from "./check-drift-scope.mjs";
import { workflowViolations } from "./check-vendor-drift-workflow.mjs";

const workflow = readFileSync(
  new URL("../.github/workflows/vendor-drift.yml", import.meta.url),
  "utf-8"
);

const ciWorkflow = readFileSync(
  new URL("../.github/workflows/ci.yml", import.meta.url),
  "utf-8"
);

test("vendor drift is a Pullfrog patch producer followed by a model-free publisher", () => {
  assert.deepEqual(workflowViolations(workflow, ciWorkflow), []);
});

test("the guardrail rejects a model publisher, Pullfrog write access, or removed scope gate", () => {
  const modelPublisher = workflow.replace(
    "      - name: Validate and apply the untrusted patch",
    "      - uses: pullfrog/pullfrog@v0\n      - name: Validate and apply the untrusted patch"
  );

  const writeEnabledPullfrog = workflow.replace(
    "      contents: read\n      id-token: write",
    "      contents: write\n      pull-requests: write\n      id-token: write"
  );

  const missingScopeGate = workflow.replace(
    'git apply --numstat -z "$PATCH_FILE" | node "$RUNNER_TEMP/check-drift-scope.mjs" "$VENDOR" --numstat --agent-patch',
    'git apply --check "$PATCH_FILE"'
  );

  const extraJob = `${workflow}\n  extra:\n    runs-on: ubuntu-latest\n`;

  assert.ok(
    workflowViolations(modelPublisher, ciWorkflow).includes(
      "publisher job runs a model"
    )
  );
  assert.ok(
    workflowViolations(writeEnabledPullfrog, ciWorkflow).includes(
      "Pullfrog job has repository write permission"
    )
  );
  assert.ok(
    workflowViolations(writeEnabledPullfrog, ciWorkflow).includes(
      "Pullfrog job has pull request write permission"
    )
  );
  assert.ok(
    workflowViolations(missingScopeGate, ciWorkflow).includes(
      "trusted publisher scope validation is missing or runs too late"
    )
  );
  assert.ok(
    workflowViolations(extraJob, ciWorkflow).includes(
      "workflow is not split into exactly drift and publish jobs"
    )
  );
});

test("the publisher scope rule accepts vendor files and refuses out-of-scope paths", () => {
  assert.deepEqual(
    outOfScope(
      "instantly",
      [
        "packages/outbound-sdk/src/instantly/map.ts",
        "packages/outbound-sdk/test/instantly/map.test.ts",
        "fixtures/instantly/leads.json",
        "docs/research/instantly.md",
      ],
      { allowChangeset: false }
    ),
    []
  );
  assert.deepEqual(
    outOfScope(
      "instantly",
      [
        "packages/outbound-sdk/src/instantly/client.ts",
        "packages/outbound-sdk/src/smartlead/map.ts",
        ".changeset/model-authored.md",
      ],
      { allowChangeset: false }
    ),
    [
      "packages/outbound-sdk/src/instantly/client.ts",
      "packages/outbound-sdk/src/smartlead/map.ts",
      ".changeset/model-authored.md",
    ]
  );
});
