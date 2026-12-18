const job = (text, name) => {
  const start = text.indexOf(`  ${name}:`);

  if (start === -1) {
    return "";
  }

  const rest = text.slice(start + `  ${name}:`.length);
  const next = rest.search(/^ {2}[\w-]+:/mu);

  return next === -1 ? rest : rest.slice(0, next);
};

const jobNames = (text) => {
  const jobsStart = text.indexOf("\njobs:\n");

  if (jobsStart === -1) {
    return [];
  }

  const jobs = text.slice(jobsStart + "\njobs:\n".length);

  return [...jobs.matchAll(/^ {2}(?<name>[a-z][\w-]*):$/gmu)].map(
    (match) => match.groups?.name ?? ""
  );
};

export const workflowViolations = (text, ciWorkflow) => {
  const failures = [];
  const drift = job(text, "drift");
  const publisher = job(text, "publish");

  if (jobNames(text).toSorted().join(",") !== "drift,publish") {
    failures.push("workflow is not split into exactly drift and publish jobs");
  }

  if (!text.includes("      vendor:\n")) {
    failures.push("manual vendor input is missing");
  }

  if (!drift.includes("uses: pullfrog/pullfrog@v0")) {
    failures.push("Pullfrog patch producer is missing");
  }

  if (
    !drift.includes("push: disabled") ||
    !drift.includes("shell: restricted")
  ) {
    failures.push("Pullfrog push and shell access are not restricted");
  }

  if (
    !drift.includes("actions/upload-artifact@") ||
    !/name: vendor-drift-\$\{\{ matrix\.vendor \}\}/u.test(drift)
  ) {
    failures.push("Pullfrog patch artifact is not uploaded");
  }

  if (/permissions:[\s\S]*?contents: write/u.test(drift)) {
    failures.push("Pullfrog job has repository write permission");
  }

  if (/actions: write/u.test(drift)) {
    failures.push("Pullfrog job has workflow write permission");
  }

  if (/pull-requests: write/u.test(drift)) {
    failures.push("Pullfrog job has pull request write permission");
  }

  if (/uses: pullfrog\/pullfrog@/u.test(publisher)) {
    failures.push("publisher job runs a model");
  }

  if (!publisher.includes("actions/download-artifact@")) {
    failures.push("publisher does not download the patch artifact");
  }

  const scopeCheck =
    'git apply --numstat -z "$PATCH_FILE" | node "$RUNNER_TEMP/check-drift-scope.mjs" "$VENDOR" --numstat --agent-patch';

  const validateAt = publisher.indexOf(scopeCheck);
  const applyCheckAt = publisher.indexOf('git apply --check "$PATCH_FILE"');
  const applyAt = publisher.indexOf('git apply "$PATCH_FILE"');

  if (
    validateAt === -1 ||
    applyCheckAt === -1 ||
    applyAt === -1 ||
    validateAt > applyCheckAt ||
    applyCheckAt > applyAt
  ) {
    failures.push(
      "trusted publisher scope validation is missing or runs too late"
    );
  }

  if (!publisher.includes('gh pr create --head "$BRANCH"')) {
    failures.push("model-free publisher does not open the drift pull request");
  }

  if (job(ciWorkflow, "drift-scope")) {
    failures.push("CI contains an ineffective vendor-drift scope job");
  }

  return failures;
};
