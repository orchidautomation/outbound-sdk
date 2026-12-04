#!/usr/bin/env node

// The `main-current` commit status (ported from felspar, FSP-723): a pull request's head says whether
// its `validate` ran on the code that merging it now would produce. Branch
// protection does not require up-to-date branches, so two pull requests that are
// each green can break main together. The agent merge gate requires this status
// (agent.yaml merge.requiredChecks) and refuses any failing one.
//
// - pull_request: success only when this event's merge candidate (GITHUB_SHA,
//   the same commit `validate` tests for the same event) was built on the
//   current main tip. Main is read again after posting, so a merge that lands
//   meanwhile turns it back to failure.
// - push to main: failure on the head of every open same-repository pull
//   request into main that does not already contain the new tip, drafts too, so
//   one marked ready again cannot keep an old success. A head whose latest
//   success names this tip or a later main keeps it.
// - verify <number> (run by hand right before the merge gate): exits 0 only
//   when the head's latest status is a success naming the current main tip.
// The push job needs a runner, so for a minute or so after a merge the other pull requests still show their old success; this closes that window.
//
// The fix is always the same: bring the branch up to date with main, which
// triggers a fresh `validate` on the combined code. scripts/update-branch.mjs
// does that unless Pullfrog autofix holds the pull request (autofix:running).
//
// Usage (GitHub Actions): node scripts/main-current.mjs pr | push
// Reads GITHUB_REPOSITORY, GITHUB_SHA, BASE_REF, NUMBER, HEAD_SHA and RUN_URL.
// Usage (before an agent merge): node scripts/main-current.mjs verify <number>
// Reads GITHUB_REPOSITORY (default orchidautomation/outbound-sdk) and BASE_REF (main).

import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

export const statusContext = "main-current";
const short = (sha) => String(sha).slice(0, 12);
const fix = (number) => `Run: node scripts/update-branch.mjs ${number}`;
const validatedPattern = /^validate ran on main (?<sha>\S+)\.$/u;

// The status for a pull request's merge candidate.
export const candidateStatus = ({ number, mergeParent, mainTip }) => {
  if (mergeParent === mainTip) {
    // The full SHA, so verify can compare it with main's tip exactly.
    return {
      state: "success",
      description: `validate ran on main ${mainTip}.`,
    };
  }

  return {
    state: "failure",
    description: `Main moved past the base validate tested (${short(mergeParent)} -> ${short(mainTip)}). ${fix(number)}`,
  };
};

// The status a pull request gets when main moves under it.
export const staleStatus = ({ number, mainTip }) => ({
  state: "failure",
  description: `Main moved to ${short(mainTip)} after validate ran. ${fix(number)}`,
});

// The main SHA a success status says validate ran on, or null for any other status.
export const validatedMain = (status) => {
  const match =
    status?.state === "success" &&
    validatedPattern.exec(status.description ?? "");

  return match ? match.groups.sha : null;
};

// Whether a head's latest main-current status still vouches for main's tip.
export const verifyCurrent = ({ latestStatus, mainTip }) => {
  if (!latestStatus) {
    return { ok: false, reason: "the head has no main-current status yet" };
  }

  if (latestStatus.state !== "success") {
    return {
      ok: false,
      reason: `main-current is ${latestStatus.state}: ${latestStatus.description}`,
    };
  }

  if (validatedMain(latestStatus) !== mainTip) {
    return {
      ok: false,
      reason: `main moved to ${short(mainTip)} after this success; wait for main-current to turn red, then update the branch`,
    };
  }

  return {
    ok: true,
    reason: `validate ran on the current main tip ${short(mainTip)}`,
  };
};

// The open pull requests a push to main makes stale. Forks are never agent-merged.
//
// Each pull is { number, state, draft, base, headSha, headRepository }.
const isTarget = (pull, { repository, base }) =>
  pull.state === "open" &&
  pull.base === base &&
  pull.headRepository === repository;

export const pushTargets = ({ pulls, repository, base }) =>
  pulls.filter((pull) => isTarget(pull, { repository, base }));

// GitHub access, injectable so tests can replay a merge sequence.
export const githubApi = (run = execFileSync) => {
  const call = (args) => run("gh", ["api", ...args], { encoding: "utf-8" });

  const post = (repository, sha, { state, description }, targetUrl) => {
    const fields = [
      `state=${state}`,
      `context=${statusContext}`,
      `description=${description.slice(0, 140)}`,
      ...(targetUrl ? [`target_url=${targetUrl}`] : []),
    ];

    return call([
      "--method",
      "POST",
      `repos/${repository}/statuses/${sha}`,
      ...fields.flatMap((field) => ["-f", field]),
    ]);
  };

  const pullFields =
    "{number, state, draft, base: .base.ref, headSha: .head.sha, headRepository: .head.repo.full_name}";

  return {
    mainTip: (repository, base) =>
      call([
        `repos/${repository}/git/ref/heads/${base}`,
        "--jq",
        ".object.sha",
      ]).trim(),
    mergeParent: (repository, sha) =>
      call([
        `repos/${repository}/commits/${sha}`,
        "--jq",
        ".parents[0].sha",
      ]).trim(),
    openPulls: (repository, base) => {
      const listing = call([
        "--paginate",
        `repos/${repository}/pulls?state=open&base=${base}&per_page=100`,
        "--jq",
        `.[] | ${pullFields}`,
      ]);

      return listing
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line));
    },
    // True when head already contains tip, so its merge candidate is current.
    contains: (repository, tip, head) => {
      const comparison = call([
        `repos/${repository}/compare/${tip}...${head}`,
        "--jq",
        ".status",
      ]);

      return ["ahead", "identical"].includes(comparison.trim());
    },
    post,
    pullHead: (repository, number) =>
      call([`repos/${repository}/pulls/${number}`, "--jq", ".head.sha"]).trim(),
    // GitHub lists a commit's statuses newest first.
    latestStatus: (repository, sha) => {
      const latest = call([
        `repos/${repository}/commits/${sha}/statuses`,
        "--jq",
        `[.[] | select(.context == "${statusContext}") | {state, description}][0]`,
      ]).trim();

      return latest && latest !== "null" ? JSON.parse(latest) : null;
    },
  };
};

