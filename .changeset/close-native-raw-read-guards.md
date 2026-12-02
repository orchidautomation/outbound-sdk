---
"outbound-sdk": patch
---

Close the native and raw read guards. A native path parameter that is empty, `.` or `..`, or that steers the request to a path raw would refuse (such as Smartlead `client` with id `api-key`), is refused before any request. Raw now checks every value of a repeated or bracketed query key (`with_passwords[]=true`, `includeWhitelabel=false&includeWhitelabel=true`). HeyReach `GetAllWebhooks` is always sent with `includeCustomHeaders: false`, and a raw request that asks for custom headers is refused. The `redact` plugin returns a webhook's URL as its origin only, because the path and query can hold the shared secret.
