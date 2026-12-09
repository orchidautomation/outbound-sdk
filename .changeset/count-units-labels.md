---
"outbound-sdk": minor
---

Reply counts now say what they count. New `outbound.countUnits`, keyed by provider, reports for `replied`, `repliedTotal`, `repliedAuto`, `repliedAutoTotal` and `positive` whether each is `people` or `messages`, whether the vendor documents it, and whether automatic replies are in `replied`; new optional `Adapter.countUnits` declares it, and a test holds each adapter's declaration to `docs/metric-glossary.md`. `outbound stats` and `outbound campaign --stats` add one sentence per tool to `meta.notes` and standard error. `outbound leads` notes how many listed leads have `replied: true` and that the flag is the vendor's own, not counted from reply messages, so fewer people in `outbound replies` is expected. `person_summary` notes campaign records whose `replied` flag and thread disagree. No count or row changes. The glossary now lists Smartlead's `replied` and `repliedAuto` as messages, which the vendor's analytics page documents. (OUT-158)
