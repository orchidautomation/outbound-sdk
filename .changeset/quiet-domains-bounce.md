---
"outbound-sdk": minor
---

Add the `bouncesByRecipientDomain` insight (`bounces_by_recipient_domain` as a tool and CLI command): it groups the leads in scope by the domain of their email address and reports, per domain, how many bounced, with the bounce rate and its 95% interval, worst first. Domains with too few leads are listed apart, and leads whose tool reports no bounce status are counted as unknown, never clean.
