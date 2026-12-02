---
"outbound-sdk": patch
---

Alerts are now delivered at least once. With a `dedupe` store, the `alerts` plugin stores a key only after `notify` resolves, so an alert whose notifier failed is sent again on the next run instead of being lost. `outbound.alerts.flush()` resolves when every pending `notify` has settled, so a cron handler can await delivery before it exits. `evaluateCheck` returns `not_checked` with a reason, not `pass`, when the read's `meta` says it was partial or stale and nothing broke the check.
