---
"outbound-sdk": patch
---

`exporter()` neutralizes CSV spreadsheet formula injection: string cells that start with `=`, `+`, `-`, `@`, a tab, a carriage return or a line feed get a leading apostrophe before CSV quoting. Numbers such as `-5` stay numeric, phone numbers and signed numbers held as strings (`+15550100`) are left as they are, and `.jsonl` exports are unchanged.
