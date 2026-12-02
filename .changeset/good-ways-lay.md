---
"outbound-sdk": major
---

`RateLimitStore` now requires `reserveMany(groupKey, reservations, now)`, which atomically reserves every listed bucket or reserves none. Custom stores and wrappers must implement and forward this method. The Redis store moves lane keys into the shared credential hash slot and migrates active legacy lane counters and pauses when those lanes are next used.

Vendor retry-after values above 60 seconds now fail immediately with a `RateLimited` error instead of pausing the lane for an unbounded period. The CLI also applies its existing 50-second operation budget to non-MCP commands.
