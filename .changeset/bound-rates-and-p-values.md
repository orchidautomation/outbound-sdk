---
"outbound-sdk": patch
---

Keep reply rates at or under 100% and p-values possible (OUT-238). With `from` or `to` set, `campaignRanking`, `channelMix` and `tagRollup` divide replies by messages sent, as `periodComparison` and `clientReport` do, so their windowed rates and intervals change. `campaignRanking` now ranks every campaign on one basis and returns it as `replyRateBasis`. `compareRates` returns `null` instead of `p = 0` when a sample has more successes than trials, and `wilson` returns `null` instead of an interval that leaves out the rate. `periodComparison`, `channelMix` and `variantTest` say that a rate over 100% blocks the test.
