---
"outbound-sdk": minor
---

**Breaking:** with `--jsonl`, stdout now holds only records. The `{ meta, ok }` summary, including `meta.cursor` and `meta.records`, is the last line on stderr, and so is a failure's `{ ok: false, error, meta }` (after its `<code>: <message>` line). Scripts that read the last stdout line should read the last stderr line. Output without `--jsonl` is unchanged. (GitHub #208)
