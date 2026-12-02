---
"outbound-sdk": minor
---

Key the cache, failover and sync stores by credential. Two accounts that share the default workspace label no longer read each other's cached answers, failover answers or sync checkpoints: the keys now include `outbound.credential`, a new one-way fingerprint of the account's key (it is `undefined` for an adapter with no secrets, such as `memory`, whose keys do not change). `redact` adds its strategy, fields and a fingerprint of its key to the keys, so an instance that masks never reads an entry an unmasked instance stored. A new `keyScope` on a plugin says what it changes in an answer. A sync checkpoint saved under the old key is read once and moved to the new key, so no saved sync starts again; cache and failover entries under the old keys are not read and expire. An insight answered from cached reads adds `meta.oldestFetchedAt` and a note saying how old the oldest read is.
