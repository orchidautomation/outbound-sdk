# `campaign_diagnosis` findings, by layer

Each finding has a `code`, a `finding` sentence with its numbers, a `severity` and a `next`. Quote the sentence, and follow `next`: over MCP and in the CLI it already names the tools in your list. The table groups the codes into the order to read them in, which is not always their severity order.

## 1. Can the numbers be trusted?

| `code` | Means | What a person does |
| --- | --- | --- |
| `contacted_exceeds_leads` | The vendor reports far more leads contacted than the campaign has leads, so "contacted" is not unique people and every per-lead rate is wrong | Judge the campaign on sends; report the mismatch as an adapter fault on the outbound-sdk repository |
| `too_little_volume` | Fewer sends than `min_sent`, so reply and bounce rates are not assessed | Wait, or widen the period. Do not diagnose yet |

## 2. Does the mail arrive?

| `code` | Means | What a person does |
| --- | --- | --- |
| `high_bounce_rate` | Bounce rate over `max_bounce_rate` | Verify the list, then check the senders (the `outbound-sdk-deliverability` skill) |
| `inactive_sender` | Senders on the campaign are disconnected, paused or failing | Reconnect or replace them in the vendor's app |
| `tracking_off` | Click tracking is off, so clicks are not counted | Nothing: expected, and better for placement. Judge on replies |

## 3. Are there people to send to?

| `code` | Means | What a person does |
| --- | --- | --- |
| `out_of_leads` | Sends fell because the campaign is running out of leads; it says how many are left and how many are still finishing the sequence | Load leads, or let it finish. It is not a sending fault |
| `many_skipped_leads` | The vendor skipped a large share of the leads | Check the block list and duplicate rules; clean the source |

## 4. Does it send?

| `code` | Means | What a person does |
| --- | --- | --- |
| `no_recent_sends` | Active, but no sends reported in the recent days | Check senders, schedule and leads left |
| `falling_sends` | Daily sends dropped | Check leads left (`lead_runway` view `forecast`) and sender capacity |
| `schedule_limits_volume` | The schedule or the daily limits hold volume down; the finding gives the reasons | Widen the window or raise the limit, if the senders can carry it |

## 5. Does the copy work?

| `code` | Means | What a person does |
| --- | --- | --- |
| `low_reply_rate` | Reply rate under `min_reply_rate`, with its 95% interval | Find the step that loses replies (`step_funnel`), then audit the copy |
| `few_positive_replies` | Replies come in, but few are positive | Read the replies: the offer or the audience may be wrong, not the copy's length |
| `short_sequence` | Few steps; follow-ups usually bring a large share of replies | Add follow-up steps |

Thresholds such as `min_sent`, `max_bounce_rate`, `min_reply_rate` and `min_positive_share` are inputs with defaults. The tool's input schema lists each one. Change them only when the user has a reason, and say so in the answer.
