import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const workflow = readFileSync(
  new URL("../.github/workflows/vendor-drift.yml", import.meta.url),
  "utf-8"
);

const ciWorkflow = readFileSync(
  new URL("../.github/workflows/ci.yml", import.meta.url),
  "utf-8"
);

const vendorDispatchViolations = (text) => {
  const failures = [];

  if (!text.includes("      vendor:\n")) {
    failures.push("manual vendor input is missing");
  }

  if (!text.includes("gh workflow run pullfrog.yml --ref main")) {
    failures.push("Pullfrog workflow dispatch is missing");
  }

  if (
    !/VENDOR: \$\{\{ matrix\.vendor \}\}/u.test(text) ||
    !/name="vendor-drift-\$\{VENDOR\}"/u.test(text) ||
    !/Check the \$\{VENDOR\} adapter/u.test(text)
  ) {
    failures.push("Pullfrog dispatch is not scoped to the selected vendor");
  }

  if (/anthropics\/claude-code-action|ANTHROPIC_API_KEY/u.test(text)) {
    failures.push("Claude-only action or credential remains");
  }

  return failures;
};

test("vendor drift dispatches a vendor-scoped prompt to Pullfrog", () => {
  assert.deepEqual(vendorDispatchViolations(workflow), []);
});

test("the guardrail rejects a missing dispatch, missing vendor choice, or Claude action", () => {
  const noDispatch = workflow.replace(
    "gh workflow run pullfrog.yml --ref main",
    "gh workflow run other.yml --ref main"
  );

  const noVendorChoice = workflow.replace(
    "      vendor:\n",
    "      provider:\n"
  );

  const claudeOnly = `${workflow}\nuses: anthropics/claude-code-action@v1\n`;

  assert.ok(
    vendorDispatchViolations(noDispatch).includes(
      "Pullfrog workflow dispatch is missing"
    )
  );
  assert.ok(
    vendorDispatchViolations(noVendorChoice).includes(
      "manual vendor input is missing"
    )
  );
  assert.ok(
    vendorDispatchViolations(claudeOnly).includes(
      "Claude-only action or credential remains"
    )
  );
});

test("trusted CI runs the drift scope check on Pullfrog-authored PRs", () => {
  assert.match(ciWorkflow, /startsWith\(github\.head_ref, 'pullfrog\/'\)/u);
  assert.match(ciWorkflow, /scope_args=\(--infer-vendor\)/u);
  assert.match(
    ciWorkflow,
    /node scripts\/check-drift-scope\.mjs "\$\{scope_args\[@\]\}"/u
  );
});
