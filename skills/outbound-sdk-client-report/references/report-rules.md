# Report template and wording rules

## Template

Fill it from `client_report`, plus `period_comparison` and `campaigns` view `ranking` where a section needs them. Leave out a section with nothing in it, but keep "What this does not cover".

```text
<Client> outbound, <period.from> to <period.to> (<days> days, against <previousPeriod.from> to <previousPeriod.to>)

Headline
  <totals.finding>
  Sent <current.sent> (was <previous.sent>) · Replies <current.replied> (was <previous.replied>) · Positive <current.positive> (was <previous.positive>)
  Reply rate <rate> per <message sent | person contacted>: <count> of <of>, 95% range <low>–<high>
  Bounce rate <rate>: <count> of <of>
  Meetings: <number, or "not recorded by <vendor>">

Best campaigns (fairly ranked)
  1. <name>: <rate> (<count> of <of>)

What changed, by campaign
  <campaign>: <finding> (only those whose verdict is up or down; say how many others did not move by more than chance)

To do
  - <actions[].action>, in order

What this does not cover
  <leftOut, toolsLeftOut, meta.notes, Unsupported reads, unverified adapters>
```

## Wording rules

| In the data | Write | Never write |
| --- | --- | --- |
| `verdict: "up"` or `"down"` | "rose" or "fell", with both rates and the p-value |  |
| `verdict: "no_real_change"` | "within what chance would give (p = …)" | "up 58%", "improved" |
| `verdict: "unknown"` | "could not be tested: a count is not reported, or a period has no sends" | any direction |
| A count of `null` | "not reported" or `—` | `0` |
| `meetingsBooked: null` | "meetings are not recorded in <vendor>" | positive replies as meetings |
| `replyRateBasis: "sent"` | "replies per email sent" | "reply rate" alone, beside a per-person rate |
| `replyRateBasis: "contacted"` | "replies per person contacted" |  |
| A rate `{ count, of, rate }` | "<rate> (<count> of <of>)" | the rate with the totals beside it, which can hold campaigns the rate leaves out |
| A campaign under `min_sent` | "too few sends to judge" | a rank for it |
| `meta.complete: false` | "covers <part>; <note>" | the numbers as if they were whole |
| `meta.evidence: "derived"` | "computed from daily rows; may differ slightly from the vendor's dashboard" |  |
| An `unverified` adapter (Smartlead, EmailBison) | "from an adapter not yet checked against a live account" |  |

## Action kinds

`actions` come worst first. Each has a `kind`, a sentence and the number behind it.

| `kind` | Means | The client's team |
| --- | --- | --- |
| `fix_bounces` | Bounce rate over `max_bounce_rate` (3% unless set) | Cleans the list, checks the senders, slows the campaign |
| `check_skipped_leads` | A campaign skipped a large share of its leads | Checks the block list and duplicate rules |
| `reply_rate_fell` | The whole report's reply rate fell by more than chance | Looks at deliverability first, then list, then copy |
| `review_campaign` | Lowest reply rate among the campaigns judged | Reviews its copy and audience |
| `check_anomaly` | A day broke from trend | Finds what changed that day |
| `add_leads` | Out of leads, or out within `runway_days` (7 unless set) | Loads leads, or lets it end |
| `check_stalled` | Leads left, but none started in the period | Checks schedule and senders |
