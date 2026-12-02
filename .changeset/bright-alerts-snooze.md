---
"outbound-sdk": minor
---

Alert dedupe can re-fire after a TTL or snooze, reset a key, and optionally send a resolved event when an observed condition clears. Existing `has/add` stores and alerts without the new options keep their behavior.
