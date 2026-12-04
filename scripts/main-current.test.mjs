import assert from "node:assert/strict";
import { test } from "node:test";

import {
  candidateStatus,
  verifyCurrent,
  githubApi,
  onPullRequest,
  onPush,
  pushTargets,
  staleStatus,
  statusContext,
} from "./main-current.mjs";

const repository = "orchidautomation/outbound-sdk";
const base = "main";
const sha = (label) => label.padEnd(40, "0");

// An in-memory GitHub: main's tip, each merge candidate's first parent, the
// commits each pull request head contains, and every status posted.
const fakeGithub = ({ tip, pulls = [] }) => {
  const state = {
    tip,
    parents: new Map(),
    contains: new Map(),
    statuses: [],
    pulls,
  };

  // A scripted sequence of tips, for main moving between two reads.
  let tips = [];

  return {
    state,
    queueTips: (...next) => {
      tips = [...tips, ...next];
    },
    mainTip: () => {
      const [next, ...rest] = tips;
      tips = rest;

      return next ?? state.tip;
    },
    mergeParent: (_repo, candidate) => state.parents.get(candidate),
    openPulls: () => state.pulls,
    contains: (_repo, mainTip, head) =>
      (state.contains.get(head) ?? []).includes(mainTip),
    post: (_repo, head, status) => {
      state.statuses.push({ head, ...status });
    },
    latestStatus: (_repo, head) => {
      const found = state.statuses.findLast((status) => status.head === head);

      return found
        ? { state: found.state, description: found.description }
        : null;
    },
  };
};

const latest = (github, head) =>
  github.state.statuses.findLast((status) => status.head === head);

const pull = (number, head, overrides = {}) => ({
  number,
  state: "open",
  draft: false,
  base,
  headSha: head,
  headRepository: repository,
  ...overrides,
});

test("a merge candidate built on the current main tip is current", () => {
  assert.deepEqual(
    candidateStatus({ number: 7, mergeParent: sha("a"), mainTip: sha("a") }),
    {
      state: "success",
      description: `validate ran on main ${sha("a")}.`,
    }
  );
});

test("a merge candidate built on an older main fails and names the fix", () => {
  const status = candidateStatus({
    number: 7,
    mergeParent: sha("a"),
    mainTip: sha("b"),
  });

  assert.equal(status.state, "failure");
  assert.match(status.description, /Run: node scripts\/update-branch\.mjs 7$/u);
  assert.ok(status.description.length <= 140);
});

test("a push marks open same-repository pull requests into main, drafts included", () => {
  const pulls = [
    pull(1, sha("1")),
    pull(2, sha("2"), { draft: true }),
    pull(3, sha("3"), { headRepository: "someone/fork" }),
    pull(4, sha("4"), { base: "release" }),
    pull(5, sha("5"), { state: "closed" }),
  ];

  assert.deepEqual(
    pushTargets({ pulls, repository, base }).map(({ number }) => number),
    [1, 2]
  );
});

test("a push skips a pull request whose head already contains the new tip", () => {
  const github = fakeGithub({
    tip: sha("m1"),
    pulls: [pull(1, sha("1")), pull(2, sha("2"))],
  });

  github.state.contains.set(sha("2"), [sha("m1")]);
  assert.deepEqual(
    onPush(github, { repository, base, mainTip: sha("m1") }).marked,
    [1]
  );
  assert.equal(latest(github, sha("1")).state, "failure");
  assert.equal(latest(github, sha("2")), undefined);
});

test("a push leaves green a pull request validated on that tip or a later main before the job ran", () => {
  const m1 = sha("m1");
  const m2 = sha("m2");

  const github = fakeGithub({
    tip: m2,
    pulls: [pull(1, sha("1")), pull(2, sha("2")), pull(3, sha("3"))],
  });

  // #1 was validated on m1 and #2 on m2 before the slow push job for m1 ran.
  github.state.parents.set(sha("c1"), m1);
  github.state.parents.set(sha("c2"), m2);
  github.queueTips(m1, m1);
  onPullRequest(github, {
    repository,
    base,
    number: 1,
    headSha: sha("1"),
    candidateSha: sha("c1"),
  });
  onPullRequest(github, {
    repository,
    base,
    number: 2,
    headSha: sha("2"),
    candidateSha: sha("c2"),
  });
  github.state.contains.set(m2, [m1]);
  // #3 holds an old success on m0, which m1 makes stale.
  github.post(
    repository,
    sha("3"),
    candidateStatus({ mergeParent: sha("m0"), mainTip: sha("m0") })
  );
  assert.deepEqual(
    onPush(github, { repository, base, mainTip: m1 }).marked,
    [3]
  );
  assert.equal(latest(github, sha("1")).state, "success");
  assert.equal(latest(github, sha("2")).state, "success");
  // A status lookup that errors still marks.
  github.latestStatus = () => {
    throw new Error("502");
  };

  assert.deepEqual(
    onPush(github, { repository, base, mainTip: m1 }).marked,
    [1, 2, 3]
  );
});

