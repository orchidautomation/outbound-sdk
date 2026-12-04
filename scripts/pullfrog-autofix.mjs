#!/usr/bin/env node

// Decides what .github/workflows/pullfrog-autofix.yml asks Pullfrog to do for one pull request after CI or a Pullfrog run finishes: a one-time security review when the pull request changes a trust boundary, and one fix run when CI failed or Pullfrog review threads are still open. Pullfrog's console fixes these only on pull requests Pullfrog opened; agent pull requests come from a person's account, so this workflow covers them. Ported from felspar; see docs/code-review.md.

import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

// Paths whose change needs a dedicated security review: where vendor API keys
// travel (the request engine, credentials, redaction), webhook signature
// checks, what the CLI writes into a user's agent configuration or serves over
// HTTP, the published package's manifest, the gate scripts, and the
// instructions and CI that grant agents their permissions. agent.yaml has no
// risk.security field yet, so this list is that field (ORCHID-388).
export const securityBoundary = [
  "packages/outbound-sdk/src/internal/engine/**",
  "packages/outbound-sdk/src/internal/credential.ts",
  "packages/outbound-sdk/src/internal/env.ts",
  "packages/outbound-sdk/src/internal/redact*.ts",
  "packages/outbound-sdk/src/redact/**",
  "packages/outbound-sdk/src/webhooks/**",
  "packages/outbound-sdk/src/*/webhooks.ts",
  "packages/outbound-sdk/src/*/hmac.ts",
  "packages/outbound-sdk/src/cli/install*.ts",
  "packages/outbound-sdk/src/cli/serve.ts",
  "packages/outbound-sdk/package.json",
  "package.json",
  "scripts/check-drift-scope.mjs",
  "scripts/main-current.mjs",
  "scripts/pullfrog-autofix.mjs",
  "scripts/update-branch.mjs",
  ".github/**",
  ".claude-plugin/**",
  "**/AGENTS.md",
  "**/CLAUDE.md",
  ".claude/**",
  ".agents/**",
  "agent.yaml",
];

// After this many autofix runs on one pull request (a security review and up to
// three fixes), stop and ask a person. Each
// run adds the running label, and the issue timeline keeps every addition, so
// the count holds whoever authored the commits.
export const maxAutofixRuns = 4;

export const labels = {
  running: "autofix:running",
  securityReviewed: "security-reviewed",
  needsHuman: "needs-human",
};

const pullfrogLogin = /^pullfrog(?:\[bot\])?$/u;

// Every pull_request workflow whose failure blocks a ready pull request. The
// trigger list in pullfrog-autofix.yml is these names plus Pullfrog, and
// pullfrog-autofix.test.mjs holds both against .github/workflows/*.yml, so a
// new pull_request workflow must be added here or to `uncheckedWorkflows`.
// Names shown to Pullfrog come from here, never from a run: a pull request
// can rename a workflow in its own copy of the file.
export const checkedWorkflows = [
  { name: "CI", path: ".github/workflows/ci.yml" },
];

// pull_request workflows that are not merge checks, with the reason.
export const uncheckedWorkflows = {
  ".github/workflows/draft-checks.yml":
    "opt-in CI for drafts, which autofix skips",
  ".github/workflows/main-current.yml":
    "posts the main-current status and itself passes; a stale base is fixed by updating the branch, not by a code fix",
};

const failedConclusions = new Set(["failure", "timed_out", "startup_failure"]);

export const isCheckedRun = (run, workflows = checkedWorkflows) =>
  workflows.some((workflow) => workflow.path === run?.path);

// "Last" orders by when a run finished, then by id, so exactly one run wins.
const isFinishedAfter = (left, right) =>
  left.updated_at === right.updated_at
    ? left.id > right.id
    : left.updated_at > right.updated_at;

// runs: every pull_request workflow run on the head. Keeps the latest run of
// each checked workflow (a re-run keeps its id, so the newest id is the latest)
// and reports whether any is still going, which failed and, once all have
// settled, which run finished last. A workflow a path filter left out has no
// run, and a skipped or cancelled run is not a failure. `workflows` is the
// checked list; tests pass several to cover the multi-workflow cases.
export const summarizeRuns = (runs, workflows = checkedWorkflows) => {
  const latest = new Map();

  for (const run of runs) {
    const file = run.path;

    if (!isCheckedRun(run, workflows)) {
      continue;
    }

    const seen = latest.get(file);

    if (!seen || run.id > seen.id) {
      latest.set(file, run);
    }
  }

  if (latest.size === 0) {
    return {
      ciStatus: null,
      ciConclusion: null,
      failedWorkflows: [],
      lastRunId: null,
    };
  }

  const isSettled = latest.values().every((run) => run.status === "completed");

  const failedWorkflows = workflows
    .filter((workflow) => {
      const run = latest.get(workflow.path);

      return (
        run?.status === "completed" && failedConclusions.has(run.conclusion)
      );
    })
    .map((workflow) => workflow.name);

  let last = null;

  for (const run of latest.values()) {
    if (!last || isFinishedAfter(run, last)) {
      last = run;
    }
  }

  return {
    ciStatus: isSettled ? "completed" : "in_progress",
    ciConclusion: failedWorkflows.length > 0 ? "failure" : "success",
    failedWorkflows,
    lastRunId: isSettled ? last.id : null,
  };
};

