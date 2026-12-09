---
"outbound-sdk": minor
---

The `outbound` CLI reads provider keys from a private env file when the environment variable isn't set, so a key works in every shell an agent opens without editing shell profiles. The file is `$XDG_CONFIG_HOME/outbound/env` or `~/.config/outbound/env`, or the one `--keys-file <path>` names (which replaces the default file). The environment still wins. A file that group or others can read is refused with a `chmod 600` fix, and a missing `--keys-file` is an `Invalid` error. Only the provider variables and `OUTBOUND_SDK_PROVIDER` are read, and no key is ever printed. `outbound mcp` uses the same lookup. `outbound doctor` rows gain `file` and `source` is now `env`, `keys-file` or `default-file`. (GitHub #207, OUT-279)