export const onPullRequest = (
  api,
  { repository, base, number, headSha, candidateSha, runUrl }
) => {
  const mergeParent = api.mergeParent(repository, candidateSha);

  const status = candidateStatus({
    number,
    mergeParent,
    mainTip: api.mainTip(repository, base),
  });

  api.post(repository, headSha, status, runUrl);

  if (status.state !== "success") {
    return status;
  }

  // A merge between the read and the post would leave a stale success behind.
  const after = api.mainTip(repository, base);

  if (after === mergeParent) {
    return status;
  }

  const stale = staleStatus({ number, mainTip: after });
  api.post(repository, headSha, stale, runUrl);

  return stale;
};

// A compare that errors counts as not containing the tip.
const containsTip = (api, { repository, mainTip, head }) => {
  try {
    return api.contains(repository, mainTip, head);
  } catch {
    return false;
  }
};

// Whether the head's latest success already names mainTip or a later main, as when the pull request was validated on that main before this push job ran. A lookup that errors counts as not current.
const alreadyCurrent = (api, { repository, mainTip, head }) => {
  let validated;

  try {
    validated = validatedMain(api.latestStatus(repository, head));
  } catch {
    return false;
  }

  return Boolean(
    validated &&
    (validated === mainTip ||
      containsTip(api, { repository, mainTip, head: validated }))
  );
};

// Fails closed: a lookup that errors still marks the pull request stale, and
// one failed post does not stop the rest; the run then fails and lists them.
export const onPush = (api, { repository, base, mainTip, runUrl }) => {
  const marked = [];
  const failed = [];

  const targets = pushTargets({
    pulls: api.openPulls(repository, base),
    repository,
    base,
  });

  for (const pull of targets) {
    const head = pull.headSha;

    if (
      containsTip(api, { repository, mainTip, head }) ||
      alreadyCurrent(api, { repository, mainTip, head })
    ) {
      continue;
    }

    try {
      api.post(
        repository,
        pull.headSha,
        staleStatus({ number: pull.number, mainTip }),
        runUrl
      );
      marked.push(pull.number);
    } catch (error) {
      failed.push(`#${pull.number}: ${error.message}`);
    }
  }

  return { marked, failed };
};

const required = (name) => {
  const value = process.env[name];

  if (!value) {
    throw new Error(`${name} is not set`);
  }

  return value;
};

const main = (mode) => {
  const api = githubApi();
  const repository = required("GITHUB_REPOSITORY");
  const base = required("BASE_REF");
  const runUrl = process.env.RUN_URL;

  if (mode === "pr") {
    const status = onPullRequest(api, {
      repository,
      base,
      number: required("NUMBER"),
      headSha: required("HEAD_SHA"),
      candidateSha: required("GITHUB_SHA"),
      runUrl,
    });

    console.log(`${statusContext}: ${status.state} - ${status.description}`);

    return;
  }

  if (mode === "push") {
    const { marked, failed } = onPush(api, {
      repository,
      base,
      mainTip: required("GITHUB_SHA"),
      runUrl,
    });

    const numbers = marked.map((number) => `#${number}`).join(", ");
    console.log(
      marked.length
        ? `${statusContext}: marked stale ${numbers}`
        : `${statusContext}: no open pull request needed marking`
    );

    if (failed.length > 0) {
      throw new Error(`could not mark ${failed.join("; ")}`);
    }

    return;
  }

  throw new Error("usage: main-current.mjs pr | push | verify <number>");
};

const verify = (number) => {
  if (!/^\d+$/u.test(number ?? "")) {
    throw new Error("usage: main-current.mjs verify <number>");
  }

  const api = githubApi();

  const repository =
    process.env.GITHUB_REPOSITORY || "orchidautomation/outbound-sdk";

  const base = process.env.BASE_REF || "main";
  const head = api.pullHead(repository, number);

  const result = verifyCurrent({
    latestStatus: api.latestStatus(repository, head),
    mainTip: api.mainTip(repository, base),
  });

  console.log(
    `${statusContext} #${number} at ${short(head)}: ${result.reason}`
  );
  process.exitCode = result.ok ? 0 : 1;
};

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  if (process.argv[2] === "verify") {
    verify(process.argv[3]);
  } else {
    main(process.argv[2]);
  }
}
