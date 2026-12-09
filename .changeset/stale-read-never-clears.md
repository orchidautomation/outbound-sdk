---
"outbound-sdk": patch
---

`alerts()` no longer sends a resolved event, or clears an alert's saved state, from a stale read (one served from an older copy, as `failover()` does). A breach on a stale read still fires, and the next fresh read resolves as before. This covers every rule, including `checkRule`. (OUT-259)
