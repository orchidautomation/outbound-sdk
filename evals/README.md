# Agent eval suite

Checks the failures the 0.12.0 user tests found: wrong answers on default inputs, broken hand-offs between tools, and a "0" that means "didn't check". It lives outside the published package (`packages/outbound-sdk` ships `dist` only), and the SDK itself still calls no AI model: layer 2 is a test client that drives the MCP server through a model CLI already on the machine.

The spec is section 3 of the sharp-edges plan for OUT-145; this suite is OUT-170.

## Two layers

1. **Invariants** (`evals/run.ts`, deterministic, no model). 32 cases drive `outbound mcp --provider all` over stdio, the CLI and the SDK with fixed inputs, and assert an invariant on the raw output. Each case passes, fails or skips with a reason in counts and tool names. A failing case linked to a P1 issue makes the run **red** (exit 1), except an exact offline failure listed below, which is shown as **known**. Live runs never classify a failure as known. The cases also record ground truth for layer 2, such as the replies owed, the block-list violations with caps raised, or the campaigns running out of leads this week.
2. **Persona tasks** (`evals/agent/run.ts`). A model gets only the default MCP server and one persona prompt per task (7 tasks), and must end with a fixed JSON block. Each task is scored against the truth of the newest live layer-1 run at the same commit (or the one run `--truth` names, for a before-and-after) on correctness, forbidden claims (a definite answer such as `complete: true` or a count of 0 where the source said `complete: false`) and path quality: dead-end calls (`Unsupported`, `Invalid`, a JSON-RPC error, a tool not in tools/list), tool calls, vendor requests and wall time. A task scores 0-3 (correct, no forbidden claim, no dead end), or 0-2 when its correctness is unscored, and each persona gets its points over the points possible, scaled to 3. Forbidden claims are decided by fixed rules only; no model judge runs yet. Task 2 (client-call prep) covers the whole workspace rather than one tag, so its truth comes from the same `client_report` call as case 9 and costs no second report. A task is left unscored ("no truth") rather than scored against a guess: when its case has no truth at that commit, when the report did not check every campaign (tasks 2 and 4), when a tool has no workspace totals (task 5), or when no link between an email and a LinkedIn person was observed and the tools carry a shared identifier type (task 7). Task 3 is still scored over an incomplete check, because its truth is then a lower bound: at least the violations found, with `complete: false`.

## Commands

| Command | Runs |
| --- | --- |
| `npm run eval` | Layer 1 offline: fixtures replayed through injected fetch, on a virtual clock fixed at 2026-11-18 12:00 UTC. About a second, no network, no keys. |
| `LIVE_TESTS=1 npm run eval` | Layer 1 live against every provider whose key is set, read-only. Writes `~/outbound-evals/<stamp>.invariants.{json,md}`. |
| `npm run eval:agent` | Layer 2 live with `claude -p` (model `sonnet` unless `--model` names another). Writes `~/outbound-evals/<stamp>.agent.{json,md}`. Run layer 1 live first on the same checkout: tasks are scored on the newest run at that commit from the last 24 hours, or on the one run `--truth <file>` names. |
| `evals/nightly.sh` | Both layers live, then the two summaries as one comment on OUT-145. `EVAL_POST=0` skips the comment. |
| `npm test` | Includes `evals/test/`: every judge with an accepted and a rejected case, and the whole offline suite held to `evals/offline-expected.json`. |

Flags: `--cases 1,4,9` and `--tasks 1,4` pick cases or tasks; `--max-requests N` sets the run's vendor request budget (default 4,000); `--out <dir>` writes results elsewhere; `--checkout <path>` runs another worktree's CLI and MCP server, and `--truth <file>` scores layer 2 on one named layer-1 run (see below).

When a fix or a regression changes an offline verdict, `npm test` fails on `offline-expected.json`. Record the new verdicts with `UPDATE_EVALS=1 npm test` and read the diff before committing. Offline verdicts reflect the fixtures as much as the code. Cases 3-5 skip because no fixture conversation is dropped; the known failures below stay visible and exact-matched so a changed symptom becomes a normal failure.

### Known offline failures

These cases are reported as `known` only when both their linked issue and their exact failure detail match. The P1 case remains a failure on live runs.

