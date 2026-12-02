---
"outbound-sdk": minor
---

Alerts name their client, so one job can send each client's alerts to that client's channel. On an instance with `clients()`, `Alert` (and a check's breach) carries an optional `client`, in either plugin order. `outbound.clients.of(recordOrRef)` answers which client a record or a campaign ref belongs to, by the same rules. Plugin writers get `info.clientOf` for the same lookup inside `wrap`.
