---
"outbound-sdk": minor
---

New `outbound doctor`: shows which vendor key variables are set (never the key, only its last four characters) and checks each found key with one read. It exits 0 when every found key works or none is set, 1 when a key was rejected, and 3 when a key could not be checked. `outbound providers` still exits 0 with no key set. (GitHub #206)
