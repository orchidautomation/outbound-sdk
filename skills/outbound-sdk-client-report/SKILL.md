---
name: outbound-sdk-client-report
description: Write a weekly or monthly outbound report for a client, a boss or a team through outbound-sdk, covering what went out, what came back, what changed against the period before (and whether by more than chance), the best and worst campaigns, email against LinkedIn, and a to-do list. Covers one client, every client side by side, and a version ready to paste into Slack or email. Use when the user asks for a "client report", "weekly report", "Monday update", "how did last week go", "compare my clients", "results by client or tag", or "post this to Slack", for Instantly, Smartlead, HeyReach or EmailBison.
allowed-tools: Bash(npx outbound-sdk *), Bash(outbound *)
---

# The client report

A report someone outside the team will read and act on, so every number in it has to survive a question. Each call below is an MCP tool with the same name and input. From a shell, run the same tools with `npx outbound-sdk tool`. Follow the reading rules in the `outbound-sdk-answering` skill.

## 1. Settle the scope and the period

Ask only what you cannot find out.

- **Who is the client?** One of these:
  - a whole workspace, which is the default, every campaign
  - a campaign tag: `"scope":{"tag":"client-a"}`
  - a name pattern: `"scope":{"campaign_name":"Acme *"}`
  - one tool of several: `"scope":{"provider":"instantly"}`

  `npx outbound-sdk campaigns` lists the campaigns with their `tags`, so you can see how the user labels clients.

- **Which period?** `days` is the length in complete UTC days ending yesterday: `7` for a weekly report, `30` for a monthly one, up to 90. The previous period is the same length just before it. Today is never counted, so a half-finished day cannot read as a drop.

## 2. The calls

```sh
export OUTBOUND_SDK_PROVIDER=memory   # demo data; leave this out to read the user's own vendors
npx outbound-sdk tool client_report --input '{"days":7,"scope":{"tag":"client-a"}}'
npx outbound-sdk tool period_comparison --input '{"days":7}'
npx outbound-sdk tool campaigns --input '{"view":"ranking"}'
npx outbound-sdk tool channel_mix
npx outbound-sdk tool tag_rollup
```

1. **`client_report`** is the report in one call: totals against the previous period with a `verdict`, `top` and `bottom` campaigns, bounce problems, campaigns running out of leads or stalled, unusual days and `actions`. It reads active campaigns by default (`statuses`), up to `max_campaigns`. [references/report-rules.md](references/report-rules.md) says what each action `kind` means.
2. **`period_comparison`** gives the same change for each campaign, each with its own test, for the "what moved" section.
3. **`campaigns` view `ranking`** ranks campaigns by the low end of a 95% interval, so a small campaign with 2 replies out of 20 cannot outrank a big one. Use it for "best campaigns", not raw rates.
4. **`channel_mix`** only when the client runs both email and LinkedIn. It says so when there is nothing to compare.
5. **`tag_rollup`** for results by tag: by client, offer or audience, all at once.

**Every client side by side.** With the `clients` plugin on the instance (from a config file passed to `--config`; see the `outbound-sdk-setup` skill), the `compare_clients` tool gives the same counts for every client in one table. Without it, run `client_report` once per tag, or use `tag_rollup` when each client is a tag. An agency with many keys for the same vendor needs one instance built in code (the `outbound-sdk-build` skill), because the environment holds one key per vendor.

## 3. Write it

[references/report-rules.md](references/report-rules.md) has the template and the wording rules. In short:

- **Headline numbers with their base.** "13 replies from 314 emails sent (4.1%), was 8 (2.6%)." Use `replyRateBasis` to say what a rate was divided by: messages `sent` or people `contacted`.
- **Change only when the test says so.** `verdict` `up` or `down`: say it moved. `no_real_change`: say it is "within what chance would give", with the p-value, even when the rate looks better. Never "up 58%" on a change the test did not call.
- **Not reported is not zero.** `meetingsBooked: null` means the vendor records no meeting count. Write "not recorded", and never use positive replies in place of meetings.
- **The to-do list is `actions`**, in their order, each with its campaign and number. The client's team makes those changes in their own tool.
- **What the report leaves out:** sections in `leftOut` (`null` means not read, never none), campaigns in `campaignsLeftOut` (a request cap stopped before their stats, so no total counts them; `meta.complete` is `false`), vendors in `toolsLeftOut`, every `meta.notes` entry and any read refused as `Unsupported`. One line at the end, in plain words.

## 4. Hand it over

For a person, print the report as a card instead of JSON:

```sh
export OUTBOUND_SDK_PROVIDER=memory
npx outbound-sdk tool client_report --input '{"days":7}' --card
npx outbound-sdk tool client_report --input '{"days":7}' --slack-text
```

- `--card` is plain text, for email or a doc.
- `--slack-text` is Slack mrkdwn, ready to paste into the composer.
- `--slack` is the `{ text, blocks }` JSON for `chat.postMessage` or an incoming webhook.

A card keeps a missing count as `—`; keep the dash. The SDK posts nothing. Sending it on a schedule is a script the user runs (the `outbound-sdk-build` skill).

## Never

- Call a campaign the winner because its raw rate is highest. Use the ranking.
- Report a change in reply rate the `verdict` did not call.
- Add up a column with a `null` in it without saying how many rows were left out.
- Promise the client a change was made in their tool.
