---
"outbound-sdk": minor
---

Instantly sender stats over a range longer than 31 days no longer fail with a 400. `stats()` reads the range in windows of at most 31 days and merges them: `by: "day"` joins the rows, `by: "total"` adds the counts (a count missing in any window stays `null`). `meta.notes` says how many windows were read, and the call is refused before its first request when its request cap cannot cover them. New optional `Adapter.statsWindowDays` lets an adapter declare a window by scope. (GitHub #210, OUT-271)
