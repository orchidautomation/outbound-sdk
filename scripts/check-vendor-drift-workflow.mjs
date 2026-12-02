const linesOfJob = (workflow, name) => {
  const lines = workflow.split("\n");
  const start = lines.indexOf(`  ${name}:`);

  if (start === -1) {
    return [];
  }

  let end = lines.length;

  for (let index = start + 1; index < lines.length; index += 1) {
    const line = lines[index] ?? "";

    if (
      line.startsWith("  ") &&
      !line.startsWith("    ") &&
      line.endsWith(":")
    ) {
      end = index;
      break;
    }
  }

  return lines.slice(start, end);
};

const stepOf = (job, uses) => {
  const start = job.findIndex((line) =>
    line.trimStart().startsWith(`- uses: ${uses}`)
  );

  if (start === -1) {
    return [];
  }

  let end = job.length;

  for (let index = start + 1; index < job.length; index += 1) {
    if ((job[index] ?? "").startsWith("      - ")) {
      end = index;
      break;
    }
  }

  return job.slice(start, end);
};

const namedStepOf = (job, name) => {
  const start = job.indexOf(`      - name: ${name}`);

  if (start === -1) {
    return [];
  }

  let end = job.length;

  for (let index = start + 1; index < job.length; index += 1) {
    if ((job[index] ?? "").startsWith("      - ")) {
      end = index;
      break;
    }
  }

  return job.slice(start, end);
};

const permissionsOf = (job) => {
  const start = job.indexOf("    permissions:");

  if (start === -1) {
    return [];
  }

  const permissions = [];

  for (let index = start + 1; index < job.length; index += 1) {
    const line = job[index] ?? "";

    if (!line.startsWith("      ")) {
      break;
    }

    permissions.push(line.trim());
  }

  return permissions;
};

const hasRestrictedClaudeTools = (drift, driftText) => {
  const claude = stepOf(drift, "anthropics/claude-code-action@").join("\n");

  const webfetchToolCount =
    driftText.match(/webfetch_tools:.*WebFetch\(domain:[a-z0-9.-]+\)/gu)
      ?.length ?? 0;

  const toolsArgument =
    claude.split('--allowedTools "')[1]?.split('"')[0] ?? "";

  const allowedTools = toolsArgument.split(",");

  const expectedTools = [
    "Read",
    "Glob",
    "Grep",
    `\${{ matrix.webfetch_tools }}`,
    `Edit(packages/outbound-sdk/src/\${{ matrix.vendor }}/map*.ts)`,
    `Edit(packages/outbound-sdk/src/\${{ matrix.vendor }}/capabilities.ts)`,
    `Edit(packages/outbound-sdk/src/\${{ matrix.vendor }}/webhooks.ts)`,
    `Edit(packages/outbound-sdk/test/\${{ matrix.vendor }}/**)`,
    `Edit(fixtures/\${{ matrix.vendor }}/**)`,
    `Edit(docs/research/\${{ matrix.vendor }}.md)`,
  ];

  return (
    claude.includes("--permission-mode dontAsk") &&
    claude.includes(
      '--disallowedTools "mcp__*,Bash,Write,NotebookEdit,NotebookEditCell,MultiEdit,Agent,WebSearch"'
    ) &&
    claude.includes("matrix.webfetch_tools") &&
    webfetchToolCount === 4 &&
    allowedTools.join("\0") === expectedTools.join("\0")
  );
};

const safePublisherPatch = (publisherText) => {
  const copyAt = publisherText.indexOf("cp scripts/check-drift-scope.mjs");
  const numstatAt = publisherText.indexOf("git apply --numstat -z");
  const applyAt = publisherText.indexOf('git apply "$PATCH_FILE"');
  const orderedChecks = [copyAt, numstatAt, applyAt];

  if (
    /anthropics\/claude-code-action|ANTHROPIC_API_KEY/u.test(publisherText) ||
    orderedChecks.some((index) => index === -1) ||
    !orderedChecks.every(
      (index, position) => position === 0 || orderedChecks[position - 1] < index
    )
  ) {
    return false;
  }

  const required = [
    'node "$RUNNER_TEMP/check-drift-scope.mjs"',
    '"$VENDOR" --numstat',
    "--agent-patch",
    "git diff --name-only -z",
    "git apply --check",
    "gh pr create",
  ];

  return (
    required.every((part) => publisherText.includes(part)) &&
    /drift\/\$\{VENDOR\}-\$\(date -u \+%F\)/u.test(publisherText) &&
    /\[ ! -s [^\]]+ \]/u.test(publisherText)
  );
};

const driftFailures = (drift, driftText) => {
  const failures = [];

  const verify = namedStepOf(
    drift,
    "Verify the edited tree without model credentials"
  ).join("\n");

  if (!drift.length) {
    failures.push("missing read-only drift job");
  }

  const permissions = permissionsOf(drift);

  if (permissions.length !== 1 || !permissions.includes("contents: read")) {
    failures.push("drift job permissions are not read-only");
  }

  if (
    !stepOf(drift, "actions/checkout@").includes(
      "          persist-credentials: false"
    )
  ) {
    failures.push("drift checkout persists credentials");
  }

  if (!hasRestrictedClaudeTools(drift, driftText)) {
    failures.push("Claude tools are not explicitly restricted");
  }

  if (
    !verify.includes("steps.agent.outcome == 'success'") ||
    !verify.includes(
      "env -u HEYREACH_API_KEY -u INSTANTLY_API_KEY -u SMARTLEAD_API_KEY -u EMAILBISON_API_KEY npm run check"
    )
  ) {
    failures.push("the edited tree is not checked after the model exits");
  }

  if (
    /unknown-webhook|open issues labelled|github\.event\.issue|gh issue/iu.test(
      driftText
    )
  ) {
    failures.push("drift job reads or writes issue bodies");
  }

  if (!/vendor:\s*emailbison/u.test(driftText)) {
    failures.push("EmailBison is missing from the drift matrix");
  }

  if (
    !driftText.includes("actions/upload-artifact@") ||
    !driftText.includes("Create no-op result for skipped vendor")
  ) {
    failures.push("patch artifact is not transferred to the publisher");
  }

  return failures;
};

const publisherFailures = (publisher, publisherText) => {
  const failures = [];
  const permissions = permissionsOf(publisher);

  if (!publisherText || !publisher.length) {
    failures.push("missing model-free publisher job");
  }

  if (
    !permissions.includes("contents: write") ||
    !permissions.includes("pull-requests: write") ||
    permissions.length !== 2
  ) {
    failures.push("publisher permissions are missing or too broad");
  }

  if (!publisherText.includes("actions/download-artifact@")) {
    failures.push("publisher does not download the validated patch artifact");
  }

  if (!safePublisherPatch(publisherText)) {
    failures.push(
      "publisher does not safely validate and publish a fixed-branch patch"
    );
  }

  if (/npm (?:ci|run)|node scripts\//u.test(publisherText)) {
    failures.push("publisher executes project code with write permissions");
  }

  return failures;
};

export const workflowViolations = (workflow) => {
  const drift = linesOfJob(workflow, "drift");
  const publisher = linesOfJob(workflow, "publish");
  const driftText = drift.join("\n");
  const publisherText = publisher.join("\n");

  return [
    ...driftFailures(drift, driftText),
    ...publisherFailures(publisher, publisherText),
  ];
};
