---
"outbound-sdk": minor
---

`variantTest` now says whether each step's variants went out through the same senders and domains. Each step gets `comparability` (`comparable`, `spillover`, `not_comparable` or `null`) with `comparabilityReasons`, each compared variant gets a `senderMix` (its top senders and domains with their shares), the answer gets `senderSample`, and `totals` gets `winnersInDoubt`. A winner whose variants went out through uneven senders keeps its `verdict`, but its `reason` and the `finding` no longer call it a clear winner, because the gap may come from deliverability, not copy. `comparability` is `null`, with a reason, where the tool's messages do not name their sender, step and variant (everything except Instantly and the in-memory adapter), so it is never `comparable` by default. The significance maths and the verdicts are unchanged.

New input `max_messages` (default 500, `0` skips the check) caps the read of the campaign's messages, and a sample the cap cuts short is marked incomplete. On Instantly this adds up to 5 requests per call (1 per 100 messages). A caller that compares `reason` or `finding` text for a step in doubt will see it change.