const globToRegExp = (glob) => {
  let source = "";

  for (let index = 0; index < glob.length; index += 1) {
    const char = glob[index];

    if (char === "*" && glob[index + 1] === "*") {
      // `**/` matches zero or more directories; a trailing `**` matches the rest.
      source += glob[index + 2] === "/" ? "(?:.*/)?" : ".*";
      index += glob[index + 2] === "/" ? 2 : 1;
    } else if (char === "*") {
      source += "[^/]*";
    } else {
      source += RegExp.escape(char);
    }
  }

  return new RegExp(`^${source}$`, "u");
};

const boundaryPatterns = securityBoundary.map(globToRegExp);

export const boundaryFiles = (files) =>
  files.filter((file) =>
    boundaryPatterns.some((pattern) => pattern.test(file))
  );

// Pullfrog names its runs "Review #656 [x]", "Fix CI on #649 [y]" and so on.
export const pullNumberFromTitle = (title) => {
  const match = /#(?<number>\d+)\b/u.exec(title ?? "");

  return match ? Number(match.groups.number) : null;
};

// A Pullfrog run is named after its task, not the workflow, so match its file.
export const isPullfrogRun = (run) =>
  run?.path === ".github/workflows/pullfrog.yml";

export const isPullfrog = (login) => pullfrogLogin.test(login ?? "");

const skip = (reason) => ({
  security: false,
  fix: false,
  needsHuman: false,
  reason,
});

// state: { open, draft, author, sameRepository, labels, ciStatus, ciConclusion,
// failedWorkflows, lastRunId, triggerRunId, pullfrogRunning, openThreads,
// autofixRuns, boundary }. triggerRunId is the check run that started this
// decision, when one did.
export const decide = (state) => {
  if (!state.open) {
    return skip("pull request is closed");
  }

  if (state.draft) {
    return skip("pull request is a draft");
  }

  if (!state.sameRepository) {
    return skip("fork pull requests get no autofix");
  }

  // Pullfrog's console already reviews and fixes the pull requests it opened.
  if (isPullfrog(state.author)) {
    return skip("Pullfrog opened it; the console covers it");
  }

  // When several check workflows finish close together, each one's decision
  // can see them all settled. Only the run that finished last on the head
  // acts, so two check runs never start two fixes for the same head.
  if (
    state.triggerRunId &&
    state.lastRunId &&
    state.triggerRunId !== state.lastRunId
  ) {
    return skip("a later check run on the head decides");
  }

  const isSecurity =
    state.boundary.length > 0 &&
    !state.labels.includes(labels.securityReviewed);

  // Wait until every checked workflow and Pullfrog's own review have settled, so
  // one run fixes everything; whichever finishes last triggers the workflow
  // again.
  const isCiRunning = state.ciStatus !== null && state.ciStatus !== "completed";
  const busy = isCiRunning || state.pullfrogRunning;

  const isCiFailed =
    state.ciStatus === "completed" && state.ciConclusion === "failure";

  const isWork = isCiFailed || state.openThreads > 0;

  if (!isWork || busy) {
    const reason = busy
      ? "CI or a Pullfrog run is still running"
      : "CI passed and no Pullfrog thread is open";

    return { security: isSecurity, fix: false, needsHuman: false, reason };
  }

  if (state.autofixRuns >= maxAutofixRuns) {
    return {
      security: isSecurity,
      fix: false,
      needsHuman: !state.labels.includes(labels.needsHuman),
      reason: `autofix already ran ${state.autofixRuns} times`,
    };
  }

  const parts = [
    isCiFailed &&
      (state.failedWorkflows.length
        ? `CI failed (${state.failedWorkflows.join(", ")})`
        : "CI failed"),
    state.openThreads > 0 && `${state.openThreads} open Pullfrog threads`,
  ];

  return {
    security: isSecurity,
    fix: true,
    needsHuman: false,
    reason: parts.filter(Boolean).join(", "),
  };
};

// A plain-text prompt leaves a headless Pullfrog run unscoped, and Pullfrog then
// refuses to push the pull request's branch ("this run is not scoped to PR #N").
// Wrapping the prompt in Pullfrog's dispatch payload with the pull request as its
// event scopes the run to it. The "unknown" trigger keeps standalone mode and
// starts no review of its own; version 0.1.0 is accepted by every v0.1 action.
export const dispatchPayload = (pr, prompt) =>
  JSON.stringify({
    "~pullfrog": true,
    version: "0.1.0",
    prompt,
    event: { trigger: "unknown", is_pr: true, issue_number: pr },
  });

const gh = (args) =>
  execFileSync("gh", args, {
    encoding: "utf-8",
    maxBuffer: 64 * 1024 * 1024,
  });

const ghJson = (args) => JSON.parse(gh(args));

