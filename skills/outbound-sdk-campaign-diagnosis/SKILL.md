---
name: outbound-sdk-campaign-diagnosis
description: Work out why one cold email or LinkedIn campaign is underperforming through outbound-sdk, separating a data fault, a deliverability problem, a list problem, a volume or schedule problem and a copy problem. Covers which step or variant earns the replies, whether an A/B leader is ahead by more than chance, what broke on a bad day, and when people reply. Use when the user asks "why is this campaign flat", "why did replies drop", "which email in the sequence works", "which variant won", "is the A/B test significant", "should I kill this step", "what's wrong with this campaign", for Instantly, Smartlead, HeyReach or EmailBison.
allowed-tools: Bash(npx outbound-sdk *), Bash(outbound *)
---

# Diagnosing a campaign

Work from the outside in: is the data right, does the mail arrive, are there people to send to, does it send, and only then is the copy good. Most flat campaigns are one of the first four, and rewriting copy will not fix them. Each call below is an MCP tool with the same name and input. From a shell, run the same tools with `npx outbound-sdk tool`. Follow the reading rules in the `outbound-sdk-answering` skill.

## 1. Find the campaign

A `campaign` input takes the vendor's id, a `ref` from any record, or a name. A name is matched whole, ignoring case, and failing that by the only name that contains it. Several matches are refused as `Invalid`, with the matches listed. Ask the user which one.

```sh
export OUTBOUND_SDK_PROVIDER=memory   # demo data; leave this out to read the user's own vendors
npx outbound-sdk campaigns --search founders
```

## 2. Diagnose

```sh
export OUTBOUND_SDK_PROVIDER=memory
npx outbound-sdk tool campaign_diagnosis --input '{"campaign":"Q4 SaaS founders"}'
```

`campaign_diagnosis` returns `findings`, most serious first. Each has a `code`, a `finding` sentence, the `numbers` behind it, a `severity` and its own `next`. `notChecked` lists checks it could not run. [references/findings.md](references/findings.md) groups the codes by layer and says what a person does about each.

Read `findings` in this order, whatever their severity:

1. **Data first.** `contacted_exceeds_leads` means a per-lead rate cannot be trusted. Judge the campaign on sends, and say so before any other number.
2. **Too little to judge.** `too_little_volume` means stop and say there is not enough data yet. Do not diagnose noise.
3. Then the rest, following each finding's `next`.

Pass `days` to diagnose a recent window instead of the whole history, for example `"days":14` for "why did it drop lately".

## 3. Go deeper where the findings point

```sh
export OUTBOUND_SDK_PROVIDER=memory
npx outbound-sdk tool step_funnel --input '{"campaign":"cmp_founders","view":"funnel"}'
npx outbound-sdk tool step_funnel --input '{"campaign":"cmp_founders","view":"winners"}'
npx outbound-sdk tool copy_review --input '{"campaign":"cmp_founders","checks":["variants","audit"]}'
npx outbound-sdk tool campaigns --input '{"view":"trend","campaign":"cmp_founders"}'
npx outbound-sdk tool anomalies --input '{"campaign":"cmp_founders"}'
npx outbound-sdk tool reply_timing --input '{"campaign":"cmp_founders"}'
npx outbound-sdk tool campaign_setup --input '{"campaign":"cmp_founders"}'
```

| Question | Call | What to read |
| --- | --- | --- |
| Which step earns the replies, and where do they stop? | `step_funnel` view `funnel` | each step's reply rate with its 95% interval, its share of replies, and the last step that still earns its place |
| Which step and variant rank first? | `step_funnel` view `winners` | the ranking; it is not a test |
| Is the A/B leader ahead by more than chance? | `copy_review` check `variants` | each step's `verdict` (`winner`, `no_difference_yet` or `too_little_data`), its `pValue` at `alpha` (0.05 unless set) and `moreSendsNeeded`; `metric` picks `replied`, `positive`, `opened` or `clicked` |
| What is wrong with the copy itself? | `copy_review` check `audit` | findings by `severity`, such as a malformed variable, a missing subject, a follow-up subject that breaks the thread, spam words or too many links |
| When did it change? | `campaigns` view `trend`, then `anomalies` | the day it broke, and against what baseline |
| When do people reply? | `reply_timing` | the time to reply, and the replies by hour and day |
| How is it set to send? | `campaign_setup` | windows, timezone, daily caps, gap between sends, tracking and stop rules |

HeyReach's API has no per-step stats, so `step_funnel` and the `variants` check are refused as `Unsupported` there. Say so, and do not estimate them from totals.

## 4. Calling a winner

- Call a variant the winner only when its step's `verdict` in `copy_review` check `variants` is `winner`. A higher raw rate in `step_funnel` view `winners` is not a win.
- `no_difference_yet` means the gap could be chance: keep both running or decide on other grounds, and say so. `too_little_data` means no verdict yet; quote `moreSendsNeeded`, and never say the variant lost.
- Judge on replies or positive replies. Opens are unreliable, and clicks are not counted when tracking is off (`tracking_off` is expected, not a fault).
- Stopping a variant, removing a step or rewriting copy are the user's changes to make in their vendor.

## The answer

Give the cause in one line, then the evidence, then the fix:

> Q4 SaaS founders is not short of replies; its numbers per lead cannot be trusted (the vendor reports 630 contacted against 2 leads), so judge it on sends: 32 replies from 943 sends. The sequence has 2 steps; step 1 earns most replies. Add follow-up steps in the vendor's app.

Close with what was not checked (`notChecked`, `meta.notes`, `Unsupported` reads).

## Never

- Rewrite the copy before the data, deliverability, list and volume checks are clear.
- Call an A/B winner the test did not call.
- Treat a `null` step metric as zero replies.
