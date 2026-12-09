---
"outbound-sdk": minor
---

`lead_runway` and `campaign_trend` follow a client's timezone, as insights do. With `clients({ timezones })`, the pace window of `lead_runway` and the default `to` of `campaign_trend` are the client's local days, and both tools take a `timezone` input (an IANA name or UTC offset minutes) that wins over it. Vendor daily counts cannot be re-cut, so the answer says so in `meta.notes` with `evidence: "derived"`. `timezone` is listed on the `campaigns` (view `trend`) and `lead_runway` MCP tools, which raises the `tools/list` ceiling from 56,000 to 56,500 bytes; insights keep it off the list. With no timezone, answers are unchanged.
