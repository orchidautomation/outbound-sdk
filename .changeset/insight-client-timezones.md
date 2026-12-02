---
"outbound-sdk": minor
---

Insights follow a client's timezone. With `clients({ timezones })`, a run on one client's campaigns uses that client's local days, and the dated insights take a `timezone` input that wins over it. Event times are re-bucketed. Vendor daily counts cannot be, so the answer says so in `meta.notes` with `evidence: "derived"`. `reply_timing` now returns `timezoneOffsetMinutes: null` when its tables follow a named zone, and its `timezone_offset_minutes` input defaults to `null`, which means 0 without a timezone. With no timezone, answers are unchanged.
