---
"outbound-sdk": patch
---

Give every LinkedIn profile its own person key (OUT-243). `profileSlug` now keeps every path segment of an old `linkedin.com/pub/<name>/<a>/<b>/<c>` URL, so two people who share a name no longer merge into one `linkedin:<name>` key under `identity()`, `person()` and `redact()`. It also returns `null` for any URL that is not on `linkedin.com` or a subdomain, so `https://tracker.example/?next=linkedin.com/in/someone` no longer gives a key. `/in/` URLs give the same slug as before. `profileSlug` is public, so a `/pub/` URL now returns a slug with `/` in it, for example `sam-placeholder/12/345/678`, where it returned `sam-placeholder`. Redact tokens and person keys derived from `/pub/` URLs change.
