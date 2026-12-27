---
"outbound-sdk": patch
---

`sender_health` and `deliverability_check` keep `recentSends.sent` null with an `unknown.recentSends` reason when any daily row in the 14-day window has an unknown sent count, instead of summing only the known days. `lastSentOn` is null with an `unknown.lastSentOn` reason when an unknown day could have sent more recently, and stays the latest known sent day otherwise.
