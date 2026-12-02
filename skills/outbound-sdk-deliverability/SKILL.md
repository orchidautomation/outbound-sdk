---
name: outbound-sdk-deliverability
description: Audit sending health through outbound-sdk, covering each mailbox's and LinkedIn seat's state, SPF, DKIM, DMARC and MX, block lists, warmup score and warmup spam rate, risk per sending domain, bounce rates per campaign and the senders behind them, senders shared by too many campaigns, and risky campaign settings. Then say what a person should fix in their vendor or DNS. Use when the user asks about deliverability, inbox placement, "are my emails landing in spam", bounces, "which mailboxes are broken", DNS or DKIM, warmup, "is this domain burned", or before scaling volume, for Instantly, Smartlead, HeyReach or EmailBison.
allowed-tools: Bash(npx outbound-sdk *), Bash(outbound *)
---

# The deliverability audit

Find out what is wrong with the sending setup, worst first, and say who fixes what. The SDK only reads. Every fix happens in the vendor's app, at the DNS host, or in the mailbox provider. Each call below is an MCP tool with the same name and input. From a shell, run the same tools with `npx outbound-sdk tool`. Follow the reading rules in the `outbound-sdk-answering` skill.

## The calls

`sender_health` takes `checks`, one answer per check named. Each check costs its own vendor requests, so name the ones the question needs. A full audit names all five:

```sh
export OUTBOUND_SDK_PROVIDER=memory   # demo data; leave this out to read the user's own vendors
npx outbound-sdk tool sender_health --input '{"checks":["status","deliverability","domains","bounces","warmup"]}'
npx outbound-sdk tool sender_capacity --input '{"view":"load"}'
npx outbound-sdk tool settings_audit
```

| Check | Answers | Read first |
| --- | --- | --- |
| `status` | Which senders are paused, disconnected or in error, and the campaigns each one breaks | `senders[].status`, `unhealthy` |
| `deliverability` | SPF, DKIM, DMARC and MX per sender, whether the vendor can sign in, block lists, warmup spam rate | `senders[].problems`, `coverage` |
| `domains` | One risk level per sending domain (`high`, `medium`, `low`, `unknown`) with its reasons | `domains[].risk`, `reasons` |
| `bounces` | Campaigns whose bounce rate is over `max_bounce_rate` (3% unless set), and their senders | the rate as `count` of `of` |
| `warmup` | Senders not ready to send, and why | each sender's reasons |

Then:

- **`sender_capacity` view `load`** finds senders on too many campaigns (`max_campaigns_per_sender`, 3 unless set), active senders on none, and campaigns resting on one sender. A campaign on one sender is one bad DNS record away from stopping.
- **`settings_audit`** flags campaign settings that hurt deliverability, such as open tracking on, no sending window, or a short gap between sends.

For one campaign, pass `"campaign":"<id or name>"` to `sender_health` to check only its senders.

## Coverage before conclusions

A sender that was not checked is not a healthy sender.

- `deliverability.coverage.notChecked` counts senders that were not checked, and `notCheckedByReason` says why: `cap` (the call's request limit), `unsupported` (the vendor does not report health) or `error`. Report it every time: "2 of 40 checked; 38 not checked because of the cap."
- A DNS record the vendor does not report is `null`, not passing. A domain with no DNS record reported has risk `unknown`, never `low`.
- The `warmup` check, by default, judges warmup alone. Its note says DNS and warmup spam were not checked unless `check_health: true` is passed, at one more request per mailbox.
- HeyReach seats are LinkedIn accounts, so they have no DNS or warmup. They appear with their connection state only.

## The report

Worst first. Group by what the person has to do, not by check:

1. **Stopped:** disconnected senders and senders the vendor cannot sign in to. Sending has stopped on them now.
2. **Burning reputation:** a domain at `high` risk, a sender on a block list, SPF or DKIM failing, a warmup spam rate over 10%, and campaigns over the bounce threshold.
3. **Weak setup:** DMARC failing, warmup off or a low score, senders on too many campaigns, campaigns on one sender, and risky settings.
4. **Not checked:** every sender and record left out, with the reason.

Give each line the sender or domain, the number with its base ("25% of warmup emails in spam") and the fix. [references/fixes.md](references/fixes.md) maps each problem to what a person does about it and where.

`--card` prints one check as a readable table, with the sender, ✓ or ✗ for SPF, DKIM, DMARC and MX, sign-in, and spam rate. Draw one card per check: a card from several checks does not cover them all.

```sh
export OUTBOUND_SDK_PROVIDER=memory
npx outbound-sdk tool sender_health --input '{"checks":["deliverability"]}' --card
```

## Never

- Call a sender or domain healthy when it was not checked, or when its records are `null`.
- Tell the user a DNS change, pause or reconnection was made. Name the change and where they make it.
- Judge deliverability from open rates. Opens are unreliable, and the audit itself flags open tracking as a risk.
