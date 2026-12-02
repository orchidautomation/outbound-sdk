---
"outbound-sdk": minor
---

Add `mailGateways` to `outbound-sdk/insights`: an opt-in helper that labels the recipient domains of `bouncesByRecipientDomain` by mail gateway (Mimecast, Proofpoint, Microsoft 365 and others) from their MX records, and rolls bounces up per gateway. It makes DNS requests only through a resolver you pass in, and only when you call it. The rules are exported as `MAIL_GATEWAY_RULES`.
