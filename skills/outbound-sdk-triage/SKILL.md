---
name: outbound-sdk-triage
description: Run the daily check on cold email and LinkedIn outreach through outbound-sdk and say what needs a person, worst first. Covers replies owed, broken senders, bounce spikes, campaigns out of leads or stalled, odd days and leads to call. Use when the user asks "what needs me today", "anything broken overnight", "morning check", "what should I look at", "how are things across all my campaigns", or wants a standing daily or Monday routine for Instantly, Smartlead, HeyReach or EmailBison.
allowed-tools: Bash(npx outbound-sdk *), Bash(outbound *)
---

# The daily triage

One pass over every vendor the user connected, in five calls, ending in a short list of what needs a person, worst first. Each call below is an MCP tool with the same name and input. From a shell, run the same tools with `npx outbound-sdk tool`. The `outbound-sdk-answering` skill has the rules for reading what comes back. Follow them here.

## The calls, in order

```sh
export OUTBOUND_SDK_PROVIDER=memory   # demo data; leave this out to read the user's own vendors
npx outbound-sdk tool client_report --input '{"days":7}'
npx outbound-sdk tool unanswered_replies --input '{"categories":["positive","neutral"]}'
npx outbound-sdk tool sender_health --input '{"checks":["status"]}'
npx outbound-sdk tool hot_leads --input '{"limit":10}'
npx outbound-sdk tool sender_health --input '{"checks":["bounces"]}'
```

1. **`client_report`** is the backbone: one call over every active campaign for the last `days` complete days. It returns:
   - `actions`, worst first, each with a `kind`
   - `bounceProblems`, `runningOutOfLeads`, `stalled` and `manySkippedLeads`
   - `anomalies` (days that broke from trend)
   - `totals` with a `verdict` on the reply rate

   [references/actions.md](references/actions.md) says what each `kind` means and what a person does about it.

2. **`unanswered_replies`** lists conversations whose latest message is a human reply that nobody has answered, longest wait first. Lead with positive ones. Its `finding` says how many were checked: "1 owed, of 40 checked in full" is not "1 owed". When the check is incomplete, say the count is at least that many.
3. **`sender_health` check `status`** lists senders that are paused, disconnected or in error, failing ones first, with the campaigns each one breaks. A disconnected sender sends nothing, so it outranks almost everything else.
4. **`hot_leads`** ranks who to call. `followUp.needed` is `null` until the thread is read. A vendor's "interested" label alone does not mean a reply is owed. For the leads the user will act on, pass their refs to `thread_context` (see the `outbound-sdk-replies` skill).
5. **`sender_health` check `bounces`** runs only when `client_report` flagged bounces. It names the senders behind a campaign's bounce rate. Go deeper with the `outbound-sdk-deliverability` skill.

Stop early when the user asked about one thing. Do not run every call to answer "any replies I missed?".

## Scope

- **One client or tag:** add `"scope":{"tag":"client-a"}` to the input, or `"scope":{"provider":"instantly"}` for one tool of several. From the CLI's `insight` command, `--tag client-a` does the same. A scoped `client_report` leaves `anomalies` as `null`, because anomalies are read per workspace.
- **Every vendor:** the default when no `OUTBOUND_SDK_PROVIDER` is set. Each record carries `provider`.

## The report

Lead with what needs a person, worst first, one line each. Each line says what it is, the number and what it rests on, and the next step, which is the person's to take in their vendor's app:

1. Positive replies owed, oldest first ("Alex at Example Co, positive, waiting 39 h").
2. Senders disconnected, paused or in error, with the campaigns they break.
3. Bounce problems: the rate with its count and base ("3.8%, 12 of 314 sends").
4. Campaigns out of leads, or that started no lead (`stalled`).
5. Anomalies: the day, the metric and the baseline.
6. The reply rate verdict. Say it moved only when `verdict` is `up` or `down`. `no_real_change` means within chance, even when the rate looks different.

Then one line on what was fine, and one on what was not checked: a `meta.notes` entry, a `null` count, a capped read, or a vendor that refused a read as `Unsupported`. Quote the notes.

For a person rather than an agent, `--card` prints a call as plain text, and `--slack-text` prints it as Slack mrkdwn ready to paste. Draw a card from one check at a time: `sender_health` with several checks gives one card that does not cover them all.

## As a routine

The user can rerun this every morning. To post it to Slack on a schedule without an agent, the `outbound-sdk-build` skill covers a monitor with the `alerts` plugin. The SDK sends nothing by itself.

## Never

- Say "no replies owed" when `unanswered_replies` did not check every conversation.
- Rank a campaign last because its count is `null`.
- Pause, resume or edit anything, or say you did. Name the change and where the user makes it.
