---
"outbound-sdk": minor
---

Changed: `stats` for the sender scope now returns a row for every sender asked about, or every sender listed. A sender with no activity has `0` counts, a sender that could not be read has `null` counts with `meta.complete: false` and a note, and `--by day` has a row for every sender and every day of the range. A failed Instantly batch of 200 mailboxes no longer fails the whole call when the cause may pass (a vendor error or rate limit); the rest are read. Instantly's `sender(id).stats()` for an idle mailbox is `0`, not `null`. The memory adapter gains `stats.bySenders`. `--scope campaign` is unchanged. (GitHub #209, part of OUT-272)
