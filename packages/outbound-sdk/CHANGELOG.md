# outbound-sdk

## 0.25.1

### Patch Changes

- 872aa9b: Fix vendor-documentation mismatches found in the 2026-12-27 audit:

  - Smartlead workspace analytics now request `full_data=true` so unique and positive counts are returned.
  - Smartlead day-wise analytics read the documented nested `email_engagement_metrics` shape, and resolve its yearless dates (`"1 Jan"`) within the requested range.
  - Smartlead mailbox health matches rows by `from_email`.
  - Smartlead `GET /leads/{id}` accepts the documented `{ ok, data: [lead] }` wrapped array.
  - Smartlead suspended mailboxes map to `paused`.
  - EmailBison webhook `enabled` maps to `active`.
- 4d18e18: `exporter()` neutralizes CSV spreadsheet formula injection: string cells that start with `=`, `+`, `-`, `@`, a tab, a carriage return or a line feed get a leading apostrophe before CSV quoting. Numbers such as `-5` stay numeric, phone numbers and signed numbers held as strings (`+15550100`) are left as they are, and `.jsonl` exports are unchanged.
- 1b5209d: `redact({ strategy: "hash" })` now tokenizes email addresses and LinkedIn profile URLs from their normalized identifier (lowercased address or `profileSlug`), so a record's `linkedinUrl` or `email` field matches the identifier in its `ref`, `sourceId` and identity `personKey`/`personKeys`. Under one key, `hash` and `mask` give the same token for the same address or profile, and unkeyed hash normalizes the same way.
- b54d398: Tools, insights, and Smartlead/EmailBison date defaults now read today from the instance's `runtime.now` clock instead of the wall clock. Timestamp range inputs and ISO date parsing now refuse nonexistent calendar days such as `2026-02-30T00:00:00Z` instead of rolling them into March.
- 2b54346: `sender_health` and `deliverability_check` keep `recentSends.sent` null with an `unknown.recentSends` reason when any daily row in the 14-day window has an unknown sent count, instead of summing only the known days. `lastSentOn` is null with an `unknown.lastSentOn` reason when an unknown day could have sent more recently, and stays the latest known sent day otherwise.

## 0.25.0

### Minor Changes

