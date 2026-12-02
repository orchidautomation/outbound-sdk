---
"outbound-sdk": minor
---

The built-in memory and Redis rate-limit stores atomically reserve lane and default buckets together with `reserveMany(groupKey, reservations, now)`. Custom stores may add this optional method to avoid counting a lane slot when the default bucket makes a request wait; existing stores without it remain supported and retain their prior sequential reservation behavior. The Redis store moves lane keys into the shared credential hash slot and migrates active legacy lane counters and pauses when those lanes are next used.

Vendor retry-after values above 60 seconds are never slept or written to a lane pause: if no earlier deadline stops the call, they fail with `RateLimited`; if the call's deadline is sooner, it stops with a deadline error. Non-MCP CLI commands continue to have no default deadline.
