---
name: outbound-sdk-prelaunch
description: Run a go/no-go check through outbound-sdk before a cold email or LinkedIn campaign launches, resumes or scales. Covers sending settings, copy problems, merge variables that will render empty, the copy as one real lead receives it, leads on the block list, people already in another live campaign, sender warmup and DNS, and whether the senders can carry the volume. Ends in a clear GO, GO WITH FIXES or NO-GO with blockers. Use when the user asks "is this campaign ready", "check before I launch", "pre-flight", "QA my sequence", "will any lead get broken copy", "can I turn this back on", "safe to scale up", for Instantly, Smartlead, HeyReach or EmailBison.
allowed-tools: Bash(npx outbound-sdk *), Bash(outbound *)
---

# The pre-launch check

Everything that is cheap to fix before the first send and expensive after it. The result is a verdict the user can act on, with the blockers named. The SDK only reads: the fixes, and the launch itself, happen in the vendor's app. Each call below is an MCP tool with the same name and input. From a shell, run the same tools with `npx outbound-sdk tool`. Follow the reading rules in the `outbound-sdk-answering` skill.

## Draft campaigns need `statuses`

The account-wide checks read `active` campaigns by default, and a campaign not yet launched is usually `draft` or `paused`. Pass `statuses` naming its status, plus `active` where the check compares it with live campaigns. The campaign checks (`copy_review`, `copy_preview`, `campaign_setup`) take the campaign by id, ref or name, whatever its status.

## The checks

Run them in this order. The demo's campaign is active, so the recipes use `cmp_founders`. For the user's campaign, use its id or name.

```sh
export OUTBOUND_SDK_PROVIDER=memory   # demo data; leave this out to read the user's own vendors
npx outbound-sdk tool campaign_setup --input '{"campaign":"cmp_founders"}'
npx outbound-sdk tool settings_audit --input '{"statuses":["draft","paused","active"]}'
npx outbound-sdk tool copy_review --input '{"campaign":"cmp_founders","checks":["audit","personalization"]}'
npx outbound-sdk tool copy_preview --input '{"campaign":"cmp_founders","lead":"memory:default:lead_2"}'
npx outbound-sdk tool list_hygiene --input '{"statuses":["draft","paused","active"]}'
npx outbound-sdk tool sender_health --input '{"campaign":"cmp_founders","checks":["status","warmup","deliverability"]}'
npx outbound-sdk tool sender_capacity
```

| # | Check | Blocks the launch when |
| --- | --- | --- |
| 1 | `campaign_setup`: windows, timezone, daily caps, gap between sends, tracking, stop on reply |  |
| 2 | `settings_audit`: risky settings, by severity | a `high` finding on this campaign: `reply_does_not_stop`, `limit_over_senders` or `end_date_passed` |
| 3 | `copy_review` check `audit`: copy problems | a `high` finding: `malformed_variable` or `missing_subject` |
| 3 | `copy_review` check `personalization`: merge variables with no value for some leads | any variable with `gap: true` (leads with no value and no fallback), or any `unknownVariables`; those leads get "Hi ," |
| 4 | `copy_preview`: every step and variant as written and as one real lead receives it | anything in `unfilled` |
| 5 | `list_hygiene` check `suppression`: leads on the block list still in a campaign | any violation in this campaign |
| 5 | `list_hygiene` check `collisions`: people already active in another campaign | collisions with a live campaign, unless the user intends it |
| 6 | `sender_health` for this campaign's senders: `status`, `warmup`, `deliverability` | a sender disconnected, not ready, on a block list, or with SPF or DKIM failing |
| 7 | `sender_capacity`: daily capacity against the daily ask of active campaigns | the ask with this campaign added is over capacity |

Notes on the checks:

- **`copy_preview`** shows the copy for the lead you pass as `lead` (a lead ref, from `npx outbound-sdk leads --campaign <id>`), or for a sample lead. Read every rendered step aloud as the prospect would.
- **`sender_capacity`** counts active campaigns only. Add this campaign's daily limit from `campaign_setup` to `ask.daily`, and say that sum is your arithmetic, not a figure the tool reported.
- **On HeyReach**, `settings_audit` and the per-step copy checks are refused as `Unsupported`, because its API reads neither campaign settings nor per-step stats. Mark those rows "not checked", never "passed".

## The verdict

```text
<Campaign>: NO-GO | GO WITH FIXES | GO

Blockers (fix before launch)
  - <check>: <finding, with the number> → <the fix, and where the user makes it>

Fix soon (will not stop the launch)
  - <medium findings>

Checked and clean
  <the checks with nothing found>

Not checked
  <Unsupported reads, capped reads (meta.complete false), checks skipped and why>
```

- **NO-GO:** any blocker.
- **GO WITH FIXES:** no blocker, but `medium` findings such as open tracking on, a subject that breaks the thread, or a sender below the warmup score.
- **GO:** nothing found, and every check ran in full.

A check that did not run is never "clean". If enough of them did not run that you cannot judge, say so and do not give a GO.

## Never

- Give a GO while a check is capped or refused, without saying so in the verdict.
- Launch, resume or edit the campaign, or say you did.
- Clear a personalization gap because the sample lead in `copy_preview` rendered fine. The gap is about other leads.
