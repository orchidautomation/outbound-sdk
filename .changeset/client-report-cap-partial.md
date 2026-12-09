---
"outbound-sdk": patch
---

`client_report` keeps what it read when a request cap stops it before the runway phase, instead of throwing it away. Its unusual-days read and the totals of tools left out of `statuses` now go through the same partial-answer path as the campaign reads, so a cap such as `--max-requests 20` or `60` on a combined instance returns the totals of the campaigns it read, `meta.complete: false`, and a note, "A request cap stopped client_report at …", naming the phase that stopped and the campaigns left out. New `campaignsLeftOut` lists them. A section the cap never reached (`anomalies`, `runningOutOfLeads`, `stalled`, `manySkippedLeads`) is `null` with a `leftOut` reason, not `[]`, which read as none. A tool in `toolsLeftOut` whose totals a cap stopped keeps its entry with `counts: null` (also in `period_comparison` and `campaign_ranking`). An uncapped answer is unchanged apart from `campaignsLeftOut: []`. (OUT-280)