- 8b59cbb: Reply counts now say what they count. New `outbound.countUnits`, keyed by provider, reports for `replied`, `repliedTotal`, `repliedAuto`, `repliedAutoTotal` and `positive` whether each is `people` or `messages`, whether the vendor documents it, and whether automatic replies are in `replied`; new optional `Adapter.countUnits` declares it, and a test holds each adapter's declaration to `docs/metric-glossary.md`. `outbound stats` and `outbound campaign --stats` add one sentence per tool to `meta.notes` and standard error. `outbound leads` notes how many listed leads have `replied: true` and that the flag is the vendor's own, not counted from reply messages, so fewer people in `outbound replies` is expected. `person_summary` notes campaign records whose `replied` flag and thread disagree. No count or row changes. The glossary now lists Smartlead's `replied` and `repliedAuto` as messages, which the vendor's analytics page documents. (OUT-158)
- a1b571d: `hotLeads` (`hot_leads`) now finds the leads that only clicked a link, wherever the tool can list them. New lead filter `clicked: true` (`outbound.leads.list({ clicked: true })`) behind the new capability `leads.byClick`: Instantly sends `filter: "FILTER_VAL_LINK_CLICKED"` and keeps only the leads with clicks, and the memory adapter filters exactly. It is `Invalid` together with `interest` or `status`, and `Unsupported` before any request on a tool without `leads.byClick`. `hot_leads` reads the clicked leads, up to `max_leads`, on every default call where `leads.byClick` is declared, except after a lead walk that was not cut short; the read is priced in its cost, and `totals.moreLeadsExist` covers it. On Instantly the default call was 13 requests in the stress-test shape and is now 14. Before, Instantly's default `hot_leads` never read a lead that only clicked, however few leads the account had, and still said its answer was complete. Open-only leads still need `include_engagement_only`. (OUT-36)
- 4e3064e: **Breaking:** with `--jsonl`, stdout now holds only records. The `{ meta, ok }` summary, including `meta.cursor` and `meta.records`, is the last line on stderr, and so is a failure's `{ ok: false, error, meta }` (after its `<code>: <message>` line). Scripts that read the last stdout line should read the last stderr line. Output without `--jsonl` is unchanged. (GitHub #208)
- c1d0114: The `outbound` CLI reads provider keys from a private env file when the environment variable isn't set, so a key works in every shell an agent opens without editing shell profiles. The file is `$XDG_CONFIG_HOME/outbound/env` or `~/.config/outbound/env`, or the one `--keys-file <path>` names (which replaces the default file). The environment still wins. A file that group or others can read is refused with a `chmod 600` fix, and a missing `--keys-file` is an `Invalid` error. Only the provider variables and `OUTBOUND_SDK_PROVIDER` are read, and no key is ever printed. `outbound mcp` uses the same lookup. `outbound doctor` rows gain `file` and `source` is now `env`, `keys-file` or `default-file`. (GitHub #207, OUT-279)
- e301f61: `outbound native <name> --all` reads every page of a cursor-paged native read and returns the merged records in `data.items`, so the caller no longer loops over `next_starting_after`. `--max-pages N` and `--max-records N` stop it early: the answer then has `meta.complete: false`, a note naming the cap, `meta.cursor` to resume with `--all --cursor`, and exit code 3. `--jsonl` writes one record per line. `--all` on a read that is not paged by cursor is refused as `Invalid` before any request. In code, `outbound.native.readAll(name, params, { cursor, max, pages })` returns the same `ListAll` as `listAll`, and a native catalog entry declares its cursor paging with the new optional `paging` field. 26 Instantly reads declare it today; Smartlead, EmailBison and HeyReach page by offset or page number and are not walked yet. (GitHub #211, OUT-275)
- a7e2186: New `outbound doctor`: shows which vendor key variables are set (never the key, only its last four characters) and checks each found key with one read. It exits 0 when every found key works or none is set, 1 when a key was rejected, and 3 when a key could not be checked. `outbound providers` still exits 0 with no key set. (GitHub #206)
- eea75b4: New insight `segment_signals` (`outbound.insights.segmentSignals`, `outbound insight segment_signals`) answers "which kinds of leads in this campaign reply?". It groups one campaign's leads by the value of each usable custom field, by the list they came from and by company domain. Each group reports leads, people who replied (an out-of-office or bounce reply is not a person replying), positive replies, wrong-person and left-company outcomes and rates with 95% intervals; a group under `min_group_size` (default 20) is `insufficient` with counts and no rates. Custom fields that hold objects or arrays, are set on under `min_coverage` of the leads (default 30%) or have more than `max_values` different values are listed as skipped with the reason. It stops at `max_leads` with `meta.complete: false`. It is refused while the redact plugin masks custom fields, so the MCP server lists it only with `--no-redact`. A lead gains two optional fields: `listRef`, the list it came from (only Instantly names one on a campaign's lead, from `list_id`), and `customNonScalar`, the names of custom fields whose vendor value was an object or an array. The memory adapter's reply seed gains `leftCompany`. (OUT-183)
- e98f652: Which campaigns use which mailbox, without one read per mailbox. `outbound senders --with-campaigns` (and `outbound.insights.senderCampaigns`, MCP `sender_capacity` view `map`) lists every sender's campaigns of any status, with the campaign status names, in a few shared requests: on Instantly, 270 mailboxes and 12 campaigns take 10 requests. `campaign <id> --settings` now shows `senderSelection`, the addresses and tags the campaign sends from, and `outbound.campaignSettings.listAll()` (capability `campaigns.settingsList`, Instantly only) lists every campaign's settings. **`sender_load` changes:** `unused` now means attached to no campaign of any status, so a sender used only by a paused or draft campaign is no longer unused; the old meaning, with the campaigns that use each sender, is `unusedInStatuses`. Campaigns that send from one tag are judged as a pool in `pools`, so five campaigns on a tag of 40 senders no longer make all 40 overused. `max_campaigns` of `sender_load` now goes up to 1,000. The native `senderCampaigns` read still returns Instantly's status numbers; `sender(ref).campaigns` and `sender_campaigns` give the names. (GitHub #212, OUT-277)
- c3f36cc: Instantly sender stats over a range longer than 31 days no longer fail with a 400. `stats()` reads the range in windows of at most 31 days and merges them: `by: "day"` joins the rows, `by: "total"` adds the counts (a count missing in any window stays `null`). `meta.notes` says how many windows were read, and the call is refused before its first request when its request cap cannot cover them. New optional `Adapter.statsWindowDays` lets an adapter declare a window by scope. (GitHub #210, OUT-271)
- bcc899c: `lead_runway` and `campaign_trend` follow a client's timezone, as insights do. With `clients({ timezones })`, the pace window of `lead_runway` and the default `to` of `campaign_trend` are the client's local days, and both tools take a `timezone` input (an IANA name or UTC offset minutes) that wins over it. Vendor daily counts cannot be re-cut, so the answer says so in `meta.notes` with `evidence: "derived"`. `timezone` is listed on the `campaigns` (view `trend`) and `lead_runway` MCP tools, which raises the `tools/list` ceiling from 56,000 to 56,500 bytes; insights keep it off the list. With no timezone, answers are unchanged.
- 3b26b1b: `variantTest` now says whether each step's variants went out through the same senders and domains. Each step gets `comparability` (`comparable`, `spillover`, `not_comparable` or `null`) with `comparabilityReasons`, each compared variant gets a `senderMix` (its top senders and domains with their shares), the answer gets `senderSample`, and `totals` gets `winnersInDoubt`. A winner whose variants went out through uneven senders keeps its `verdict`, but its `reason` and the `finding` no longer call it a clear winner, because the gap may come from deliverability, not copy. `comparability` is `null`, with a reason, where the tool's messages do not name their sender, step and variant (everything except Instantly and the in-memory adapter), so it is never `comparable` by default. The significance maths and the verdicts are unchanged.

  New input `max_messages` (default 500, `0` skips the check) caps the read of the campaign's messages, and a sample the cap cuts short is marked incomplete. On Instantly this adds up to 5 requests per call (1 per 100 messages). A caller that compares `reason` or `finding` text for a step in doubt will see it change.

### Patch Changes

- 04045f1: `outbound tool <name> --card`, `--slack-text` and `--slack` on a tool that runs several checks (`sender_health` with more than one entry in `checks`, and `list_hygiene` and `copy_review` by default) now draw one card with a section for each check, each drawn by that check's own card, instead of one wrong card over all of them. `sender_health` with `status` and `deliverability` used to print "Nothing had enough data to check" beside a JSON answer that had the DKIM failure; `list_hygiene --card` printed an empty card. A check that failed shows its failure in its own section. A call with one check, the JSON answer and MCP are unchanged. (OUT-232)
- 148761d: `client_report` keeps what it read when a request cap stops it before the runway phase, instead of throwing it away. Its unusual-days read and the totals of tools left out of `statuses` now go through the same partial-answer path as the campaign reads, so a cap such as `--max-requests 20` or `60` on a combined instance returns the totals of the campaigns it read, `meta.complete: false`, and a note, "A request cap stopped client_report at …", naming the phase that stopped and the campaigns left out. New `campaignsLeftOut` lists them. A section the cap never reached (`anomalies`, `runningOutOfLeads`, `stalled`, `manySkippedLeads`) is `null` with a `leftOut` reason, not `[]`, which read as none. A tool in `toolsLeftOut` whose totals a cap stopped keeps its entry with `counts: null` (also in `period_comparison` and `campaign_ranking`). An uncapped answer is unchanged apart from `campaignsLeftOut: []`. (OUT-280)
- 7583f1a: Refuse any percent-encoded character or control character in a raw path as Invalid, so a secret endpoint cannot be reached by spelling its path differently (OUT-258)
- 739f13b: `alerts()` no longer sends a resolved event, or clears an alert's saved state, from a stale read (one served from an older copy, as `failover()` does). A breach on a stale read still fires, and the next fresh read resolves as before. This covers every rule, including `checkRule`. (OUT-259)

## 0.24.0

### Minor Changes

- ea62460: Alerts are now delivered at least once. With a `dedupe` store, the `alerts` plugin stores a key only after `notify` resolves, so an alert whose notifier failed is sent again on the next run instead of being lost. `outbound.alerts.flush()` resolves when every pending `notify` has settled, so a cron handler can await delivery before it exits. `evaluateCheck` returns `not_checked` with a reason, not `pass`, when the read's `meta` says it was partial or stale and nothing broke the check.
- 524ca9f: Alert dedupe can re-fire after a TTL or snooze, reset a key, and optionally send a resolved event when an observed condition clears. Existing `has/add` stores and alerts without the new options keep their behavior.
- eb428bf: The CLI refuses input it cannot honor instead of answering a different question (OUT-239). **Breaking:**

  - A command refuses a positional argument it does not take. `outbound stats <campaign>`, `leads <campaign>` and `replies positive` now fail with `Invalid` and say which flag was meant, instead of printing the whole workspace's numbers marked exact. `campaign A B` is refused too.
  - A `--config` file may export only `plugins`, `leadFields` and `rateLimitStore`. Any other key, such as a misspelt `plugin`, is refused, so redact cannot be silently off. A default export that is not an object now says so.
  - A list cursor is bound to the filters it was made with and is refused with any other. Cursors issued before this version still resume their listing, without the filter check, so saved sync checkpoints keep working.
  - A campaign or list given by part of its name now says which one it matched, in `meta.notes` and on stderr, for `campaign`, `leads`, `replies`, `webhooks` and the tools that take a campaign name.
- 524ca9f: Clients can declare an IANA timezone or UTC offset by client name, read it with `timezoneOf`, and end one-sided stats ranges on the client's local day. Clients without a configured timezone keep their existing behavior.
- 524ca9f: Add `mailGateways` to `outbound-sdk/insights`: an opt-in helper that labels the recipient domains of `bouncesByRecipientDomain` by mail gateway (Mimecast, Proofpoint, Microsoft 365 and others) from their MX records, and rolls bounces up per gateway. It makes DNS requests only through a resolver you pass in, and only when you call it. The rules are exported as `MAIL_GATEWAY_RULES`.
- 5edb239: The built-in memory and Redis rate-limit stores atomically reserve lane and default buckets together with `reserveMany(groupKey, reservations, now)`. Custom stores may add this optional method to avoid counting a lane slot when the default bucket makes a request wait; existing stores without it remain supported and retain their prior sequential reservation behavior. The Redis store moves lane keys into the shared credential hash slot and migrates active legacy lane counters and pauses when those lanes are next used.

  Vendor retry-after values above 60 seconds are never slept or written to a lane pause: if no earlier deadline stops the call, they fail with `RateLimited`; if the call's deadline is sooner, it stops with a deadline error. Non-MCP CLI commands continue to have no default deadline.
- 524ca9f: Insights follow a client's timezone. With `clients({ timezones })`, a run on one client's campaigns uses that client's local days, and the dated insights take a `timezone` input that wins over it. Event times are re-bucketed. Vendor daily counts cannot be, so the answer says so in `meta.notes` with `evidence: "derived"`. `reply_timing` now returns `timezoneOffsetMinutes: null` when its tables follow a named zone, and its `timezone_offset_minutes` input defaults to `null`, which means 0 without a timezone. With no timezone, answers are unchanged.
- eb428bf: Key the cache, failover and sync stores by credential. Two accounts that share the default workspace label no longer read each other's cached answers, failover answers or sync checkpoints: the keys now include `outbound.credential`, a new one-way fingerprint of the account's key and, for Instantly, its `asWorkspace` target, so one admin key acting as several sub workspaces keeps them apart too (it is `undefined` for an adapter with no secrets, such as `memory`, whose keys do not change). `redact` adds its strategy, fields and a fingerprint of its key to the keys, so an instance that masks never reads an entry an unmasked instance stored. A new `keyScope` on a plugin says what it changes in an answer. A sync checkpoint saved under the old key is read once and moved to the new key, so no saved sync starts again; cache and failover entries under the old keys are not read and expire. An insight answered from cached reads adds `meta.oldestFetchedAt` and a note saying how old the oldest read is.
- 524ca9f: Allow CLI config files to select one adapter or combine several adapters for CLI and MCP reads.
- eb428bf: Restrict redacted person lookups to lead-ref summaries
- 524ca9f: `outbound install` (also `npx -y outbound-sdk install`) sets up outbound-sdk in every coding agent on the `PATH`. Claude Code gets the `outbound-sdk@outbound-sdk` plugin through `claude plugin marketplace add orchidautomation/outbound-sdk` and `claude plugin install`; when the plugin cannot be installed, the skill folders are copied to `~/.claude/skills` and the server added with `claude mcp add` instead, never both. Codex gets the skill folders in `~/.agents/skills` and `codex mcp add outbound -- npx -y outbound-sdk@<version> mcp`, with `env_vars` naming the key variables to forward. Any other agent gets the steps to do it by hand. It takes `--agent`, `--project`, `--dry-run`, `--force` and `--json`, changes nothing on a second run, leaves a skill folder changed by hand and someone else's `outbound` server alone, and names the key variables that are set without reading their values. It writes only local agent config, never anything at a vendor. The package now ships the skills (`skills/`), so they match the installed version. `npm i -g outbound-sdk && outbound install` gives the CLI and the skills; installing the package alone changes nothing in any agent. The repository is also a Claude Code plugin marketplace with one plugin, `outbound-sdk@outbound-sdk`.
- 524ca9f: Alerts name their client, so one job can send each client's alerts to that client's channel. On an instance with `clients()`, `Alert` (and a check's breach) carries an optional `client`, in either plugin order. `outbound.clients.of(recordOrRef)` answers which client a record or a campaign ref belongs to, by the same rules. Plugin writers get `info.clientOf` for the same lookup inside `wrap`.
- eb428bf: Add the `bouncesByRecipientDomain` insight (`bounces_by_recipient_domain` as a tool and CLI command): it groups the leads in scope by the domain of their email address and reports, per domain, how many bounced, with the bounce rate and its 95% interval, worst first. Domains with too few leads are listed apart, and leads whose tool reports no bounce status are counted as unknown, never clean.
- eb428bf: Make CLI exit codes match answers and expose required tool inputs
- 480c2ff: - `insights.anomalies` tests days with no vendor row as zero once the metric has `min_baseline_points` earlier points, and keeps flagged outliers out of later baselines.
  - A capped `pipeline_forecast` returns `high: null` and says “at least about” rather than presenting a capped range.
  - `step_funnel` pluralizes reply and message counts and names unknown totals.
  - EmailBison notes sends tied to steps missing from the current sequence.
- eb428bf: Harden MCP response bounds, budgets, and reply paging
- 524ca9f: Add opt-in partial client rollups with failed-workspace details and incomplete coverage metadata.
- eb428bf: Count raw and native requests in budgets; guard reconciliation with unstable redaction; keep fixture placeholders and notes consistent.

### Patch Changes

- 3ba808c: Keep reply rates at or under 100% and p-values possible (OUT-238). With `from` or `to` set, `campaignRanking`, `channelMix` and `tagRollup` divide replies by messages sent, as `periodComparison` and `clientReport` do, so their windowed rates and intervals change. `campaignRanking` now ranks every campaign on one basis and returns it as `replyRateBasis`. `compareRates` returns `null` instead of `p = 0` when a sample has more successes than trials, and `wilson` returns `null` instead of an interval that leaves out the rate. `periodComparison`, `channelMix` and `variantTest` say that a rate over 100% blocks the test.
- eb428bf: Close the native and raw read guards. A native path parameter that is empty, `.` or `..`, or that steers the request to a path raw would refuse (such as Smartlead `client` with id `api-key`), is refused before any request. Raw now checks every value of a repeated or bracketed query key (`with_passwords[]=true`, `includeWhitelabel=false&includeWhitelabel=true`). HeyReach `GetAllWebhooks` is always sent with `includeCustomHeaders: false`, and a raw request that asks for custom headers is refused. The `redact` plugin returns a webhook's URL as its origin only, because the path and query can hold the shared secret.
- f85c220: Reject malformed npm versions and isolate vendor drift publishing.
- eb428bf: Name unmatchable domain entries when suppression_check returns an incomplete answer
- f434523: Give every LinkedIn profile its own person key (OUT-243). `profileSlug` now keeps every path segment of an old `linkedin.com/pub/<name>/<a>/<b>/<c>` URL, so two people who share a name no longer merge into one `linkedin:<name>` key under `identity()`, `person()` and `redact()`. It also returns `null` for any URL that is not on `linkedin.com` or a subdomain, so `https://tracker.example/?next=linkedin.com/in/someone` no longer gives a key. `/in/` URLs give the same slug as before. `profileSlug` is public, so a `/pub/` URL now returns a slug with `/` in it, for example `sam-placeholder/12/345/678`, where it returned `sam-placeholder`. Redact tokens and person keys derived from `/pub/` URLs change.
- 524ca9f: Document reply polling as a tested example: a checkpoint, at-least-once delivery and backoff. No API change.
- eb428bf: Keep personal data out of side channels. A URL given to a hook, to audit or to tracing no longer holds a percent-encoded email address, or a key in the form `URLSearchParams` writes. The fixtures plugin scrubs `leadEmail` on messages and replies. With `redact`, a page cursor and a webhook event no longer carry a mailbox address, a HeyReach member id or an address inside `externalReference`. `redact` also accepts `"title"` and `"location"` in `fields`, off by default.
- eb428bf: Normalize campaign matching and count reply limits by person
- eb428bf: Correct outbound examples and docs to match current SDK data and provider capabilities.

## 0.23.1

### Patch Changes

- 47e6951: A sync of Instantly leads keeps where the walk ended when the walk spanned several runs and its last run read one page. Before, that checkpoint kept no end, so the next run walked every lead again.

## 0.23.0

### Minor Changes

- 6dc494b: A sync of leads on a tool whose lead listing is in creation order, a new capability `leads.createdOrder` that Instantly declares, goes on from where the last finished walk ended (`Checkpoint.tail`) and reads only the leads created since, instead of walking every lead each run. With nothing new that is one request. `reset` still gives a full walk, for changed and deleted leads. `ListAll` gains an optional `tail`, the last cursor the vendor gave.
- 11a625d: `RateLimitStore` gains two optional methods, `readFactor(key)` and `writeFactor(key, factor)`, so the slowdown after a 429 is shared: a budget reads the saved factor the first time it acquires and writes it each time it changes, so a new process or serverless invocation starts slowed down right after another was throttled. `outbound-sdk/redis` implements both, keeping the factor for 10 minutes. A store without them keeps the factor in memory per process, as before.
- ccba5be: `sync.run` takes `include: ["body"]` for `messages` and `replies`, passed to `listAll`, so synced records carry `bodyText` and `bodyHtml`. Instantly's extra read of a truncated body happens as in `listAll` and counts in `requests`. `include` on another collection is `Invalid` before any request. A new subpath, `outbound-sdk/text`, exports `normalizeBody`, `stripQuotedHistory` and `MessageBody`, the helpers every adapter uses to fill bodies; `normalizeBody`'s second argument now defaults to `true`.
- 7eebc2e: A sync that stops at `maxPages` saves the next page's cursor without fetching that page, so the next run no longer fetches it again. Before, each boundary page was read by both runs: every page twice at `maxPages: 1`. `listAll` takes `pages` to stop after that many pages the same way.
- 7b42b26: A scoped `sync.run` of replies or messages on a vendor that filters them by campaign and by date, such as Instantly, reads the workspace once from the earliest campaign's `since` once every campaign of the scope has finished a run, instead of one request per campaign, and keeps the scope's records here. The walk is held to one page fewer than the campaigns; past that the run goes on campaign by campaign, with a note.

## 0.22.2

### Patch Changes

- 0ea19e5: Instantly `stats({ scope: "step" })` leaves out the row `/campaigns/analytics/steps` returns with `step: null` (sends Instantly could not tie to a step), with a note giving its sends. Before, it came back as a step row with `stepIndex: null`, which cannot be keyed. Those sends stay in the campaign's totals.
- 0ea19e5: A scoped `sync.run` that skips a campaign the tool lists but cannot open now marks it: the entry in `scope.campaigns` has `complete: false` and `skipped: { reason: "cannot-open" }`, and `scope.skipped` lists the skipped refs. Before, the entry read `complete: true` with 0 records and only the note named it. The run's `complete` still leaves skipped campaigns out, so a loop that runs until `complete` ends.

## 0.22.1

### Patch Changes

- 855f433: A scoped `sync.run` skips a campaign the tool lists but cannot open, instead of failing the whole run. On HeyReach, a listed draft whose conversations answer 400 "The campaign you are trying to open does not exist." is skipped with a note naming its ref, keeps no checkpoint, and the other campaigns sync. Any other error still fails the run. Reading that campaign's replies or messages directly (`replies.list({ campaignId })`) now throws `NotFound` instead of `Invalid` (OUT-221).

## 0.22.0

### Minor Changes

- 9442aba: `anomalies` with `campaign: null` runs on an adapter without `stats.workspace` when it has daily stats per campaign (OUT-219). It lists every campaign, whatever its state, up to 500, reads each one's days and adds them up. `meta.evidence` is `derived`, a note says the days are campaigns added up, and `meta.requests` and the cost estimate count the listing and each campaign's read. A listing stopped at 500 makes the answer `complete: false`. With neither workspace nor campaign stats it is still `Unsupported` before any request. An insight's `needsFor` now also receives the instance's capabilities.

  The `person_summary` docs say why it refuses under the `redact` plugin, and how that differs from the `person` tool's masked view (OUT-220).
- 303d9af: A new capability, `stats.byStepDay`, gates a step's stats by day: `campaign(id).stats({ scope: "step", by: "day" })` (OUT-216).

  - An adapter that declares it, such as the memory adapter or your own adapter over stored history, serves a row per step and day. Every vendor adapter declares it `false`, because Instantly, Smartlead and EmailBison report step counts only as totals over a range and HeyReach has no step stats, so the read is `Unsupported` before any request, now from the capability check instead of from inside the adapter.
  - `step_funnel` takes `by_day`, which adds `days`: each day's sends and replies per step, for one more request. It is refused before any request where the adapter lacks `stats.byStepDay`. Without `by_day`, `days` is `null`.
  - **Type change:** `StepFunnel` has a new required field, `days` (`FunnelDay[] | null`). Code that builds a `StepFunnel` by hand, such as a test fixture or a card, must add `days: null`.
  - The Smartlead and EmailBison pages say that neither vendor has a daily read that keeps campaigns apart, so daily stats for every campaign cost one request per campaign (OUT-217).

### Patch Changes

- 980b54d: The memory adapter applies every filter it is declared with (OUT-218). Declared through `capabilities`, `leads.byInterest` keeps only positive leads, `leads.lookupMany` only the listed addresses, `messages.byHand` only outbound messages seeded `byHand: true` (a new `MemoryMessage` field), and `messages.latestOfConversation` only the latest message of each conversation that holds a reply. Before, they were ignored, so an insight such as `hot_leads` over memory data saw records a vendor that filters would have left out. A contract test runs every filter capability against the memory adapter.

## 0.21.1

### Patch Changes

- e36e266: HeyReach webhook events name their message, and the webhooks docs show how to authenticate a vendor that does not sign.

  - A HeyReach message event's `messageRef` is now the ref that sync and `messages.list` give the same message, so `reconcile.events` pairs them instead of counting them `uncheckable`. HeyReach messages have no id, so both sides hash the conversation, the send time, the side and the text, from `conversation_id` and `recent_messages`. An event without those fields keeps `messageRef: null`.
  - The verification page shows a generated secret in the URL path compared with `timingSafeEqual`, for vendors that do not sign, and how that differs from Smartlead's `whsec_` signature.

## 0.21.0

### Minor Changes

- b2871a2: Two capabilities say who filters messages and replies by campaign, and a scoped sync reads once where the vendor cannot (OUT-212).

  - `messages.byCampaign` and `replies.byCampaign` are `"server"` when the vendor filters by campaign, `"client"` when the SDK keeps one campaign's records after reading them all, and `false` when not declared. Nothing is refused. Instantly, HeyReach and EmailBison filter both on their side. Smartlead filters replies, but its activity feed takes no campaign, so its messages are `"client"`.
  - `sync.run("messages", { resolved })` on Smartlead, or any scoped run of a `"client"` collection, now reads the collection once and hands each campaign its own records, instead of reading the whole feed once per campaign on the 10-per-minute activities lane. Each campaign keeps its own checkpoint under the same key as before. A combined instance still syncs campaign by campaign.
- 6ae1d38: `sync.run` and `resolveScope` take `statuses`, which narrows a campaign scope to campaigns in those statuses (OUT-211).

  - `sync.run("leads", { statuses: ["active"], onPage })`, then a run of the other statuses, back-fills active campaigns first and reads no campaign twice. Each campaign keeps the same ref-keyed checkpoint as any scoped run.
  - It works alone or with `campaign_ids`, `tag` and `campaign_name`, and is matched here over the campaign listing. An empty list, an unknown status, or `statuses` with `campaignId` or `resolved` is `Invalid` before any request. `ResolveScopeInput` is exported.

### Patch Changes

- 0854c66: The sync docs now state what SendLens and other callers can rely on (OUT-213, OUT-214).

  - `campaign_name: "*"` is the supported way to mean every campaign, in `sync.run` and `resolveScope`.
  - A scoped or `resolved` sync syncs campaigns in the order of `resolved.campaigns`, so a caller can reorder them, such as active campaigns first.
  - `sync.run` accepts a `resolved` when its `campaigns` is an array and `meta.provider` and `meta.workspaceId` are the instance's. Nothing else is checked. This is unchanged and now pinned by tests.
  - The npm package now includes CHANGELOG.md.

## 0.20.0

### Minor Changes

- 5638cc6: `sync.run` says what of the inbox any run leaves out, names each checkpoint's campaign, and takes a scope found once (OUT-207, OUT-208, OUT-209).

  - Every `SyncResult` has `inboxLeftOut`. An unscoped sync of `replies` on a tool whose inbox holds replies tied to no campaign, such as HeyReach, reads them as `replies.list` does, without `includeInbox`, so it now notes that they were left out and gives `inboxLeftOut: null`, an unknown count, as a scoped run already did. A run with `campaignId` says the same of replies and messages. An unscoped `messages` sync reads the inbox's conversations, so it leaves out `0`. `scope.inboxLeftOut` keeps the same value.
  - A checkpoint of one campaign carries `campaignRef`, the campaign's ref (`provider:workspace:id`, a bare `campaignId` qualified), and `onPage` gets a second argument, `{ campaignRef }`, so a caller can keep one sync row per campaign. Keys are unchanged.
  - `sync.run(collection, { resolved: await resolveScope(outbound, scope), onPage })` syncs those campaigns without finding them again, so syncing several collections of one scope lists its campaigns once. Its `requests` leave out what finding them cost. A `resolved` of another provider or workspace, or one given with `campaignId` or a scope, is `Invalid` before any request. `SyncPage` is exported from `outbound-sdk/sync`.

## 0.19.0

### Breaking changes

- **The MCP and `outbound tool` names that 0.16.0 merged no longer answer (OUT-198).** A `tools/call` or `outbound tool` with an old name, such as `campaign_overview` or `dropped_replies`, is an unknown tool; call the listed tool with its `view` or `checks`, as listed below. `RENAMED_TOOLS` is no longer exported from `outbound-sdk/cli`.
- **`replies.list({ includeInbox: true })` is `Unsupported` where `replies.inbox` is `false` (OUT-197).** Instantly, Smartlead and EmailBison now refuse it, `outbound replies --include-inbox` included, before any request. Leave it out on those tools.

### Minor Changes

- ca6e15e: `replies.list({ includeInbox: true })` is refused as `Unsupported` before any request on an adapter whose `replies.inbox` capability is `false` (OUT-197). Instantly, Smartlead and EmailBison sent the read anyway and ignored the flag. **Breaking** for a caller that passed `includeInbox: true` there, `outbound replies --include-inbox` included: leave it out on those tools.

  - A combined instance now has `replies.inbox` when any member has it, as `messages.byThread` does, and asks only those members for replies outside every campaign. `unanswered_replies` asks for them only where the tool has them.
  - The shared adapter suite now checks every narrowing capability (`leads.byDomain`, `leads.byInterest`, `leads.byStatus`, `leads.lookup`, `leads.lookupMany`, `messages.byHand`, `messages.latestOfConversation`, `replies.inbox`, `senders.healthList`, `stats.bySenders`) on every adapter that declares it false. `replies.inbox` was the only one that let a request through.
- ea4317b: Insight answers say more truthfully what they rest on (OUT-196).

  - `InsightMeta.stale` is `true` when any read behind the answer was an older answer the failover plugin served because the vendor was down, as `ResultMeta.stale` says on that read. A listing walk's `meta.stale` now stays `true` once any of its pages was stale, not only when the last one was.
  - `leadCollisions` and `suppressionCheck` give `totals.collisions` and `totals.violations` of `null`, not 0, when no campaign is in the statuses asked for while others exist (`campaignsRead: 0`, `meta.complete: false`). Their `finding` then says that nothing was checked and how to check the others. A missing count is `null`, never 0.
  - The type docs no longer read as if `lead_runway` were an insight. It is an AI tool (`outbound-sdk/tools`, `outbound mcp`), so `listInsights()` does not list it; `pipelineForecast` and `clientReport` give the same runway state and days.
- 812ae1b: **Breaking for MCP clients and `outbound tool`: the tool names that 0.16.0 merged no longer answer (OUT-198).** 0.18.0 said they would answer until 0.19.0.

  - A `tools/call` or `outbound tool` with an old name is now an unknown tool. Call the listed tool instead: `campaign_overview`, `campaign_ranking` and `campaign_trend` are `campaigns` with `view` `list`, `ranking` or `trend`; `deliverability_check`, `warmup_readiness`, `domain_health` and `bounce_watch` are `sender_health` with `checks` `deliverability`, `warmup`, `domains` or `bounces`; `sender_load` is `sender_capacity` with view `load`; `pipeline_forecast` is `lead_runway` with view `forecast`; `suppression_check` and `lead_collisions` are `list_hygiene` with checks `suppression` or `collisions`; `copy_audit`, `variant_test`, `personalization_gaps` and `copy_reuse` are `copy_review` with checks `audit`, `variants`, `personalization` or `reuse`; `winning_steps` is `step_funnel` with view `winners`; `person_summary`, `cross_channel_lead` and `account_summary` are `person` with view `summary`, `timeline` or `account`; `dropped_replies` is `unanswered_replies`.
  - `RENAMED_TOOLS` is no longer exported from `outbound-sdk/cli`. `initialize` now says, once, which listed tool answers each of those names (such as `bounce_watch is sender_health with checks ["bounces"]`), so an agent that knows a CLI insight name is not stuck, but a call by that name is refused.
  - `--tools` still takes one of those names, to offer the listed tool with only that view or check. The SDK's own tools (`createTools`), the insights and `outbound insight` keep their names.
- fd5a795: Read bounces and HeyReach auto-replies with fixed rules, and keep the rules' own verdict beside the vendor's flag (OUT-195).

  - Messages and replies carry `rule: { autoReply, bounce, reason }`, the fixed rules' verdict, on every adapter that reads received mail. It is kept even when the vendor's flag decides `isAuto`, so a reply the vendor calls a person but a rule calls an out-of-office can be found.
  - New bounce rules: a `mailer-daemon@` or `postmaster@` sender, an `Undeliverable:` or `Delivery Status Notification` subject, and a body such as "could not be delivered" or an SMTP code like `550 5.1.1`. A bounce still sets `isAuto`.
  - HeyReach messages and replies now get `isAuto`, `isAutoSource: "rule"` and `leftCompany` from the fixed rules. HeyReach flags no message as automatic, and its Generic auto-tag mixes an out-of-office with neutral answers.
  - `detectAutoReply`, `detectBounce` and `AUTO_REPLY_WITHIN_MS` are exported, so a caller can run the same rules on its own text.
- 1124a20: A scoped `sync.run` says what of the inbox it left out (OUT-203). HeyReach inbox conversations tied to no campaign cannot be matched to a campaign scope, because a conversation does not name its campaign (checked against HeyReach's docs and live on 2026-11-23). A scoped sync of `replies` or `messages` on a tool with such an inbox now notes that they were left out, and `scope.inboxLeftOut` is `null`, an unknown count; it is `0` where the tool has no inbox or the collection has none.
- 906bb68: `sync.run` takes the campaign scope, and `resolveScope` is public (OUT-202).

  - `outbound.sync.run(collection, { tag | campaign_name | campaign_ids, onPage })` syncs only the scope's campaigns, found before any per-campaign read as every insight finds them. Each campaign keeps its own checkpoint, keyed by its ref, and `maxPages` counts pages across them. The result's `scope` says how the campaigns were found and what each synced. Senders shared by several campaigns are handed out once per run.
  - `resolveScope(outbound, scope)` from `outbound-sdk` returns the campaigns a scope covers, with `meta.tools` saying for each tool whether they were read by id, filtered by the vendor, or matched here.
  - A tag where campaigns carry no tags is `Unsupported`, and a malformed scope, an empty one for `resolveScope`, or a scope with `campaignId` `Invalid`, before any request.
  - `CampaignScopeInput`, `ResolvedScope`, `ResolvedScopeMeta`, `ScopeTool`, `ScopeFilter`, `SyncScopeResult` and `SyncCampaignResult` are exported.
  - **Moving a per-campaign sync to a scope starts those campaigns over (OUT-210).** A checkpoint is keyed by the `campaignId` as given, and a scope gives each campaign's ref (`provider:workspace:id`). A campaign you synced with its bare vendor id, as `campaignId: "12345"`, has no checkpoint under its ref, so the first scoped run walks it again from the start and `onPage` gets its records again: upsert by `ref`, as for any replayed page. A campaign you synced with its ref as `campaignId` keeps its checkpoint. Unscoped runs keep theirs.

### Patch Changes

- 56652cd: A custom insight's input type takes the campaign scope (OUT-204). `defineInsight` already added `campaign_ids`, `tag` and `campaign_name` to the schema at run time, but not to the type, so `runInsight(outbound, definition, { tag: "client-a" })` failed with TS2345 for an input schema of `z.object({})`. It type-checks now, and a scope key of the wrong type is still refused. The scope's keys are exported as `CampaignScopeInput`.
- 63c25a8: HeyReach: a campaign HeyReach lists but can no longer open no longer fails every reply and message listing (OUT-206). HeyReach answers 400 "The campaign you are trying to open does not exist." for a conversation filter naming such a campaign, alone or with others. The adapter now leaves that campaign out of its walk over the workspace's campaigns, and out of the filter that sets apart the inbox's own conversations. Any other 400 still fails the call.
- c8f4a5d: A scoped insight keeps `evidence: "exact"` again when its tag or name was matched on our side (OUT-205). Where the vendor cannot filter its campaign listing, the listing is read whole and the scope's fixed rule picks the campaigns, so `clientReport({ days: 7, tag: "client-a" })` on `memory` with `demoData()` answers `exact`, as in 0.17.0, not `derived`. The note still says the listing was filtered here. A read that is derived for its own reason still makes the answer `derived`.

## 0.18.0

### Minor Changes

- 6b840ea: Filter campaign listings by name and tag (OUT-199). `campaigns.list` and `campaigns.listAll` take `name` (campaigns whose name contains the text, ignoring case) and `tag` (campaigns that carry the tag, ignoring case). Two new capabilities say who filters: `campaigns.byName` and `campaigns.byTag`, each `server`, `client` or `false`.

  - Instantly filters both on its side: `search` for the name, and `tag_ids` after looking the tag up by name.
  - HeyReach filters the name with `keyword`. Its campaigns carry no tags, so `tag` throws `Unsupported` before any request.
  - EmailBison filters the tag with `tag_ids[]`; the name is matched after the listing.
  - Smartlead returns every campaign in one listing, which is then filtered.
  - Instantly campaign listings no longer drop tags: a page of 100 campaigns whose tag assignments filled a page lost the rest (5 of 110 campaigns live), because Instantly's next page of assignments came back empty. Such a page is now read again in halves.
  - The wrapper checks every campaign against both filters whatever the vendor did, so a looser vendor search never widens the answer. An empty `name` or `tag` is refused with `Invalid`.
- 325c86d: A campaign scope on every insight (OUT-200). Each insight takes `campaign_ids`, `tag` and `campaign_name` (an exact name, a glob with `*` and `?`, or `/regex/`), and reads only the campaigns matching every one given, together with its own filters such as `statuses`.

  - The scope is applied before any per-campaign read. Ids are read by id with no listing; a tag or a name is sent to the vendor where it filters its listing (`campaigns.byTag`, `campaigns.byName`), and matched after the listing elsewhere. `meta.notes` says how many campaigns matched and which side filtered.
  - A tag where campaigns carry no tags, such as HeyReach, is refused as `Unsupported` before any request. A malformed scope is `Invalid`.
  - Under a scope no other campaign's rows are read: a `campaign` outside it is refused, replies, senders and leads are read per campaign, and workspace totals are the scope's campaigns added up, each with a note.
  - `client_report`'s own `tag` input is now this scope's `tag`, and `campaign_ids` and `campaign_name` narrow it too.
  - `outbound insight` takes `--campaign-ids`, `--tag` and `--campaign-name`. On `outbound mcp` the three are keys of each insight's `scope`, not inputs of their own.

## 0.17.0

### Minor Changes

- dc90cb1: Say "unknown" instead of a false 0 for unanswered replies, and join one person's email and LinkedIn replies (OUT-178).

  - `droppedReplies` (MCP `unanswered_replies`, old name `dropped_replies`): `totals.dropped` is now `null` while any conversation went unchecked or more replies were left unread, and the new `totals.droppedFound` counts the dropped conversations found, a lower bound. A new `finding` sentence leads with what went unchecked. This follows `suppression_check` and `lead_collisions`. Code that read `totals.dropped` as a number must handle `null`.
  - `reply_samples` with `by: "person"` reads the listed people's leads (one request per lead, or per page of leads), so each row carries `linkedinUrl` as well as `leadEmail`, with `leads` and `tools`. On an instance reading two or more tools, rows that share an email address or LinkedIn profile are joined, so a person who replied by email in one tool and on LinkedIn in another is one row; the answer adds `linkedBy` (the identifier types two or more tools carry, from the leads read and what each vendor fills) and `linkedAcrossTools`, and a note says what joined them or that nothing could. Under redact a profile gets one token in both tools, so masked rows still join. The CLI's `replies --by person` is unchanged.

### Patch Changes

- 0512864: Check most unanswered replies within the MCP time budget on Instantly (OUT-179).

  - A combined instance (`--provider all`) listing replies newest first no longer reads a waiting tool's page again for each page of another tool within one walk. On Instantly with HeyReach, that re-read the second page of replies until Instantly's emails lane was spent, so `unanswered_replies` checked 0 of 18 conversations live. It now holds that page for the rest of the call (`AdapterContext.remember`), and nothing outlives the call.
  - New capability `messages.latestOfConversation` and messages filter `latestOfConversation: true`: only the latest message of each conversation that holds a reply, sent or received. Instantly serves it with `latest_of_thread`; the other adapters do not.
  - `droppedReplies` (MCP `unanswered_replies`) uses that listing to settle every answered conversation without reading it, on each tool of a combined instance that has it, and reads the rest in full, longest waiting first. When the time budget or a request cap stops those reads, a conversation whose latest listed message is the person's reply is still counted as dropped, with `checkedBy: "latest"`, its `hoursWaiting` counted from that reply and a note to read it with `thread_context`.
  - An Instantly read of one conversation, or of the latest emails, ends at a page that is not full, so it no longer spends a request on the empty page Instantly answers after a last page.
  - The old MCP tool names from 0.16.0 now answer until 0.18.0, one release longer than announced: their note in `meta.notes` says "kept until 0.18.0". Nothing is removed in 0.17.0.

## 0.16.0

### Breaking changes

These are minor bumps while the package is below 1.0, but code or scripts that rely on the old behaviour need a change:

- **`outbound mcp` and `createMcpServer` list merged tools** (OUT-168). 36 tools become 23: neighbours answer as one tool picked by `view` or `checks`, such as `campaigns`, `sender_health` and `person`, and `dropped_replies` is now `unanswered_replies`. Every old name still answers as it did until 0.17.0, with a note naming how to call it now; `RENAMED_TOOLS` from `outbound-sdk/cli` maps each one. A client on protocol 2025-06-18 now gets the answer in `structuredContent` and a short summary as the text.
- **The built-in tools answer in camel case** (OUT-166): `reply_rate` is `replyRate`, `runway_days` is `runwayDays` and so on, with no snake case copies. Tool inputs stay snake case. A failing sender's `impact.activeCampaigns` holds campaign refs only, and each campaign appears once in a top-level `campaigns` list.
- **`reply_samples` with `by: "person"` counts people for `limit`** (OUT-169), so the same call can read more replies, and spend more requests, than before.

### Minor Changes

- ea0ac54: Polish CLI and tool rough edges from the 0.12.0 user tests (OUT-169).

  - **`reply_samples` with `by: "person"`**: `limit` now counts people, not messages, so `limit: 20` lists 20 people when that many replied. The walk reads on until the next person's reply, up to 10 messages per person asked for, and `meta.notes` says where it stopped. This changes behaviour: the same call can now read more replies, and more requests, than before. `by: "message"` is unchanged.
  - **`variant_test`** returns a `finding` sentence on every answer. When every step has one variant it says so ("No step has two variants to compare") instead of an empty list with zero totals and nothing else.
  - **Campaign names**: after an exact name (ignoring case), a name with a word that begins with the text is preferred over one that merely contains it, so `UG` no longer matches `Mug buyers` when `UG founders` exists. The refusal for several matches still lists how many and which, and now says a ref also skips reading every campaign.
  - **Dates on the CLI**: `--from`, `--to` and `--since` each take a day (`YYYY-MM-DD`) or an ISO 8601 date and time with its offset, and refuse anything else with one message. `--from`/`--to` given a time count the UTC day it falls on. `--since` no longer accepts forms like `11/10/2026`, which `Date.parse` used to read in local time.
  - **`outbound tools | head`** and any reader that closes the pipe early: the CLI exits 0 quietly instead of printing an unhandled `EPIPE` stack.
  - **`meta.computedAt`** on an insight is when the answer was finished, not when the run started. With `now` passed (meant for tests) it stays that time.
- ea0ac54: `outbound mcp` and `createMcpServer` list fewer, smaller tools, and send each result once (OUT-168). **Breaking for MCP clients**: `tools/list` names change, and the result text is now a summary. Every old name keeps working until 0.17.0.

  - Neighbouring tools are merged into one, picked by `view` (one answer) or `checks` (several, each under `data.<check>`): `campaigns` (campaign_overview, campaign_ranking, campaign_trend), `sender_health` (sender_health, deliverability_check, warmup_readiness, domain_health, bounce_watch), `sender_capacity` (sender_capacity, sender_load), `lead_runway` (lead_runway, pipeline_forecast), `list_hygiene` (suppression_check, lead_collisions), `copy_review` (copy_audit, variant_test, personalization_gaps, copy_reuse), `step_funnel` (step_funnel, winning_steps) and `person` (person_summary, cross_channel_lead, account_summary). `dropped_replies` is now `unanswered_replies`, and `include: "thread"` puts each reply's conversation in its item. With `--provider all` and redact, `tools/list` goes from 36 tools and 84,528 bytes to 23 tools and about 55 KB, and a test keeps it under 56,000 bytes.
  - **Aliases.** A call to any old name runs the tool it was, as it was, with a note in `meta.notes` naming how to call it now. `--tools` and `outbound tool` take old and new names. `RENAMED_TOOLS` from `outbound-sdk/cli` maps each old name to its replacement. The SDK's own tools, insights and CLI insight names are unchanged.
  - **One copy of each result.** A client on protocol `2025-06-18` gets the answer in `structuredContent` and a short summary as the `content` text; an older client still gets the whole answer as text. Every tool declares the answer envelope as `outputSchema` (`OUTPUT_SCHEMA`).
  - **scope.** Every listed tool takes `scope: { provider, workspace }`, and `tag` where the tool can read one campaign tag. `initialize` names what the server reads, says once how to read `meta.complete` and `meta.notes` instead of in every description, and points bulk exports to the CLI's `--jsonl` or the SDK.
  - **person under redact** is always listed: its timeline and account views answer with the masked summary view and a note, instead of the tools being left out.
  - **Shorter descriptions.** Every tool and insight description is at most 600 characters; caveats that apply to one answer now come as notes on that answer. `createTools` and `insightTools` take `answerNote: false` to leave out the shared sentence on `meta.complete`.
- ea0ac54: **Breaking: the built-in tools answer in camel case, like insights, and every record they return names its tool and workspace (OUT-166).** Tool inputs stay snake case: snake case goes in, camel case comes out. A stored tool result from an earlier version keeps the old names, and [cards](/docs/cards) read only the new ones.

  Renamed answer fields, old to new:

  - `campaign_overview`: each campaign's `name` is `campaignName`, as in insights. In `metrics` (also in `winning_steps`): `reply_rate` → `replyRate`, `reply_rate_basis` → `replyRateBasis`, `positive_reply_rate` → `positiveReplyRate`, `bounce_rate` → `bounceRate`, `connections_sent` → `connectionsSent`, `connections_accepted` → `connectionsAccepted`.
  - `winning_steps`: `step_index` → `stepIndex`, `step_number` → `stepNumber`.
  - `reply_samples`: `unique_people` → `uniquePeople`, `unique_threads` → `uniqueThreads`; each reply's `category_source` → `categorySource`, `is_auto` → `isAuto`, `lead_email` → `leadEmail`, `received_at` → `receivedAt`; each `by: "person"` row's `first_at` → `firstAt`, `last_at` → `lastAt`, `lead_email` → `leadEmail`, `thread_ids` → `threadIds`.
  - `lead_runway`: `active_leads` → `activeLeads`, `contacted_per_day` → `contactedPerDay`, `counted_leads` → `countedLeads`, `in_sequence` → `inSequence`, `not_started` → `notStarted`, `runway_days` → `runwayDays`.
  - `compare_clients`: `reply_rate` → `replyRate`.
  - `cross_channel_lead`: each timeline message's `is_auto` → `isAuto`, `sent_at` → `sentAt`; each record's and link's `workspace` → `workspaceId`.
  - `campaign_setup`: `daily_limit` → `dailyLimit`, `daily_new_leads` → `dailyNewLeads`, `end_date` → `endDate`, `gap_minutes` → `gapMinutes`, `plain_text` → `plainText`, `start_date` → `startDate`, `stop_on_auto_reply` → `stopOnAutoReply`, `stop_on_reply` → `stopOnReply`, `track_clicks` → `trackClicks`, `track_opens` → `trackOpens`.
  - `audience_lists`: each list's `created_at` → `createdAt`.
  - `sender_health`: each sender's `daily_limit` → `dailyLimit`, `warmup_enabled` → `warmupEnabled`, `warmup_score` → `warmupScore`.
  - `deliverability_check`: `with_problems` → `withProblems`; `coverage.not_checked` → `coverage.notChecked`, `coverage.not_checked_by_reason` → `coverage.notCheckedByReason`; each sender's `not_checked` → `notChecked`, `checked_at` → `checkedAt`, `warmup_inbox` → `warmupInbox`, `warmup_score` → `warmupScore`, `warmup_spam` → `warmupSpam`, `warmup_spam_rate` → `warmupSpamRate`.
  - A failing sender's `impact` in `sender_health` and `deliverability_check`: `active_campaign_count` → `activeCampaignCount`, `active_campaigns` → `activeCampaigns`, `last_authenticated_at` → `lastAuthenticatedAt`, `last_sent_on` → `lastSentOn`, `recent_sends` → `recentSends`, and the same names as keys of `impact.unknown`.
  - Reply and message text wrapped as untrusted (`reply_samples`, `cross_channel_lead`, `vendor_read`, and `threadContext`'s `snippet`): `untrusted_content` → `untrustedContent`. The `UntrustedContent` type changes with it.

  **Breaking: a failing sender's campaigns are listed once.** `impact.activeCampaigns` now holds campaign refs only, and each campaign appears once in a new top-level `campaigns` list of `sender_health` and `deliverability_check`, with `campaign`, `campaignName`, `provider` and `workspaceId`. Senders in a shared pool used to repeat the same campaigns under every failing sender.

  **Every record says where it came from.** These rows now carry `provider` and `workspaceId` beside their ref: `campaign_overview` campaigns, `reply_samples` replies and `by: "person"` rows, `sender_health` and `deliverability_check` senders, `audience_lists` lists, `cross_channel_lead` timeline messages, and the `campaign_setup` and `lead_runway` answers. `outbound replies --by person` rows (`ReplyPerson`) carry them too: a person whose replies span two tools is one row, which names the first one's, as `leadRef` does.

  **One step id.** A step is `stepIndex` (from 0) with `stepNumber` (from 1) for display, as the naming rule says. The bare `step` on `winning_steps` rows and on insight steps, `stepFunnel`'s `topStep` and `lastStepEarningPlace`, and `personSummary`'s `lastStep` and `repliedSteps` are still there as deprecated copies; removing them is left to its own change. They were due to go in 0.8.0.

### Patch Changes

- ea0ac54: Shorter descriptions for the ops insights (OUT-168). `client_report`, `period_comparison`, `campaign_diagnosis`, `campaign_ranking`, `channel_mix`, `tag_rollup`, `anomalies` and `pipeline_forecast` each describe themselves in under 600 characters. The caveats they dropped are said in the answer where they apply: `period_comparison` and `client_report` add a note when a reply rate falls back to leads contacted, and `channel_mix` and `tag_rollup` add one when every reply rate divides by messages sent.
- ea0ac54: Shorter descriptions for the people insights (OUT-168). Each insight's description is now under 600 characters, and each input's description is one short sentence. The caveats that were cut now appear as notes on the answers they apply to:

  - **`dropped_replies`** says how many replies it set aside as outside every campaign (`totals.notInCampaign`) and that `include_inbox: true` checks them.
  - **`lead_collisions`** says how many people it counted in `totals.pastOverlaps` without listing them while `include_past` is false.
  - **`suppression_check`** says how many block-list matches it counted in `totals.alreadyStopped` because the lead's status is outside `lead_statuses`.
- 4d5f972: An MCP tool call that stops because the vendor's rate window is full, with time left in its budget, now says when to call again instead of "do not call again". Right after one tool used up Instantly's 20 email reads a minute, the next tool used to fail at once with `retryable: false` and advice to ask for less. It is now answered with `retryable: true`, `error.retryAfterMs` and a `next` to call again with the same input once the window frees. Every `RateLimited` tool failure also carries `error.limit` (`vendor`, `call` or `run`), so a model can tell the vendor's limit from a cap of its own, such as `--max-requests`, without reading the message.

## 0.15.0

### Breaking changes

These are minor bumps while the package is below 1.0, but code or scripts that rely on the old behaviour need a change:

- **`campaign_diagnosis` reports a campaign with no active leads as `out_of_leads`** (OUT-174), as `client_report` does. A campaign with no leads at all used to show as `no_recent_sends`.
- **`client_report` can come back partial on Instantly** (OUT-175) when a campaign's skipped leads cannot be counted, where it used to read as complete with only a note.

### Minor Changes

- Instantly fills `progress().skipped`, and `campaign_diagnosis` and `client_report` flag campaigns with many skipped leads (OUT-175).

  - `campaign(id).progress()` on Instantly now counts `skipped`: the leads with status -3 among those Instantly has not contacted (`POST /leads/list` with `FILTER_VAL_NOT_CONTACTED`), at most 50 pages. Past the cap it stays `null` with a note giving the minimum, never a low count.
  - `campaign_diagnosis` gains a `many_skipped_leads` finding, and `client_report` a `manySkippedLeads` section and `check_skipped_leads` actions. Both fire when skipped leads are over `max_skipped_share` (5% by default) of a campaign's leads and at least `min_skipped` (100). This usually means a block list or a duplicate rule keeps out leads meant to be sent to.
  - `client_report` is marked partial, naming the campaigns, when a campaign's skipped leads cannot be counted.

### Patch Changes

- f94de44: `campaign_diagnosis` counts lead runout from active leads only, as `client_report` does (OUT-174).

  - When sends fell or stopped, it now reads only the campaign's active leads where the tool lists them alone (`leads.byStatus`), through the same read `client_report` and `lead_runway` use. A campaign with thousands of finished leads is no longer cut off at `max_leads` before its active ones are counted, so a campaign that ran out of leads is reported as `out_of_leads` instead of `no_recent_sends` or `falling_sends`.
  - An empty listing of active leads means none is left to start, so it reports `out_of_leads`, as `client_report` does.
  - When `max_leads` still stops the read, `notChecked` says that lead runout was not checked and how to raise the cap. So does an adapter that cannot list a campaign's leads.

## 0.14.0

### Breaking changes

These are minor bumps while the package is below 1.0, but code or scripts that rely on the old behaviour need a change:

- **A listing cut off by `--limit` exits 3** (OUT-160). It used to exit 0 while more records existed. A script that treats any non-zero exit as failure should accept 3 or read `meta.complete`.
- **`--card` and `--slack` print without the envelope** (OUT-164). `--card` prints the card as text and `--slack` prints the Slack message's JSON alone, where both used to sit inside the envelope's `data`.
- **`outbound mcp` answers a tool call at a 50-second time budget** (OUT-154). A call that used to run for minutes now returns what it read with `meta.complete: false`, or `RateLimited` from a built-in tool, unless you raise it with `--time-budget <seconds>` or `timeBudgetMs`.
- **`stats({ scope: "sender" })` without an id lists every sender** (OUT-163). It used to fail with `Invalid`; where the vendor cannot list senders' stats it is `Unsupported` before any request.
- **Instantly daily stats rows carry `timezone: "UTC"`** (OUT-167), where they used to carry `null`.

### Minor Changes

- 7595c47: Make the CLI a loader, and the data path say what it costs (OUT-160, OUT-161, OUT-163, OUT-164).

  - **`--jsonl`** on every listing (`leads`, `campaigns`, `senders`, `lists`, `replies`, `tags`, `blocklist`, `webhooks`, `thread`) and on `stats` prints one record per line as each page arrives, then one `{ meta, ok }` line with `meta.records`.
  - **`--cursor`** resumes a listing from the `meta.cursor` an earlier run printed. Pages are read at `--limit`'s size, so a resumed run repeats no record; where it must, `meta.repeats` says how many.
  - **Exit code 3** when `--limit` stops a list while more records exist. This changes behaviour: such a run used to exit 0. A script that treats any non-zero exit as failure should accept 3 or read `meta.complete`.
  - **`leads --since`** keeps the leads created since a time, reading the whole window up to 2,000 by default, as `replies --since` does. Where the vendor cannot filter by date (Instantly's leads), a note says it costs a full walk.
  - **`stats({ scope: "sender" })` without an id** lists every sender and reads them in batches where the vendor allows it (`stats.bySenders`; Instantly, 200 mailboxes a request), instead of failing with `Invalid`. Elsewhere it is `Unsupported` before any request. The CLI's `stats` takes `--scope workspace|campaign|sender` and `--sender ID`.
  - **`SyncResult`** carries `requests`, `throttledMs`, `filter` (`server`, `client` or `none`) and `notes`. A run the SDK filtered after reading every record says so, with its cost.
  - **`--card`** prints the card as text, `--slack-text` as Slack mrkdwn for the composer, and `--slack` the Slack message's JSON alone, without the envelope, so it pipes to a webhook. `toText(card, { style })` in `outbound-sdk/cards` does the same in code. This changes `--card` and `--slack` output, which used to be the card or message inside the envelope's `data`.
  - A card shows every ranked action, such as `client_report`'s, before any other list, so the eight-row cut never hides one.
- 511b164: Link one person across tools honestly (OUT-157, OUT-159).

  - `person()` and `cross_channel_lead` keep each message once. A vendor that uses one lead id in every campaign (Smartlead) no longer repeats a person's timeline once per campaign, and each ref's timeline is read once. `cross_channel_lead` timeline entries name their `campaign` and `is_auto`, and a note says how its counts differ from `person_summary`'s.
  - `person()` returns `links`: per tool, the identifier types it fills, those it can be searched by, and whether it holds the person (`linked`, `absent` or `undetermined`). A tool that can be searched by none of the person's identifier types is `undetermined`, never absent; `cross_channel_lead` and `person_summary` mark that answer incomplete and name the tool.
  - New `outbound.identifiers()` on the identity plugin (no request) and `leadIdentifierCoverage(leads)` from `outbound-sdk/identity` say which identifier types each tool carries and which two or more share. Empty `shared` means no one can be linked across tools.
  - `leadFields` takes a list of candidate custom field names, tried in order, such as `{ linkedinUrl: ["linkedin_profile", "linkedin_url"] }`. `fromEnv` takes `leadFields` and reads `OUTBOUND_LEAD_FIELDS` (JSON), and a CLI or `outbound mcp` config file can export `leadFields`.
  - With no `leadFields.linkedinUrl`, a lead's custom field named like a LinkedIn profile (`linkedin`, `linkedin url`, `linkedin profile` or `linkedin profile url`, ignoring case, spaces, underscores and hyphens) fills `linkedinUrl` when its value is a linkedin.com/in/ URL, so Instantly's `linkedinUrl` grade is now `derived` instead of `false`. An explicit mapping replaces those names.
- 405ea9c: `outbound mcp` keeps a long tool call inside an agent host's timeout (OUT-154).

  - Each tool call has a time budget, 50 seconds by default, counted from when the call arrives; `--time-budget <seconds>` sets another, and `createMcpServer` takes `timeBudgetMs` (`Infinity` for none). A rate-limit wait that would pass it is not started and a read under way is stopped, so an insight answers with what it read, `meta.complete: false` and a note naming the budget and how to get the rest. A built-in tool returns `RateLimited` with the same message. This changes behavior: a call that used to run for minutes now answers at the budget unless you raise it.
  - A `tools/call` with `_meta.progressToken` gets `notifications/progress` every 5 seconds: seconds so far, the budget as `total`, and how long it has waited on rate limits.
  - The server reads messages while a tool call runs: `ping` is answered and `notifications/cancelled` stops the call, which is then not answered. Tool calls still run one at a time. `handle` and `handleLine` take an optional `notify` for progress.
  - Throttle messages name the vendor's published limit apart from the rate this process keeps to, as "Instantly's emails rate limit (20 a minute; this process reads up to 10 a minute)". `ThrottleEvent` gains `declared`, the published windows.
- 3e5264d: Stats rows add `meetingsBooked`, the vendor's count of meetings booked (OUT-162). Instantly fills it from `total_meeting_booked` on one campaign's total and the workspace total; every other row, and every other adapter, has it `null`, and `outbound.fields.metricRow.meetingsBooked` is `false` on Smartlead, HeyReach and EmailBison. `periodComparison` and `clientReport` carry it in each period's numbers and in `change`, never filled from opportunities or positive replies, with a note when it is `null` or counts only some campaigns.
