# Built package on runtimes

Consumers are promised Node 22 and later, Bun, and Cloudflare Workers. CI runs all three; run them locally when a change touches the build, exports, dependencies or anything runtime-specific.

Drive:

```sh
npm run build                      # also loads every subpath on the pinned Node
node scripts/smoke-dist.mjs        # rerun under Node 22 if you have it (fnm exec --using 22)
bun scripts/smoke-dist.mjs         # when Bun is installed
npm run test:workers               # the core and adapter tests inside the Workers runtime
```

Expect `Loaded N of N subpath(s)` from each smoke run and `The package carries N of N skill(s)` from the build, and a passing `test:workers`.

Failure control: the smoke test fails when a subpath does not load or the packed tarball misses a skill. To see it fail, delete one built file (`rm packages/outbound-sdk/dist/redact/index.js`), rerun `node scripts/smoke-dist.mjs`, expect a non-zero exit naming that subpath, then `npm run build` again.

Record a runtime you could not run (no Node 22 or Bun installed) as **Not run**, with the reason; CI runs it on the pull request.
