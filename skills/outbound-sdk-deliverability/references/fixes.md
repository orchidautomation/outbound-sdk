# Problems and what a person does about them

The left column is how the SDK words the problem: a `problems` entry from the `deliverability` check, a domain `reasons` entry, a `warmup` reason or a `settings_audit` check. The fixes are common practice, not SDK output. The person makes each one in their vendor's app, at their DNS host or with their mailbox provider. Say which, and never say it is done.

## Senders

| Problem | Means | Fix, and where |
| --- | --- | --- |
| `the vendor cannot sign in to this sender` | The vendor's connection to the mailbox failed. It sends nothing. | Reconnect the mailbox in the vendor's app (password changed, app password revoked, OAuth expired) |
| status `disconnected`, `paused` or `error` (check `status`) | The sender is out of rotation | Reconnect or resume it in the vendor's app; until then, campaigns that rely on it slow or stop |
| `SPF record fails` | Receivers cannot confirm the sending service may send for the domain | Add the sending service to the domain's SPF TXT record at the DNS host; keep one SPF record |
| `DKIM record fails`, `DKIM selector not found` | Messages are not signed with a key the domain publishes | Publish the DKIM key the mailbox provider gives, under its selector, at the DNS host |
| `DMARC failing` | No usable DMARC policy for the domain | Publish a `_dmarc` TXT record, starting with `p=none` and a report address |
| `MX record fails` | The domain cannot receive mail, so replies and bounces go nowhere | Restore the MX records at the DNS host |
| `on a block list` | A block list lists the sender or its IP | Stop sending from it, find the cause (list quality, volume), and request delisting from that list |
| warmup spam rate high (`warmup_spam_high`; over 10% unless set) | Warmup emails land in spam | Lower volume, keep warmup on, check DNS; do not add it to campaigns yet |

## Warmup readiness reasons

| Reason | Means |
| --- | --- |
| `warmup_off` | Warmup is not running for this mailbox |
| `score_low` | Warmup score under `min_score` (90 unless set) |
| `score_unknown` | The vendor reports no warmup score |
| `warmup_spam_high` | Too many warmup emails land in spam |
| `dns_failing` | A DNS record fails (only checked with `check_health: true`) |
| `not_active` | The sender is not active |
| `no_daily_limit` | No daily limit is set or reported |

A mailbox with any of these is not ready for campaign volume. The person raises its limit in the vendor only after the reasons clear.

## Domains

`risk` is `high` when a mailbox is on a block list, SPF, DKIM or MX fails, or the warmup spam share is over the threshold. It is `medium` when DMARC fails or a mailbox is disconnected, `low` when none of those hold, and `unknown` when the vendor reports no DNS record for the domain. A `high` domain should send no campaign volume until its reasons clear. Many teams spread volume over several secondary domains so that one burned domain does not stop everything.

## Bounces

A campaign over `max_bounce_rate` (3% unless set) is damaging its senders' reputation. The person:

1. pauses or slows the campaign in the vendor
2. verifies the list with an email verifier before resuming
3. checks whether the bounces share a sender, since `bounces` lists the campaign's senders, and that sender's DNS

## Campaign settings (`settings_audit`)

| Check | Fix in the vendor's campaign settings |
| --- | --- |
| `open_tracking`, `click_tracking` | Turn tracking off; the tracking pixel and rewritten links hurt placement |
| `no_window`, `weekend`, `window_long`, `window_short`, `no_timezone` | Set a weekday sending window in the prospects' timezone |
| `gap_short` | Lengthen the gap between sends |
| `no_daily_limit`, `limit_over_senders` | Set a daily limit the attached senders can carry |
| `reply_does_not_stop` | Turn on "stop on reply" |
| `end_date_passed` | Update or remove the end date |
