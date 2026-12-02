# Agent skills for outbound-sdk

Skills that teach a coding agent to use outbound-sdk well. Each folder is one skill in the [Agent Skills](https://agentskills.io) format: a `SKILL.md` with `name` and `description` frontmatter, plus the files it links to.

Start with `outbound-sdk`: it says what the SDK can do and which skill fits the request.

| Skill | For |
| --- | --- |
| [`outbound-sdk`](outbound-sdk/SKILL.md) | The guide: what the SDK does and does not do, checking it is set up, and routing a request to the skill below that fits |
| [`outbound-sdk-answering`](outbound-sdk-answering/SKILL.md) | Answering campaign, sender and deliverability questions through the tools and insights, and reporting the numbers honestly. The question map gives every tool's MCP and code name |
| [`outbound-sdk-setup`](outbound-sdk-setup/SKILL.md) | Installing the SDK, choosing an adapter and key, and connecting `outbound mcp` or a server of your own to an agent client |
| [`outbound-sdk-plugin`](outbound-sdk-plugin/SKILL.md) | Writing and testing a plugin, and where adding an adapter is documented |

Job skills, one per piece of work an operator does:

| Skill | The job | Who |
| --- | --- | --- |
| [`outbound-sdk-triage`](outbound-sdk-triage/SKILL.md) | What needs a person today: replies owed, broken senders, bounces, campaigns out of leads, odd days | Agency ops lead, founder |
| [`outbound-sdk-client-report`](outbound-sdk-client-report/SKILL.md) | The weekly or monthly report, per client or side by side, ready for Slack or email | Account manager, agency owner |
| [`outbound-sdk-deliverability`](outbound-sdk-deliverability/SKILL.md) | Senders, DNS, warmup, domains and bounces, and what to fix where | Ops, deliverability |
| [`outbound-sdk-campaign-diagnosis`](outbound-sdk-campaign-diagnosis/SKILL.md) | Why one campaign is flat, which step or variant wins, and whether an A/B result is real | SDR manager, copywriter |
| [`outbound-sdk-prelaunch`](outbound-sdk-prelaunch/SKILL.md) | A go/no-go check before a campaign launches, resumes or scales | Ops lead |
| [`outbound-sdk-replies`](outbound-sdk-replies/SKILL.md) | Replies owed, who to call, a thread before following up, one person or company across tools | SDR, founder |
| [`outbound-sdk-capacity`](outbound-sdk-capacity/SKILL.md) | Lead runway, the reply forecast, sender capacity, and how many leads or mailboxes to add | Ops lead |
| [`outbound-sdk-export`](outbound-sdk-export/SKILL.md) | JSON Lines, cursors, DuckDB and warehouse loads, scheduled syncs | Data engineer |
| [`outbound-sdk-build`](outbound-sdk-build/SKILL.md) | Tools inside the user's own agent, a scheduled digest, alerts, many clients, production plugins | Developer |

The job skills pre-approve the read-only CLI (`allowed-tools: Bash(npx outbound-sdk *), Bash(outbound *)`) in clients that read that field. Every command the CLI has only reads.

## Claude Code plugin

In Claude Code, the skills and the `outbound` MCP server install together as one plugin, from this repository's marketplace:

```sh
claude plugin marketplace add orchidautomation/outbound-sdk
claude plugin install outbound-sdk@outbound-sdk
```

Start a new session, or run `/reload-plugins`. The skills are then listed as `outbound-sdk:<skill>`, for example `outbound-sdk:outbound-sdk-triage`, and `/mcp` shows the `outbound` server. Remove it with `claude plugin uninstall outbound-sdk@outbound-sdk`.

The server runs `npx -y outbound-sdk@<version> mcp`, at the plugin's own version, so the skills match the SDK they call. It is the plain `outbound mcp`, with redact on.

Each key is read from your shell first, under the usual name, such as `INSTANTLY_API_KEY`. A key not set there comes from the plugin's settings: run `/plugin configure outbound-sdk@outbound-sdk` in Claude Code. The API keys are stored in Claude Code's secure storage. To try it without keys, set the Provider setting (or `OUTBOUND_SDK_PROVIDER`) to `memory`. With no key and no provider, the server stops at start, as `outbound mcp` does, and `/mcp` shows it failed to connect.

The marketplace is `.claude-plugin/marketplace.json` at the root of the repository. Its plugin entry is the whole manifest, and the plugin is this folder: Claude Code copies only `skills/` into its plugin cache, not the repository. `npm run version-packages` keeps the plugin's version and its `outbound-sdk@<version>` equal to the package's, through `scripts/sync-plugin-version.mjs`. `skills/test/plugin.test.ts` fails if they differ, and `claude plugin validate --strict .` checks the manifest.

## Install them

Copy the folders into the agent's skills directory. For Claude Code that is `.claude/skills/` in a project, or `~/.claude/skills/` for every project:

```sh
cp -r skills/outbound-sdk* /path/to/project/.claude/skills/
```

Each skill is self-contained: it links only to its own files and to pages on [outbound-sdk.dev](https://outbound-sdk.dev).

## How they are checked

`skills/test/skills.test.ts` runs in `npm test`. It runs every script under a skill's `examples/` on the in-memory adapter and compares what it prints with the recorded `.out.txt`, as the site's samples are run. It also runs every `outbound …` line in a `sh` block through the real CLI on the in-memory adapter, resolves every link, and holds the question map to the SDK's tool and insight names and to the names `outbound mcp` lists for them. Re-record outputs with `UPDATE_EXAMPLES=1 npm test`, then read the diff.

Commands the test cannot run (building and installing the tarball, `claude mcp add`, starting the built `bin.js`) were run by hand on the date each skill gives. Run them again before you change what a skill says about them.

The rules are the site's: a skill says only what the SDK does today, holds no program that is not run, and shows no install command while the package is unpublished.
