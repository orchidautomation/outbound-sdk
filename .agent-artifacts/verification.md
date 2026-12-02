### Verification · head 29176fd · CLI

Verifier: real surface: `node packages/outbound-sdk/src/cli/bin.ts` with the memory provider.

The archived repro scripts were read first. They target a stale absolute checkout, so equivalent commands were run against this branch.

Before (on `dd57688`): `OUTBOUND_SDK_PROVIDER=memory node packages/outbound-sdk/src/cli/bin.ts campaigns --search a --limit 1 --provider memory --compact` -> exit 0; one of two matches printed with `meta.complete: true` and no notes; stderr alone said the limit stopped the search.

After (on `29176fd`): `OUTBOUND_SDK_PROVIDER=memory node packages/outbound-sdk/src/cli/bin.ts campaigns --search a --limit 1 --provider memory --compact` -> exit 3; one item printed with `meta.complete: false`, one note, and stderr says one of two matches was returned.

Verified:
- Incomplete `domain_health` -> exit 3, `meta.complete: false`.
- Failed `step_funnel` with `--card`, `--slack-text` and `--slack` -> exit 1, failure remains on stdout, stderr reports `Invalid: step_funnel: campaign is required`.
- Positive `bounce_watch` and `dropped_replies` findings with `--fail-on-findings` -> exit 4; each output contains one finding.
- `tool person` and `tool copy_review` without input -> exit 2, `InputRequired`; their schemas expose the input requirements.
- `person --limit 51` -> exit 1 with an error naming `--limit` and the maximum of 50.
- `npm ci` -> passed.
- Focused CLI tests -> 22 passed.
- `UPDATE_EXAMPLES=1 npm test` -> 2,776 passed, 0 failed; changed CLI examples were regenerated and read.
- `env -u HEYREACH_API_KEY -u INSTANTLY_API_KEY -u SMARTLEAD_API_KEY -u EMAILBISON_API_KEY npm run check` -> passed: lint, typecheck, architecture, shape, fixtures, 2,776 tests, coverage and build. Existing shape warnings remain.

Not run:
- Live provider tests; the CLI behavior was verified offline with the memory adapter. Live proof would require the vendor API keys and `LIVE_TESTS=1 npm run test:live`.

Open decision for Brandon: confirm exit 3 for incomplete answers, exit 4 for positive findings, and the `--fail-on-findings` flag name. The implementation follows the issue's suggested contract pending review.
