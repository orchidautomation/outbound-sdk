---
"outbound-sdk": patch
---

Fix vendor-documentation mismatches found in the 2026-12-27 audit:

- Smartlead workspace analytics now request `full_data=true` so unique and positive counts are returned.
- Smartlead day-wise analytics read the documented nested `email_engagement_metrics` shape, and resolve its yearless dates (`"1 Jan"`) within the requested range.
- Smartlead mailbox health matches rows by `from_email`.
- Smartlead `GET /leads/{id}` accepts the documented `{ ok, data: [lead] }` wrapped array.
- Smartlead suspended mailboxes map to `paused`.
- EmailBison webhook `enabled` maps to `active`.
