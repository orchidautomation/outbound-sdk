---
"outbound-sdk": minor
---

`native auditLogs` names each `activity_type`: every item gets `activity_type_name` beside the number (`1` is "User login"), and a code Instantly's reference does not list gets `null`. A native catalog entry can now declare `names` (a name beside a code on each list item, never replacing a vendor field) and a parameter `note`, which `meta.notes` repeats whenever the parameter is passed. `auditLogs` uses the note to say that `search` may not filter the log (GitHub #214, OUT-276). The docs say which events the audit log records and which it does not.
