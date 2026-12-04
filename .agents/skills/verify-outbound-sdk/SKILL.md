---
name: verify-outbound-sdk
description: Prove a change to orchidautomation/outbound-sdk works on the real surfaces a user touches — the built `outbound` CLI, its stdio MCP server, the insights, and the package on Node 22, Bun and Workers — from the unmerged branch, with the in-memory demo adapter and no vendor keys. Use for acceptance of SDK, CLI, MCP or packaging changes, and to reproduce a reported bug. Maintainer tooling, not one of the shipped outbound-sdk-* product skills. Use alongside orchid-work.
---

# Verify outbound-sdk

This is the repository's verify skill (`agent.yaml` `verify`). It drives the package the way a user runs it. It is for people changing this repository; the skills under `skills/` are the product and are not instructions for that work. Follow orchid-work's verify procedure for the record's shape.

Everything here reads. The SDK has no write method, so no step can change anything at a vendor. The one command that writes is `outbound install`, which edits local agent configuration: never run it without `--dry-run`, and only with `HOME` pointing at a throwaway folder.

## Launch

1. From the repository root, on the branch under test: `npm run setup -- --check`. If it reports a problem, run `npm run setup` (it runs `npm ci` with the Node `.node-version` pins).
2. `npm run build`. It builds `packages/outbound-sdk/dist`, copies the skills and loads every subpath. Ready means it prints `Loaded N of N subpath(s)`.
3. Use the build directly, so the code under test is the branch's and not a published copy: `B=packages/outbound-sdk/dist/cli/bin.js`, then `node $B ...`.

Unmerged code runs locally; there is no preview environment to deploy. The demo data needs no key: pass `--provider memory`, or set `OUTBOUND_SDK_PROVIDER=memory` for the MCP server.

Live vendor reads are optional. `npm run test:live` needs `LIVE_TESTS=1` and a key in the environment (`INSTANTLY_API_KEY`, `SMARTLEAD_API_KEY`, `HEYREACH_API_KEY`, `EMAILBISON_API_KEY`). Never print a key. When none is set, write **Not run: live vendor reads (no vendor key in this environment)**.

## Doctor

`node $B version` prints the version in `packages/outbound-sdk/package.json`, and `node $B providers --compact` prints JSON with `"ok":true` and the five providers (`memory` included). Anything else (a stack trace, `Cannot find module`) means the build is stale or failed: rebuild before driving.

## Drive

Pick the features the change touches from [features/README.md](features/README.md). Run each one's command and its failure control, and compare with the expected observation. A change to a vendor adapter also needs that adapter's fixture tests (`node --test packages/outbound-sdk/test/<vendor>/`) because the memory adapter does not exercise vendor mapping.

## Evidence

Write `.agent-artifacts/verification.md` in orchid-work's shape: the head SHA (`git rev-parse HEAD`), the surface (CLI, MCP, insight, runtime), each command, its exit status and a short excerpt of the output, then **Not run** lines. Check `meta.requests` in the JSON: the memory adapter must report `0`, and a call refused for a missing key must report `0` too, which proves it threw before any HTTP request. Do not quote reply bodies or lead emails, even demo ones; counts and refs are enough.

## Cleanup

The CLI and MCP server exit when their input ends; stop only processes you started. Delete a throwaway `HOME` you made. Keep `.agent-artifacts/` (it is gitignored) and `dist/` (rebuilt by every build).
