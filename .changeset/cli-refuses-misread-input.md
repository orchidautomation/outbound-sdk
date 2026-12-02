---
"outbound-sdk": minor
---

The CLI refuses input it cannot honor instead of answering a different question (OUT-239). **Breaking:**

- A command refuses a positional argument it does not take. `outbound stats <campaign>`, `leads <campaign>` and `replies positive` now fail with `Invalid` and say which flag was meant, instead of printing the whole workspace's numbers marked exact. `campaign A B` is refused too.
- A `--config` file may export only `plugins`, `leadFields` and `rateLimitStore`. Any other key, such as a misspelt `plugin`, is refused, so redact cannot be silently off. A default export that is not an object now says so.
- A list cursor is bound to the filters it was made with and is refused with any other. Cursors issued before this version still resume their listing, without the filter check, so saved sync checkpoints keep working.
- A campaign or list given by part of its name now says which one it matched, in `meta.notes` and on stderr, for `campaign`, `leads`, `replies`, `webhooks` and the tools that take a campaign name.