test("a merge landing between the read and the post turns a success back to failure", () => {
  const github = fakeGithub({ tip: sha("m0") });
  github.state.parents.set(sha("c"), sha("m0"));
  github.queueTips(sha("m0"), sha("m1"));

  const status = onPullRequest(github, {
    repository,
    base,
    number: 9,
    headSha: sha("h"),
    candidateSha: sha("c"),
  });

  assert.equal(status.state, "failure");
  assert.deepEqual(
    github.state.statuses.map(({ state }) => state),
    ["success", "failure"]
  );
  assert.equal(
    latest(github, sha("h")).description,
    staleStatus({ number: 9, mainTip: sha("m1") }).description
  );
});

// The failure this status exists for, first seen in felspar (FSP-723): #804 and
// #803 were each green against the same main and merged eighteen seconds
// apart, leaving main broken. Replayed here, #803 is failing main-current
// before it can merge, and current again once updated.
test("replay of #804 then #803: the second pull request is stale before it merges", () => {
  const m0 = sha("b4eeba54d");
  const github = fakeGithub({ tip: m0 });

  const pr804 = {
    number: 804,
    headSha: sha("9229d148f"),
    candidateSha: sha("c804"),
  };

  const pr803 = {
    number: 803,
    headSha: sha("d798566a1"),
    candidateSha: sha("c803"),
  };

  github.state.parents.set(pr804.candidateSha, m0);
  github.state.parents.set(pr803.candidateSha, m0);

  assert.equal(
    onPullRequest(github, { repository, base, ...pr804 }).state,
    "success"
  );
  assert.equal(
    onPullRequest(github, { repository, base, ...pr803 }).state,
    "success"
  );

  // #804 merges: main moves, and the push marks #803.
  const m1 = sha("88863df22");
  github.state.tip = m1;
  github.state.pulls = [pull(803, pr803.headSha)];
  assert.deepEqual(
    onPush(github, { repository, base, mainTip: m1 }).marked,
    [803]
  );
  const blocked = latest(github, pr803.headSha);
  assert.equal(blocked.state, "failure");
  assert.match(blocked.description, /node scripts\/update-branch\.mjs 803/u);

  // Updating the branch makes a new head and a candidate built on m1.
  const updated = {
    number: 803,
    headSha: sha("e803"),
    candidateSha: sha("c803b"),
  };

  github.state.parents.set(updated.candidateSha, m1);
  assert.equal(
    onPullRequest(github, { repository, base, ...updated }).state,
    "success"
  );
});

test("the GitHub adapter posts the main-current context with a bounded description", () => {
  const calls = [];

  const api = githubApi((command, args) => {
    calls.push([command, ...args]);

    return "";
  });

  api.post(
    repository,
    sha("h"),
    { state: "failure", description: "x".repeat(200) },
    "https://run"
  );
  const [call] = calls;
  assert.deepEqual(call.slice(0, 5), [
    "gh",
    "api",
    "--method",
    "POST",
    `repos/${repository}/statuses/${sha("h")}`,
  ]);
  assert.ok(call.includes(`context=${statusContext}`));
  assert.ok(call.includes(`description=${"x".repeat(140)}`));
  assert.ok(call.includes("target_url=https://run"));
});

test("the GitHub adapter reads open pull requests as one object per line", () => {
  const api = githubApi(
    () =>
      '{"number":1,"state":"open","draft":false,"base":"main","headSha":"a","headRepository":"r"}\n{"number":2}\n'
  );

  assert.deepEqual(
    api.openPulls(repository, base).map(({ number }) => number),
    [1, 2]
  );
});

test("a push fails closed: a compare error still marks, and a failed post does not stop the rest", () => {
  const github = fakeGithub({
    tip: sha("m1"),
    pulls: [pull(1, sha("1")), pull(2, sha("2")), pull(3, sha("3"))],
  });

  github.contains = (_repo, _tip, head) => {
    if (head === sha("1")) {
      throw new Error("502");
    }

    return false;
  };

  const { post } = github;
  github.post = (repo, head, status) => {
    if (head === sha("2")) {
      throw new Error("secondary rate limit");
    }

    post(repo, head, status);
  };

  const result = onPush(github, { repository, base, mainTip: sha("m1") });
  assert.deepEqual(result.marked, [1, 3]);
  assert.deepEqual(result.failed, ["#2: secondary rate limit"]);
});

test("verify passes only for a success naming the current main tip", () => {
  const fresh = candidateStatus({
    number: 5,
    mergeParent: sha("m1"),
    mainTip: sha("m1"),
  });

  assert.equal(
    verifyCurrent({ latestStatus: fresh, mainTip: sha("m1") }).ok,
    true
  );

  // The push job has not run yet: the old success names m0, main is at m1.
  const old = candidateStatus({
    number: 5,
    mergeParent: sha("m0"),
    mainTip: sha("m0"),
  });

  const raced = verifyCurrent({ latestStatus: old, mainTip: sha("m1") });
  assert.equal(raced.ok, false);
  assert.match(raced.reason, /main moved to m10000000000/u);
  assert.equal(
    verifyCurrent({ latestStatus: null, mainTip: sha("m1") }).ok,
    false
  );
  const stale = staleStatus({ number: 5, mainTip: sha("m1") });
  assert.equal(
    verifyCurrent({ latestStatus: stale, mainTip: sha("m1") }).ok,
    false
  );
});