// `--jq` per page keeps pagination working on gh versions without `--slurp`.
const lines = (endpoint, jq) =>
  gh(["api", "--paginate", endpoint, "--jq", jq]).split("\n").filter(Boolean);

const resolvePullNumber = (repo, run) => {
  if (!run) {
    return null;
  }

  if (isPullfrogRun(run)) {
    return pullNumberFromTitle(run.display_title);
  }

  if (run.event !== "pull_request") {
    return null;
  }

  if (run.pull_requests?.[0]) {
    return run.pull_requests[0].number;
  }

  const [owner] = repo.split("/", 1);

  const open = ghJson([
    "api",
    `repos/${repo}/pulls?state=open&head=${owner}:${run.head_branch}`,
  ]);

  return open[0]?.number ?? null;
};

const threadsQuery = `query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      reviewThreads(first: 100) { nodes { isResolved comments(first: 1) { nodes { author { login } } } } }
    }
  }
}`;

const gatherState = (repo, number, trigger) => {
  const pull = ghJson(["api", `repos/${repo}/pulls/${number}`]);
  const [owner, name] = repo.split("/", 2);

  const runs = lines(
    `repos/${repo}/actions/runs?head_sha=${pull.head.sha}&event=pull_request&per_page=100`,
    ".workflow_runs[] | {id, path, status, conclusion, updated_at} | @json"
  ).map((line) => JSON.parse(line));

  const ci = summarizeRuns(runs);

  const threads = ghJson([
    "api",
    "graphql",
    "-f",
    `query=${threadsQuery}`,
    "-f",
    `owner=${owner}`,
    "-f",
    `name=${name}`,
    "-F",
    `number=${number}`,
  ]).data.repository.pullRequest.reviewThreads.nodes;

  const checks = ghJson([
    "api",
    `repos/${repo}/commits/${pull.head.sha}/check-runs?check_name=pullfrog`,
  ]).check_runs;

  const autofixRuns = lines(
    `repos/${repo}/issues/${number}/events?per_page=100`,
    `.[] | select(.event == "labeled" and .label.name == "${labels.running}") | .id`
  ).length;

  const files = lines(
    `repos/${repo}/pulls/${number}/files?per_page=100`,
    ".[].filename"
  );

  return {
    head: pull.head.sha,
    open: pull.state === "open",
    draft: pull.draft,
    author: pull.user.login,
    sameRepository: pull.head.repo?.full_name === repo,
    labels: pull.labels.map((label) => label.name),
    ...ci,
    // A check run on an older head is never the last one on this head.
    triggerRunId: isCheckedRun(trigger) ? trigger.id : null,
    pullfrogRunning: checks.some((check) => check.status !== "completed"),
    openThreads: threads.filter(
      (thread) =>
        !thread.isResolved &&
        isPullfrog(thread.comments.nodes[0]?.author?.login)
    ).length,
    autofixRuns,
    boundary: boundaryFiles(files),
  };
};

const writeOutputs = (outputs) => {
  const text = Object.entries(outputs)
    .map(([key, value]) => `${key}=${value}`)
    .join("\n");

  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(process.env.GITHUB_OUTPUT, `${text}\n`);
  }

  console.log(text);
};

// `route` reads the triggering event; `state --pr N` re-reads one pull request
// once the per-PR queue reaches it; `recheck --pr N` re-reads it after the
// security review, whose threads the fix run must also address; `payload --pr N`
// wraps $PROMPT so the Pullfrog run is scoped to that pull request.
const main = (argv) => {
  if (argv[0] === "payload") {
    const pr = Number(argv[argv.indexOf("--pr") + 1]);

    if (!pr || !process.env.PROMPT) {
      throw new Error("payload needs --pr N and a PROMPT environment variable");
    }

    writeOutputs({ payload: dispatchPayload(pr, process.env.PROMPT) });

    return;
  }

  const repo = process.env.GITHUB_REPOSITORY;
  const isRoute = argv[0] !== "state" && argv[0] !== "recheck";

  // Only `route` has a triggering run; the later steps re-read the pull
  // request inside its per-PR queue and decide on what they find.
  const trigger = isRoute
    ? JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, "utf-8"))
        .workflow_run
    : null;

  const number = isRoute
    ? resolvePullNumber(repo, trigger)
    : Number(argv[argv.indexOf("--pr") + 1]);

  if (!number) {
    writeOutputs({
      pr: "",
      security: false,
      fix: false,
      needsHuman: false,
      act: false,
      reason: "no pull request",
    });

    return;
  }

  const state = gatherState(repo, number, trigger);
  const decision = decide(state);
  writeOutputs({
    pr: number,
    head: state.head,
    security: argv[0] !== "recheck" && decision.security,
    act: decision.security || decision.fix || decision.needsHuman,
    fix: decision.fix,
    needsHuman: decision.needsHuman,
    boundary: state.boundary.join(" "),
    failed: state.failedWorkflows.join(", "),
    reason: decision.reason,
  });
};

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
) {
  main(process.argv.slice(2));
}
