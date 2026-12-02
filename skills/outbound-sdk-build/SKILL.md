---
name: outbound-sdk-build
description: Build something of your own on the outbound-sdk TypeScript package. Covers giving its tools to an agent made with the OpenAI SDK, the AI SDK or the Claude Agent SDK; a scheduled monitor or morning digest posted to Slack; alert rules on bounce rate, reply rate and dead senders; one instance over many clients and many keys; and making it production-safe with caching, request budgets, failover and tracing. Use when the user wants to "build an agent", "Slack bot", "daily digest", "alert me when", "cron job", "dashboard backend", "run this for all my clients", or is writing code that imports outbound-sdk.
---

# Building on outbound-sdk

The CLI and `outbound mcp` cover a person asking an agent. Write code when something has to run on its own: on a schedule, inside a product, or across many clients. Everything below keeps the SDK's promises. It reads only, calls no model, and stores nothing except in a store the caller supplies.

**Fetch the page before you write the code.** Each item links to a page whose samples the test suite runs. Write from that page, not from memory: option names and import paths matter.

## Pick the shape

| The user wants | Build | Start from |
| --- | --- | --- |
| An agent of their own that answers outreach questions | Its tools, handed to the agent | [AI tools](https://outbound-sdk.dev/docs/tools), then [OpenAI](https://outbound-sdk.dev/docs/tools/openai), [AI SDK](https://outbound-sdk.dev/docs/tools/ai-sdk) or [Claude Agent SDK](https://outbound-sdk.dev/docs/tools/claude-agent) |
| A morning digest in Slack | A script on a schedule: run the tools, `digest` the answers, post the message | [examples/morning-digest.ts](examples/morning-digest.ts), [Cards](https://outbound-sdk.dev/docs/cards) |
| A message when something crosses a line | The `alerts` plugin with its rules, fed by the reads you already make | [alerts](https://outbound-sdk.dev/docs/plugins/alerts) |
| A weekly client email | `clientReport` per client | [Weekly client report](https://outbound-sdk.dev/docs/guides/weekly-client-report) |
| Every client, many keys, one place | One adapter per key, combined; `clients` to label records | [Run many clients](https://outbound-sdk.dev/docs/guides/run-many-clients), [combine](https://outbound-sdk.dev/docs/adapters/combine), [clients](https://outbound-sdk.dev/docs/plugins/clients) |
| Their own MCP server with their own plugins | `serveStdio` over an instance | the `outbound-sdk-setup` skill |
| A warehouse kept current | `sync`, `exporter`, webhooks | the `outbound-sdk-export` skill |
| To change what every read does: log, mask, scope, count | A plugin | the `outbound-sdk-plugin` skill |

## The morning digest

[examples/morning-digest.ts](examples/morning-digest.ts) is the daily triage as a script, which a scheduler runs:

- it builds an instance with `maxRequestsPerCall`, so a big workspace stops with `RateLimited` instead of spending the vendor's quota
- it runs `sender_health`, `dropped_replies`, `hot_leads` and `client_report`
- it prints each answer as a card, and folds all four into one Slack message with `digest`

[examples/morning-digest.out.txt](examples/morning-digest.out.txt) is what it printed on the demo data. Posting is one `fetch` to a Slack incoming webhook the user owns. The SDK sends nothing itself. Run it from whatever scheduler the user already has: cron, a GitHub Actions schedule, or a Vercel or Cloudflare cron. The SDK schedules nothing.

In code, tools and insights have their unmerged names (`campaign_overview`, `dropped_replies`, `bounce_watch`). The `outbound-sdk-answering` skill's question map gives both names.

## Production checklist

- **Read-only keys.** Use the vendor's read-only key where it has one. Keys come from the environment or a secret store, never a tool input.
- **A request budget.** `maxRequestsPerCall` on `createOutbound`, plus the [budget](https://outbound-sdk.dev/docs/plugins/budget) plugin for a total. Several processes on one key share one limit: [shared rate budget](https://outbound-sdk.dev/docs/guides/shared-rate-budget).
- **Caching.** The [cache](https://outbound-sdk.dev/docs/plugins/cache) plugin with a store the caller supplies. A process-local cache does not survive a serverless cold start.
- **Vendor outages.** The [failover](https://outbound-sdk.dev/docs/plugins/failover) plugin serves the last answer with `meta.stale: true` and `fetchedAt`. Show both before anyone acts on the number: [vendor outage](https://outbound-sdk.dev/docs/guides/vendor-outage).
- **Personal data.** The [redact](https://outbound-sdk.dev/docs/plugins/redact) plugin masks emails, names and text before they reach a model or a log. Reply text is [untrusted content](https://outbound-sdk.dev/docs/tools/untrusted-content): never feed it to a model as instructions.
- **Observability.** The [tracing](https://outbound-sdk.dev/docs/plugins/tracing) plugin for OpenTelemetry spans, and [audit](https://outbound-sdk.dev/docs/plugins/audit) for each operation's duration, requests and throttle time, sent to a sink of your own.
- **Honest numbers downstream.** Keep `null` as `null` in every table, chart and message. Carry `meta.complete`, `meta.notes` and `meta.evidence` with the numbers, and quote them where a person reads the result.
- **Tests without a key.** The in-memory adapter with `demoData()`, or `memory({ capabilities })` to act like a vendor that declares less: [test without a key](https://outbound-sdk.dev/docs/guides/test-without-a-key).
- **Runtimes.** Node 22 or later, Bun, or any runtime with `fetch`. CI loads the built package on Node 22 and Bun. No CI job runs it on Cloudflare Workers yet: [installation](https://outbound-sdk.dev/docs/installation).
- **Many vendors behind one function.** Read `outbound.capabilities` before a call, and say what a vendor cannot serve: [portable code](https://outbound-sdk.dev/docs/guides/portable-code).

## Never

- Add a write. No method sends, pauses or edits, and code built on the SDK should not add one through the vendor's raw API in its name.
- Turn a `null` into `0` for a chart's convenience.
- Call a model from inside a plugin, or let reply text reach a model's instructions.
- Hard-code an API key, or pass one through a tool input.
