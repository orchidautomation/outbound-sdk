---
"outbound-sdk": patch
---

Tools, insights, and Smartlead/EmailBison date defaults now read today from the instance's `runtime.now` clock instead of the wall clock. Timestamp range inputs and ISO date parsing now refuse nonexistent calendar days such as `2026-02-30T00:00:00Z` instead of rolling them into March.
