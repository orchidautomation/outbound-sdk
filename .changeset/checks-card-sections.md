---
"outbound-sdk": patch
---

`outbound tool <name> --card`, `--slack-text` and `--slack` on a tool that runs several checks (`sender_health` with more than one entry in `checks`, and `list_hygiene` and `copy_review` by default) now draw one card with a section for each check, each drawn by that check's own card, instead of one wrong card over all of them. `sender_health` with `status` and `deliverability` used to print "Nothing had enough data to check" beside a JSON answer that had the DKIM failure; `list_hygiene --card` printed an empty card. A check that failed shows its failure in its own section. A call with one check, the JSON answer and MCP are unchanged. (OUT-232)