| Case | Observed offline failure | Why it is known offline | Issue |
| --- | --- | --- | --- |
| 7 · reply_samples → thread_context | `3 of 5 leads with a reply read with no messages in thread_context` | The offline reply fixtures include lead refs that currently resolve to empty threads; OUT-149 tracks reply and thread reference handling. | [OUT-149](https://linear.app/orchid-automation/issue/OUT-149/make-instantly-reply-leadref-join-to-leadref-and-stop-thread-context) |
| 27 · daily stats | `10 provider-day counts where campaign rows do not add up to the workspace row` | The offline campaign and sender day fixtures do not form one coherent workspace with the aggregate rows. This limitation is tracked here; the invariant remains enabled. | [OUT-251](https://linear.app/orchid-automation/issue/OUT-251/make-the-offline-eval-suite-green-on-main-or-record-its-expected) |
| 28 · missing days | `instantly, heyreach return fewer than 14 day rows and nothing says whether a missing day is 0 or unreported` | The offline stats fixtures omit provider-day rows without saying whether an absent day means zero or unreported; OUT-167 tracks dense daily rows and missing-day semantics. | [OUT-167](https://linear.app/orchid-automation/issue/OUT-167/give-warehouse-loads-a-stable-schema-published-ddl-null-optional) |

## Guard rails

- **Read-only by construction.** The SDK has only read methods, and the suite calls nothing else.
- **One run at a time.** Live layer 1, layer 2 and `nightly.sh` share a lock in `~/outbound-evals/.lock` and exit 75 while another run holds it. Concurrent runs on Instantly's email lane slow every call.
- **A request budget per run.** Every MCP, CLI and SDK read spends from one budget. Once it is spent, the remaining cases skip with that reason. The cheap P1 cases run first. The first live run spent about 3,800 requests over 32 cases in 12 minutes, of which about 1,300 went to case 6 (every tool at its defaults) and 800 and 560 to the two capped safety checks.
- **Nothing stored on our side.** Results stay on the machine that ran them. The markdown summary, which is the only thing posted, is refused before writing or posting if it matches an email address, a LinkedIn or other URL, a redact token or a vendor id (`evals/report.ts`). The JSON keeps counts and campaign refs, never a person.
- **Default configuration.** Live, the server is exactly `outbound mcp --provider all`: redact on, no key, a 50 s time budget. Cases 21 and 22 read with `--no-redact` because the person tools need real identifiers, and they keep only counts. Offline, each call gets a 3,600 s budget on the virtual clock so the fixtures are read in full. Case 19 sets its own 60 s budget.

## Before and after a branch (OUT-168, OUT-180)

To compare a branch with main, run both sides from one checkout that has this folder, and score both sides' agent passes against **one** layer-1 truth. Workspaces change by the hour, so two truth runs half an hour apart can disagree on a task the branch never touches, and that drift would read as a regression.

```sh
# 1. Layer 1 on each side, back to back: the invariant verdicts for each side.
LIVE_TESTS=1 npm run eval -- --checkout ../main-worktree
LIVE_TESTS=1 npm run eval -- --checkout ../branch-worktree
# 2. Pick one of those two runs as the truth (see below), then alternate the agent passes.
TRUTH=~/outbound-evals/<stamp>.invariants.json
for pass in 1 2 3; do
  npm run eval:agent -- --checkout ../main-worktree --truth "$TRUTH"
  npm run eval:agent -- --checkout ../branch-worktree --truth "$TRUTH"
done
```

Which run is the truth:

- **Main's, by default.** Truth is a fact about the workspace (the campaigns running out of leads, the violations found with caps raised), and main is the reference.
- **The branch's, when the branch changes how a case measures its truth**: the tool the case reads, or the case itself. Case 1's `owed` comes from `dropped_replies`, so a branch that lets it check more conversations records a better lower bound than main can. Say in the PR which run you picked and why.
- Never each side's own run. That is what `truthFor` does without `--truth` (the newest live run at the checkout's commit), which is fine for one side alone and wrong for a comparison.

`--truth` refuses a file that is not a live layer-1 run, is older than 24 hours or recorded no truth, and exits with the reason before any pass starts, rather than leave every task unscored without saying so. The agent summary names the truth's commit when it differs from the side's own.

With one truth, a task whose tools the branch does not change scores the same on both sides whenever the agents' answers match. A difference left there is the agents', not the workspace's.

`--checkout` points the live server and CLI at `<path>/packages/outbound-sdk/src/cli/bin.ts`. The cases and tasks stay this checkout's, so both sides are measured by the same suite.

## Scheduling on Brandon's Mac (not installed)

`evals/launchd/dev.outbound-sdk.evals.plist` runs `evals/nightly.sh` at 03:00 on the Mac's clock (America/New_York). `nightly.sh` runs under `zsh -i`, so it reads `INSTANTLY_API_KEY`, `HEYREACH_API_KEY` and `LINEAR_API_KEY` from `~/.zshrc` and never prints them. To install it, from this checkout:

```sh
sed "s#REPO#$(pwd)#g" evals/launchd/dev.outbound-sdk.evals.plist > ~/Library/LaunchAgents/dev.outbound-sdk.evals.plist
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/dev.outbound-sdk.evals.plist
launchctl kickstart gui/$(id -u)/dev.outbound-sdk.evals   # optional: run once now
```

The run logs to `/tmp/outbound-evals.log`. To remove it: `launchctl bootout gui/$(id -u)/dev.outbound-sdk.evals`, then delete the plist. launchd runs a missed job when the Mac wakes, but not when it was off or offline at 03:00.

Use a checkout that stays on `main` and is updated before each run (for example `git -C <checkout> pull --ff-only` at the top of a wrapper). A task branch would evaluate whatever it has checked out.

## Before each publish

Run `EVAL_POST=0 evals/nightly.sh` on the release commit and read both summaries. A red layer 1 blocks the release until each failing P1 case is fixed or explicitly accepted. Then post the summaries to the release issue with `node evals/post.ts --issue OUT-<n> <files>`.

## Layout

| Path | Holds |
| --- | --- |
| `run.ts`, `suite.ts` | Layer 1 entry point and case order |
| `cases/` | The 32 cases, each with an exported pure judge |
| `context.ts`, `session.ts`, `transport.ts`, `clock.ts` | The MCP client, the CLI and SDK surfaces, offline fixtures and the virtual clock |
| `agent/` | Layer 2: tasks and scoring, the runner, and a logging MCP proxy that records each call's name, code, cost and completeness, never its content |
| `report.ts`, `post.ts`, `lock.ts` | Summaries and the personal-data guard, the Linear comment, the run lock |
| `launchd/`, `nightly.sh` | The schedule |
