---
"outbound-sdk": patch
---

Refuse any percent-encoded character or control character in a raw path as Invalid, so a secret endpoint cannot be reached by spelling its path differently (OUT-258)
