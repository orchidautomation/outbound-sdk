---
"outbound-sdk": patch
---

When `outbound tool <name> --card`, `--slack-text` or `--slack` draws several checks and one check's answer cannot be drawn, only that check's section says so; the other checks' sections still show. Before, the whole card became "Nothing to show: this is not a tool result". A check named twice is now drawn once, as that check alone, and `"checks": null` draws every default check that ran, not only the first. (OUT-284)
