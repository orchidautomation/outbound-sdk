---
"outbound-sdk": minor
---

`MetricRow` has a new optional `notStarted` count: the leads of a campaign whose sequence has not started, a count of now. It is filled only on a campaign's total row, from `campaign_lead_stats.notStarted` on Smartlead (read from the analytics the call already makes) and from `progressStats.totalUsersPending` of the campaign record on HeyReach. It is `null` on daily, step, sender and workspace rows, on a dated Smartlead total, and on Instantly and EmailBison, which document no such count; `outbound.fields.metricRow.notStarted` says which. HeyReach campaign totals cost one more request (`GetById`, or `GetAll` per 100 campaigns for every campaign's totals); a daily read costs none, and if that read fails the counts still return with `notStarted` null and a note. Campaign totals add into a workspace figure through `sumCounts`. A warehouse table made earlier needs `ALTER TABLE ... ADD COLUMN "notStarted" DOUBLE`. (OUT-201)
