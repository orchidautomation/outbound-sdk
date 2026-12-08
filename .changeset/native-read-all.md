---
"outbound-sdk": minor
---

`outbound native <name> --all` reads every page of a cursor-paged native read and returns the merged records in `data.items`, so the caller no longer loops over `next_starting_after`. `--max-pages N` and `--max-records N` stop it early: the answer then has `meta.complete: false`, a note naming the cap, `meta.cursor` to resume with `--all --cursor`, and exit code 3. `--jsonl` writes one record per line. `--all` on a read that is not paged by cursor is refused as `Invalid` before any request. In code, `outbound.native.readAll(name, params, { cursor, max, pages })` returns the same `ListAll` as `listAll`, and a native catalog entry declares its cursor paging with the new optional `paging` field. 26 Instantly reads declare it today; Smartlead, EmailBison and HeyReach page by offset or page number and are not walked yet. (GitHub #211, OUT-275)
