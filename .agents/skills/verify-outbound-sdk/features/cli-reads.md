# CLI reads

Drive:

```sh
node $B campaigns --provider memory --compact
```

Expect exit 0 and one JSON line with `"ok":true`, two campaigns (`Q4 SaaS founders`, `Agency owners`), each carrying `provider`, `workspaceId` and a `memory:default:` ref, and `"meta":{..."requests":0...}`.

Failure controls (a blanket refusal can't pass both, and a broken guard can't pass either):

```sh
node $B campaigns --provider memory --status bogus      # exit 1, error.code "Invalid", names the allowed statuses
env -u INSTANTLY_API_KEY node $B campaigns --provider instantly   # exit 1, error.code "Unauthorized", meta.requests 0
```

The second proves a missing key fails before any HTTP request.
