# What a `client_report` action means, and what a person does

`client_report` returns `actions`, worst first. Each one has a `kind`, an `action` sentence, the `campaign` (or `null` for the whole workspace) and the `number` behind it. Quote the sentence; the table says what is behind it and where to look next.

| `kind` | What it means | What a person does | Look next with |
| --- | --- | --- | --- |
| `fix_bounces` | A campaign's bounce rate is over `max_bounce_rate` (3% unless set) | Pause or slow the campaign in the vendor, verify or clean the list, and check the senders' DNS | `sender_health` check `bounces`, then check `deliverability` |
| `check_anomaly` | A day broke from the recent trend in sends, replies or bounces | Look at what changed that day: a new list, a sender down, a vendor outage | `anomalies`, or `campaigns` view `trend` for one campaign |
| `add_leads` | A campaign has no lead left to start, or runs out within `runway_days` (7 unless set) at its recent pace | Load more leads, or let it finish on purpose | `lead_runway` view `forecast` |
| `check_stalled` | An active campaign started no new lead over the period | Check its schedule, its senders and whether it has leads left | `campaign_setup`, `sender_health` check `status` |
| `check_skipped_leads` | A campaign skipped a large share of its leads | Check the block list and the campaign's duplicate rules, and clean the list before loading more from the same source | `campaign_diagnosis` |
| `reply_rate_fell` | Across the whole report, the reply rate fell from the previous period by more than chance would give (`totals.verdict` is `down`) | Look for the cause before the copy: deliverability first, then list, then copy | `campaign_diagnosis`, `sender_health` check `deliverability` |
| `review_campaign` | The campaign with the lowest reply rate among those judged (at least `min_sent` sends in the period, 50 unless set) | Review its copy and audience | `campaign_diagnosis`, `step_funnel` |

## Words that matter

- **`verdict`** on `totals` is `up`, `down`, `no_real_change` or `unknown`. Only `up` and `down` passed the test. Say `no_real_change` as "within what chance would give", with the p-value from `finding`.
- **`meetingsBooked: null`** means no campaign read records a meeting count. It is not zero meetings. Positive replies and opportunities are not meetings.
- **`runningOutOfLeads[].state`** is `draining` (leads left run out within `runway_days`) or `out_of_leads` (none left to start); a campaign with leads left but none started is in `stalled`. `daysLeft` is an estimate from the recent pace of new leads started, not of emails sent.
- **`leftOut`** and **`toolsLeftOut`** list campaigns and vendors the report could not read. Name them; the totals do not include them.
