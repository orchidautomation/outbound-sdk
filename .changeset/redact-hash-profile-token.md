---
"outbound-sdk": patch
---

`redact({ strategy: "hash" })` now tokenizes email addresses and LinkedIn profile URLs from their normalized identifier (lowercased address or `profileSlug`), so a record's `linkedinUrl` or `email` field matches the identifier in its `ref`, `sourceId` and identity `personKey`/`personKeys`. Under one key, `hash` and `mask` give the same token for the same address or profile, and unkeyed hash normalizes the same way.
