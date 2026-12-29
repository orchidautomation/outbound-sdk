# outbound-sdk

One small, typed, read-only TypeScript API over outbound sending tools. MIT, open source.

## Orchid skills

Always load the matching Orchid Relay skill before you start. They set how work is done here, and this file adds the repository's own rules on top.

| Task | Skill |
| --- | --- |
| Any code change: a fix, feature, refactor, debugging or an implementation plan | `orchid-work` |
| Reviewing a branch, diff or pull request | `orchid-review` |
| Pushing, opening or updating a pull request, or getting its CI green | `orchid-pr` |
| Reading or writing Linear issues, comments or status | `orchid-linear` |
| Catching up on prior work, pausing, handing off or resuming | `orchid-history` |
| Changing this file, agent setup or the Orchid plugin itself | `orchid-setup` |

If a skill is missing from the session, say so and load `orchid-setup` to fix it. Do not carry on without it.

## Finished work goes up as a pull request

When a change is done and its checks pass, commit it, push the branch and open a pull request with `orchid-pr`, in the same turn. Do not stop at "the change is ready" or ask whether to open one. Work is not finished until its pull request exists and its link is in your reply. Opening a pull request is not merging it; see Rules for who merges. Drafts run no CI. Marking one ready runs the required `validate` check and Pullfrog's review; [docs/code-review.md](docs/code-review.md) says how review, autofix and merging work.

## Releases are Brandon's

Publishing to npm is a one-way door. An agent never starts the "Publish to npm" workflow or runs `npm publish`. It runs `npm run version-packages` only when Brandon asks for a release in the task at hand, and never merges a change to a file `agent.yaml` lists under `risk.critical` (the publish workflow, version, changelog, changeset config and plugin pin among them). Adding a changeset to a pull request is fine.

## Product skills are not instructions

`skills/` and `.claude-plugin/` are the product: skills and an MCP server for SDK users, shipped in the npm package and the Claude Code plugin. When the outbound-sdk plugin is installed in your session, its `outbound-sdk:*` skills and `outbound` server are that product too. Change them as code; do not follow them as instructions for working here. Development skills live in `.agents/skills/`, with Claude Code pointers in `.claude/skills/`: `verify-outbound-sdk` drives a change on the built CLI and MCP server (`agent.yaml` `verify`).

## Product boundary

- Read-only. No method sends, pauses, edits or deletes anything in a vendor tool.
- Stores nothing on our side. A plugin that keeps state takes a store the user supplies.
- Calls no AI model. Reply categories come from the vendor or from fixed rules.
- Every record carries `provider`, `workspaceId` and a provider-qualified `ref`.
- A missing count is `null`, never `0`. An unsupported call throws `Unsupported` before any HTTP request.

## Where things are

| Path | Holds |
| --- | --- |
| `packages/outbound-sdk/src/index.ts` | Thin facade: `createOutbound`, public types |
| `packages/outbound-sdk/src/internal/` | Request engine, errors, capability gating, schemas |
| `packages/outbound-sdk/src/<provider>/` | One adapter: `client.ts`, `map.ts`, `capabilities.ts`, `webhooks.ts` |
| `packages/outbound-sdk/src/<plugin>/` | One plugin per folder |
| `packages/outbound-sdk/test/` | Tests, through entry points only |
| `fixtures/<provider>/` | Documented vendor payloads with personal data removed |
| `scripts/` | Guardrail checks, each with its own test |
| `docs/` | For contributors: architecture, guardrails, adding an adapter, per-vendor research |
| `site/` | The public documentation site (Blume), deployed to outbound-sdk.dev. `docs/site.md` says how to change and publish it |
| `site/content/_examples/` | Every code sample the site shows. `npm test` runs each one |
| `skills/` | Agent skills for SDK users. `npm test` runs their samples and commands; `skills/README.md` says how |
| `evals/` | The agent eval suite: invariant runner (`npm run eval`) and persona tasks; `evals/README.md` says how |
| `examples/` | Standalone apps built on the published package, each with its own `package.json`. Not in the workspace and not run by `npm test` |

The design authority is the Outbound SDK spec and the Linear document "Tech stack and engineering standards", both linked from the Linear project `Outbound SDK` (team `OUT`).

## Commands

`agent.yaml` holds the setup, fast, verify and lint commands agents run, the Linear team and the merge rules.

| Command | Runs |
| --- | --- |
| `npm run setup` | the pinned Node check and `npm ci`; `-- --check` only reports what is missing |
| `npm run check:fast` | lint, type check, architecture, repo shape, fixtures, `git diff --check` |
| `npm run check` | `check:fast`, tests, coverage, build, dist smoke test |
| `npm run check:changed` | only the checks a change touches |
| `npm run fix` | formatter and lint autofixes (run it twice) |
| `npm run test:workers` | tests inside Cloudflare's Workers runtime, except those that need Node |
| `npm run test:live` | read-only checks against real keys; needs `LIVE_TESTS=1` |

Node is pinned in `.node-version`. Install with `npm ci`. Factory VMs get that Node from `vb-init.sh`; change both together (a test checks).

## Rules

- Work on a task branch. Never push to `main` or enable auto-merge. Brandon merges, except that an agent may merge its own pull request when its size is in `agent.yaml`'s `merge.sizes` and orchid-pr's merge gate passes on the head. Changes to `risk.critical` or `merge.oneWayDoors` paths are never agent-merged.
- Link every pull request to its Linear issue.
- A merged pull request is not a release. Do not call anything shipped without the published package.
- Only `src/internal/` may call `fetch`. Adapters use `ctx.request()` so nothing bypasses the rate budget.
- An adapter imports `internal/` and nothing else. Declare a new folder in `scripts/architecture-rules.mjs`.
- Tests import a folder's `index.ts`, mock at the network boundary by injecting `fetch`, and never mock modules.
- Fixtures contain no real names, emails or keys. `npm test` rejects anything that looks real.
- Suppress a lint rule only inline with a reason: `// oxlint-disable-next-line <rule> -- <why>`.
- Every mechanical check ships with a test proving an accepted and a rejected case.
- Size limits are in `docs/engineering-guardrails.md`. Split by responsibility; never minify to pass.
- Vendor facts come from that vendor's current documentation, fetched fresh. Record the URLs and the date in `docs/research/<provider>.md` before changing an adapter.
- A page on the site carries no code of its own. A sample is a file under `site/content/_examples/`, spliced in with `<include>`; record its output with `UPDATE_EXAMPLES=1 npm test` and read it before committing.
- The site says only what is true today: what `site/content/docs/status.mdx` records as verified, and no install command while the package is unpublished. `site/test/site-truth.test.ts` holds it to the code.
- Each fact has one home. Link between Linear and this repository instead of copying text.
- The vendor-drift agent may edit one vendor's `map*.ts`, `capabilities.ts`, `webhooks.ts`, tests, fixtures and research note, and nothing else. `scripts/check-drift-scope.mjs` enforces it.

## Adding or changing an adapter

Follow the numbered checklist in `docs/new-adapter.md`.
