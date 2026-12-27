# Smartlead API research

> This is the research record the Smartlead adapter was written from. The companion files it mentions (`endpoints.json`, `limits.json`, the full `fixtures/` set) were working files and are not in this repository; the fixtures used by the tests are in `fixtures/smartlead/`.

Fetched 2026-11-14 from public documentation only. No API calls were made and no credentials were used.

## Read this first: how reliable the docs are

Smartlead has three public sources and they disagree with each other.

| Source | What it is | Reliability |
| --- | --- | --- |
| `api.smartlead.ai` (Mintlify; `llms.txt`, `llms-full.txt`, 262 pages) | Current reference. | URLs, methods and parameters look reliable. Response examples are mixed: some are real ("Actual from API"), many are illustrative or placeholders (`{"ok": true, "data": []}`). Several endpoints have two pages with different response shapes. The "core" and "guides" pages contradict the reference pages. |
| `helpcenter.smartlead.ai` (`.md` per article, updated Oct to Nov 2026) | Support articles. | Most recent and most specific on rate limits, API keys, plan gating and webhook signing. |
| `help.smartlead.ai` Notion pages ("API Documentation [DEPRECATED]", "Webhook Guide Updated") | Original docs. | Marked deprecated, but the examples look like captured responses and the webhook guide is still linked from a help-center article updated 2026-11-12. |

There is no OpenAPI spec. `https://api.smartlead.ai/api-reference/openapi.json` returns the Mintlify sample "Plant Store" spec, not Smartlead's API.

Everything below marks which source a claim rests on. **Envelope shapes for several read endpoints are UNVERIFIED** and the adapter should accept both documented shapes until checked against a live key.

## Basics

- **Base URL:** `https://server.smartlead.ai/api/v1`. A legacy `/api/...` prefix exists "for backward compatibility"; do not use it.
- **Auth:** `api_key` query parameter on every request, e.g. `GET /campaigns/?api_key=<key>`. The help center states: "The key must be sent in the URL. A key sent in a request header is not accepted." The api.smartlead.ai authentication page also claims the key can go in a POST/PATCH body; UNVERIFIED and not needed.
- **Key types:**
  - Admin keys: account-wide, up to 25 per account, all share one rate-limit pool.
  - Client keys: scoped to one client (sub-account), own rate limit. Some endpoints reject client keys with `401` (lead search, lead campaign overview, sequence details, get client by id, assign client). `GET /campaigns/{id}` "additionally filters by client_id" for client keys.
- **Plan gating:** API access is "available on the Pro plan and higher. On Base and Popular plans, API Key Management is hidden." Wrong plan returns the text `API Key access denied`. Client workspaces are plan-gated too (listed under "not included" on lower plans; "3 client workspaces included" on Unlimited Prime).
- **Versioning:** only `v1`. No version header, no dated versions.
- **Sister services on other hosts**: `smartdelivery.smartlead.ai`, `prospect-api.smartlead.ai`, `smart-senders.smartlead.ai`, `smartservers.smartlead.ai`. Their reads are in the native catalog; see "Endpoint inventory" below.
- **IDs:** three different ids matter. `lead.id` (global lead), `campaign_lead_map_id` (a lead inside one campaign; also called `email_lead_map_id`, `sl_email_lead_map_id`, "lead map id", `lastSeenEclmId`), and `stats_id` (one sent email).
- **Timestamps:** ISO 8601, shown as UTC (`Z` or `+00:00`) in every example.

## 1. Campaigns

### List campaigns: `GET /campaigns/`

- Params: `client_id` (number), `include_tags` (boolean, default false).
- **No pagination.** Returns every campaign, newest first. No server-side status filter, and no name or tag filter either (re-read 2026-11-23, https://api.smartlead.ai/api-reference/campaigns/get-all), so `campaigns.byName` and `campaigns.byTag` are `client`: the wrapper filters the one listing (OUT-199). `client_id` filters by Smartlead client, which the SDK does not expose.
- Envelope: **bare array** (the docs stress "direct array of campaign objects (not wrapped)").
- Fields: `id`, `user_id`, `created_at`, `updated_at`, `status`, `name`, `track_settings` (array), `scheduler_cron_value` (`tz`, `days`, `startHour`, `endHour`), `min_time_btwn_emails`, `max_leads_per_day`, `stop_lead_settings`, `schedule_start_time`, `enable_ai_esp_matching`, `send_as_plain_text`, `follow_up_percentage`, `unsubscribe_text`, `parent_campaign_id` (non-null means this is a subsequence), `client_id`, `tags[]` (`tag_id`, `tag_name`, `tag_color`; only with `include_tags=true`).

### Get campaign: `GET /campaigns/{campaign_id}`

- Params: `include_tags`.
- Envelope UNVERIFIED. Legacy docs show a bare campaign object; the new example shows `{ "success": true, "data": {...} }` with fields (`sending_limit`, `total_leads`, `leads_contacted`, `leads_replied`) that appear nowhere else. The new page's prose says it returns a "single campaign object with all 18 CAMPAIGN_ATTRIBUTES fields", which matches the bare list shape.
- Also documents `auto_pause_domain_leads_reply_categories` (`null` or `{ category_ids: number[], include_uncategorised: boolean }`).

### Status values

| Value | Meaning | Where documented |
| --- | --- | --- |
| `DRAFTED` | Created, not started | reference pages, legacy docs |
| `ACTIVE` | Sending | all |
| `PAUSED` | Temporarily stopped | all |
| `STOPPED` | Permanently stopped | all |
| `ARCHIVED` | Hidden from active list | reference pages |
| `COMPLETED` | All leads processed | legacy docs, analytics-by-date page, core page |

The reference list page omits `COMPLETED`; the core page spells the draft state `DRAFT`. Treat the enum as the union of the six and map unknown values defensively. The write endpoint uses different verbs (`START`, `PAUSED`, `STOPPED`, `ARCHIVED`), which is irrelevant to a read-only SDK. `GET /analytics/campaign/status-stats` shows a `STARTED` status in its example, likely illustrative.

Other enums: `track_settings` values `DONT_EMAIL_OPEN`, `DONT_LINK_CLICK` (legacy also `DONT_REPLY_TO_AN_EMAIL`); `stop_lead_settings` values `REPLY_TO_AN_EMAIL`, `OPENED_EMAIL`, `CLICKED_LINK`, `NEVER` (legacy spells them `OPEN_AN_EMAIL`, `CLICK_ON_A_LINK`).

### Campaigns for a lead: `GET /leads/{lead_id}/campaigns`

Legacy docs only. Bare array of `{ id, status, name }`.

## 2. Sequences, steps, variants

`GET /campaigns/{campaign_id}/sequences`. No params beyond `api_key`.

- Envelope UNVERIFIED: page says "Response Format: array"; its example wraps it as `{ success, data: [...] }`; legacy shows unwrapped sequence objects.
- Step fields: `id`, `created_at`, `updated_at`, `email_campaign_id`, `seq_number` (1-based), `subject`, `follow_up_subject` (inherited subject for same-thread follow-ups; `null` when the step has its own), `email_body` (HTML), `seq_delay_details`, `sequence_variants[]`.
- Delay: the response field list says `seq_delay_details.delayInDays`; the write payload uses `seq_delay_details.delay_in_days`. Neither GET example shows the field. UNVERIFIED which casing comes back.
- Variant fields (legacy): `id`, `created_at`, `updated_at`, `is_deleted`, `subject`, `email_body`, `email_campaign_seq_id`, `variant_label` ("A", "B", "C"). The new example uses `variant_name` ("Variant A") instead. `sequence-analytics` uses `variant_label`, so `variant_label` is the better bet.
- When variants exist the step-level `subject` / `email_body` can be empty strings and the copy lives in the variants.
- An empty `subject` on step 2+ means "send in the same thread".
- Step types beyond email exist: `sequence-analytics` returns `seq_type` (e.g. `EMAIL`), `seq_schedule_type` (`IMMEDIATE`; lead search mentions `MANUAL` / `AUTO`), `linkedin_stats`, `manual_step_stats`.

## 3. Senders (email accounts)

### List: `GET /email-accounts/`

- Pagination: `offset` (default 0), `limit` (default 100, **max 100**). No total and no next marker; stop when a page is shorter than `limit`.
- Filters: `isInUse`, `emailWarmupStatus` (`ACTIVE` | `INACTIVE`), `isSmtpSuccess`, `isWarmupBlocked`, `esp` (`GMAIL` | `OUTLOOK` | `SMTP`), `username` (partial), `client_id`, `fetch_campaigns=true` (adds `campaign_ids[]`).
- Envelope: bare array.
- Fields: `id`, `created_at`, `updated_at`, `user_id`, `from_name`, `from_email`, `username`, `type` (`GMAIL` | `OUTLOOK` | `SMTP`; legacy adds `ZOHO`), `client_id`, `campaign_count`, `message_per_day` (daily limit), `daily_sent_count`, `minTimeToWaitInMins`, `is_smtp_success`, `is_imap_success`, `smtp_failure_error`, `imap_failure_error`, `smtp_host`, `smtp_port`, `smtp_port_type`, `imap_host`, `imap_port`, `imap_port_type`, `imap_username`, `is_different_imap_account`, `signature`, `custom_tracking_domain`, `bcc_email`, `different_reply_to_address`, `tags[]`, `warmup_details`.
- `warmup_details` (list): `status` (`ACTIVE` | `INACTIVE` | `PAUSED`), `total_sent_count`, `total_spam_count`, `warmup_reputation` (string such as `"95%"`), `warmup_key_id`, `warmup_created_at`, `reply_rate`, `blocked_reason`. Can be `null`.
- **Security:** the response includes `password` and `imap_password` (base64 in the list, decoded in get-by-id). The SDK must drop these fields and never log raw responses.
- There is no single "status" field. Derive it from `is_smtp_success`, `is_imap_success` and `warmup_details.status`.

### Get: `GET /email-accounts/{email_account_id}/`

Same fields plus extended `warmup_details`: `id`, `created_at`, `warmup_max_count`, `warmup_min_count`, `is_warmup_blocked`, `max_email_per_day`, `warmup_reputation` (shown as number `95` here, string `"95%"` / `"100%"` in the list and legacy docs; handle both). `warmup_key_id` is a number in the new example and a string (`"brass-sleep"`) in legacy. Note the trailing slash in the documented path. Param `fetch_campaigns`.

### Warmup stats: `GET /email-accounts/{email_account_id}/warmup-stats`

Last 7 days, no params. Field names UNVERIFIED:

- Legacy: `id`, `sent_count`, `spam_count`, `inbox_count`, `warmup_email_received_count` (all strings), `stats_by_date[]` of `{ id, date, sent_count, reply_count, save_from_spam_count }`.
- New docs: `total_sent`, `spam_count`, `reputation_score`, `daily_stats[]` of `{ date, sent, spam, delivered, opened, replied }`.

### Per campaign: `GET /campaigns/{campaign_id}/email-accounts`

Param `include_tags`. Envelope UNVERIFIED (legacy bare array of full account objects without passwords; new example `{ ok, data: [...] }` with invented-looking fields such as `"warmup_reputation": "excellent"`).

No LinkedIn accounts or seats are exposed by this API.

## 4. Leads

There is **no global "list all leads" endpoint**. Leads are listed per campaign, looked up by email or id, or reached through lead lists.

### List per campaign: `GET /campaigns/{campaign_id}/leads`

- Pagination: `offset` (default 0), `limit` (default 100, **max 100**). Response echoes `offset`, `limit` and gives `total_leads` (a **string** in the newer example, a number in legacy).
- Filters: `status`, `lead_category_id`, `emailStatus` (`is_opened`, `is_clicked`, `is_replied`, `is_bounced`, `is_unsubscribed`, `is_spam`, `is_accepted`, `not_replied`, `is_sender_bounced`), `created_at_gt`, `last_sent_time_gt`, `event_time_gt` (ISO 8601).
- Envelope: `{ total_leads, offset, limit, data: [...] }`.
- Row: `campaign_lead_map_id`, `lead_category_id` (null when uncategorized), `status`, `created_at`, `lead` object with `id`, `email`, `first_name`, `last_name`, `phone_number`, `company_name`, `website`, `location`, `linkedin_profile`, `company_url`, `custom_fields` (free-form object), `is_unsubscribed`, `unsubscribed_client_id_map`.
- A duplicate doc page (`campaigns/get-leads`) shows a different envelope (`{ total, leads }` with `category_name`, `email_stats`). It conflicts with both the other page and legacy; treated as wrong.

### Lead status values

`STARTED` (scheduled, first email not sent), `INPROGRESS` (at least one email sent), `COMPLETED` (sequence finished or replied), `PAUSED`, `STOPPED`, `BLOCKED` (bounced or on the block list). `BLOCKED` is accepted by the search endpoint and listed in legacy docs but not in the list endpoint's filter values. Inactive mappings in `campaign-overview` return the literal string `"XXX"` for status and several other fields.

### Search (POST-for-read): `POST /campaigns/{campaignId}/leads/filter`

Admin key only. Body filters (`searchText`, `leadStatuses[]`, `emailStatuses[]`, `leadCategoryIds[]`, `emailAccountIds[]`, `sequenceNumbers[]`, `statusFilter`, `fieldSet`...). **Cursor pagination**: send the previous response's `lastSeenEclmId` as `lastSeenLeadId`; `limit` default 25, max 100; ordered by lead map id ascending. Response `{ leads, lastSeenEclmId, lastSeenReplyTime?, count }`. With `fieldSet: "active_table"` rows add `next_timestamp_to_reach`, `last_sent_time`, `latest_reply_time`, `email_campaign_seq_id`, `lead_category_id`, `lead_category { id, name }`, `latest_email_stats`, `latest_reply_stats`, `matched_status_stats`.

### Lookups

- `GET /leads/?email=` returns the lead plus `created_at` and `lead_campaign_data[]` (`campaign_lead_map_id`, `campaign_id`, `campaign_name`, `client_id`, `client_email`, `lead_category_id`). Returns `{}` with HTTP 200 when not found.
- `GET /leads/{lead_id}`: example looks illustrative. UNVERIFIED.
- `GET /leads/{leadId}/campaign-overview` (admin key only): `{ ok, message, data }` with `email_campaign_leads_mappings[]` (`id` = lead map id, `status`, `lead_category_id`, `revenue`, `current_seq_num`, `next_timestamp_to_reach`, `email_campaign_id`, `email_account_id`, `is_active`, `email_campaign { id, name, status, sequence_count }`). Numeric ids come back as strings here.
- `GET /leads/{leadMapId}/sequence-details` (admin key only; optional `campaignId`): per-step send status (`status`, `sent_time`, `status_message`, `email_campaign_seq_id`).
- `GET /campaigns/{campaign_id}/leads-export`: CSV with `open_count`, `click_count`, `reply_count`, `category`, `is_interested`, `last_email_sequence_sent`.
- `GET /lead-list/` (lead lists): `{ ok, data: [ { id, name, lead_count, created_at } ] }`, `limit` / `offset` with no documented maximum.

Custom fields: free-form `custom_fields` object on the lead. Help center: up to 200 custom fields per lead (legacy said 20).

## 5. Messages (sent and received)

Bodies **are** returned by the endpoints below.

### Per lead: `GET /campaigns/{campaign_id}/leads/{lead_id}/message-history`

- Params: `event_time_gt` (ISO 8601), `show_plain_text_response` (boolean).
- Envelope UNVERIFIED. Legacy (and the webhook `history` array, which has the same item shape): `{ history: [ { type: "SENT" | "REPLY", message_id, stats_id, time, email_body, subject } ], from, to }`. `subject` is absent on replies. New example `{ messages: [ { id, subject, direction, sent_at, ... } ] }` looks illustrative.
- `lead_id` is the global lead id, not the map id.

### Bulk (POST-for-read): `POST /campaigns/{campaign_id}/message-history-for-leads/bbfbdsFGHlBr76ruhjvh6fhHL`

The random-looking suffix is literally part of the documented path. Body `{ "lead_ids": [..] | null }` (null = all leads), query `event_time_gt`. Response keyed by lead id; item shape UNVERIFIED.

### Per campaign, one row per sent email: `GET /campaigns/{campaign_id}/statistics`

- Pagination `offset`, `limit` (default 100, **max 1000**); response `{ total_stats (string), data, offset, limit }`.
- Filters: `email_sequence_number` (1 to 20), `email_status` (`opened` | `clicked` | `replied` | `unsubscribed` | `bounced`), `sent_time_start_date`, `sent_time_end_date` (format `2023-10-16 10:33:02.000Z`).
- Row (legacy + new field list): `lead_name`, `lead_email`, `lead_category`, `sequence_number`, `email_campaign_seq_id`, `seq_variant_id`, `email_subject`, `email_message`, `sent_time`, `open_time`, `click_time`, `reply_time`, `open_count`, `click_count`, `is_unsubscribed`, `is_bounced`, plus `is_opened`, `is_clicked`, `is_replied`, `sender_bounce` in the new field list.
- The two api.smartlead.ai pages for this URL show aggregate-looking examples that contradict their own field list. Envelope UNVERIFIED; legacy shape judged correct.
- No lead id in the row; join on `lead_email`.

### Across all campaigns: `GET /campaigns/all-leads-activities`

- Pagination `offset`, `limit` (default 100, **max 1000**); response `{ data, hasMore }`.
- Date filters `event_time_from`, `event_time_to` (ISO 8601 or `YYYY-MM-DD`; `to` requires `from`).
- **Dedicated limit: 10 requests / 60 s.**
- Row: `lead_id`, `email_lead_map_id`, `campaign_id`, `campaign_name`, `campaign_status`, `status`, `current_seq_num`, `created_at`, `activities[]` of `{ stats_id, message_id, subject, email_body, sent_time, from_email, to_email, email_seq_number, open_count, click_count, click_details, reply_details { time, reply_email_body, message_id } | null, thread_replies[] }`.
- This is the best incremental sync source for messages and replies. A duplicate doc page shows a flat event shape (`activity_type`, `event_time`); treated as wrong.

## 6. Replies and categories

### Category list: `GET /leads/fetch-categories`

Bare array of `{ id, name, sentiment_type, created_at }`. `sentiment_type` is `positive`, `negative` or `null`. Global categories have low ids and are read-only; custom categories have higher ids. Legacy lists the global set as: 1 Interested, 2 Meeting Request, 3 Not Interested, 4 Do Not Contact, 5 Information Request, 6 Out Of Office, 7 Wrong Person. The new example shows different names for ids 2 and 3, so **do not hardcode ids; always fetch the list** and use `sentiment_type` for "positive".

A lead has one category per campaign (`lead_category_id` on the campaign-lead mapping). It reflects the most recent categorization and is mutable, which changes historical "positive" counts.

### Master inbox (all POST-for-read)

| Endpoint | Purpose |
| --- | --- |
| `POST /master-inbox/inbox-replies` | All replies. Query `fetch_message_history` (default false). |
| `POST /master-inbox/unread-replies` | Unread only |
| `POST /master-inbox/sent` | Sent emails |
| `POST /master-inbox/important`, `/assigned-me`, `/archived`, `/snoozed`, `/reminders`, `/scheduled`, `/views` | Other folders |
| `GET /master-inbox/{id}` | One thread; `id` is the `campaign_lead_map_id` |
| `GET /master-inbox/untracked-replies` | Replies not matched to a lead; `limit` 1 to 100 (default 20), `offset`, `fetchBody`, `fetchAttachments`, `from_email`, `to_email`, `subject_line` |
| `GET /master-inbox/reply-status?message_id=` | Delivery status of a reply sent through the API |

- Body: `offset` (default 0), `limit` (default 20, **max 20**), `filters`, `sortBy` (`REPLY_TIME_DESC` default, `SENT_TIME_DESC`).
- `filters`: `search` (max 30 chars), `leadCategories { unassigned, isAssigned, categoryIdsIn[<=10], categoryIdsNotIn[<=10] }`, `emailStatus` (`Opened`, `Clicked`, `Replied`, `Unsubscribed`, `Bounced`, `Accepted`, `Not Replied`), `campaignId` (max 5 on inbox-replies and unread; max 15 on sent), `emailAccountId` (max 20 on inbox-replies, 10 on unread), `campaignTeamMemberId`, `campaignTagId`, `campaignClientId` (max 10 each), `replyTimeBetween` (`[startISO, endISO]`).
- Response example `{ messages, total_count, offset, limit }`. **The item shape in the docs looks illustrative (ids like `msg_xyz789`); UNVERIFIED.** Do not model item fields from it without a live check.
- Page size 20 makes the master inbox slow for bulk sync. Prefer `all-leads-activities` or per-campaign `statistics?email_status=replied` plus `message-history`.

No sentiment score beyond category `sentiment_type`. Out-of-office is a category; `analytics-by-date` exposes `non_ooo_reply_count`.

## 7. Analytics

### Per campaign totals: `GET /campaigns/{campaign_id}/analytics`

Bare object, counts as **strings** (legacy docs and help-center article 122): `id`, `user_id`, `created_at`, `status`, `name`, `sent_count`, `open_count`, `click_count`, `reply_count`, `block_count`, `total_count`, `drafted_count`, `bounce_count`, `unsubscribed_count`, `sequence_count`, `unique_open_count`, `unique_click_count`, `unique_sent_count`, `tags[]`, `client_id`, `client_name`, `client_email`, `parent_campaign_id`, `campaign_lead_stats { total, blocked, stopped, completed, inprogress, notStarted, paused, interested, unsubscribed_count }` (the last three are from article 122), plus `send_as_plain_text` and `track_settings`. `campaign_lead_stats.interested` is the positive count (leads in a positive-sentiment category). The api.smartlead.ai pages for this URL show only placeholders.

Article 122's rate formulas: open rate = `unique_open_count / unique_sent_count`; reply rate = `reply_count / unique_open_count`, or `/ unique_sent_count` for plain-text or open-tracking-off campaigns; positive reply rate = `campaign_lead_stats.interested / reply_count`.

### Per campaign, date window: `GET /campaigns/{campaign_id}/analytics-by-date`

- Params: `start_date`, `end_date` (`YYYY-MM-DD`, required), `time_zone` (IANA, default `UTC`). **Range max 30 days**; wider returns 400 `{"error": "Invalid start_date & end_date range. Date difference should be max of 30days."}`.
- Returns one totals object for the window, **not per-day rows**. Per-day data needs one call per day.
- Fields (all strings): `sent_count`, `unique_sent_count`, `open_count`, `unique_open_count`, `click_count`, `unique_click_count`, `reply_count` (excludes ignored replies), `total_reply_count`, `non_ooo_reply_count`, `block_count`, `bounce_count`, `unsubscribed_count`, `total_count` and `drafted_count` (both lifetime, not windowed), plus `id`, `user_id`, `created_at`, `status`, `name`, echoed `start_date`, `end_date`.
- `GET /campaigns/{campaign_id}/top-level-analytics-by-date` (same date params) documents `sender_bounce_count`; response otherwise undocumented.

### Per step and variant: `GET /campaigns/{campaign_id}/sequence-analytics`

`start_date`, `end_date` required, **ISO 8601 datetimes** here (not `YYYY-MM-DD`), `time_zone`. Response `{ ok, data: { campaign_id, sequences[] } }`; each sequence has `total_stats` and `variants[].stats` with `sent_count`, `open_count`, `click_count`, `reply_count`, `bounce_count`, `sender_bounce_count`, `unsubscribed_count`, `skipped_count`, `positive_reply_count`, and `*_percentage` rates. Best-documented stats endpoint.

### Per sender

- `GET /campaigns/{campaign_id}/mailbox-statistics`: `client_id`, `offset`, `limit` (max 20), `start_date`, `end_date`, `time_zone`. Response undocumented (placeholder).
- `GET /analytics/mailbox/name-wise-health-metrics`: account-wide, `{ ok, data: { email_health_metrics: [ { email_account, sent, opened, replied, bounced } ] } }`.

### Per lead: `GET /campaigns/{campaign_id}/leads-statistics`

`limit` (max 100), `offset`, `event_time_gt` (`YYYY-MM-DD`). Response undocumented. **Dedicated limit 10 requests / 60 s** shared across all campaigns.

### Global analytics (`/analytics/...`)

Common params: `start_date`, `end_date` (`YYYY-MM-DD`, inclusive both ends), `timezone` (note: **`timezone`** here, **`time_zone`** on the `/campaigns/...` endpoints), `client_ids`, `campaign_ids` (comma-separated).

| Endpoint | Returns |
| --- | --- |
| `GET /analytics/overall-stats-v2` | `{ success, message, data: { overall_stats } }`: `sent`, `opened`, `replied`, `bounced`, `unique_lead_count`, `unique_open_count` (strings), `positive_replied` (number), `open_rate`, `reply_rate`, `positive_reply_rate`, `bounce_rate` (strings like `"0.58%"`) |
| `GET /analytics/day-wise-overall-stats` | `data.day_wise_stats[]` of `{ date, sent, opened, replied, bounced }`; each metric on its own event date; `bounced` / `unsubscribed` are always 0 here |
| `GET /analytics/day-wise-overall-stats-by-sent-time` | Same, everything attributed to send date; use this for daily bounces |
| `GET /analytics/day-wise-positive-reply-stats` (and `-by-sent-time`) | `{ date, positive_replied }` |
| `GET /analytics/campaign/overall-stats` | `data.campaign_wise_performance[]` per campaign; `limit`, `offset` |
| `GET /analytics/client/overall-stats` | `data.client_wise_performance[]` per client with `campaign_stats` |
| `GET /analytics/lead/category-wise-response` | `data.lead_responses_by_category[]` of `{ category, total_response, percentage }` |
| `GET /analytics/campaign/list`, `/analytics/client/list` | `{ id, name }` selectors |

Other documented `/analytics/...` endpoints not read in detail: `campaign/response-stats`, `campaign/status-stats`, `campaign/follow-up-reply-rate`, `campaign/lead-to-reply-time`, `campaign/leads-take-for-first-reply`, `lead/overall-stats`, `mailbox/overall-stats`, `mailbox/domain-wise-health-metrics` (dedicated 10/60 s limit), `mailbox/provider-wise-overall-performance`, `client/month-wise-count`, `team-board/overall-stats`.

Counting rules (from "How Analytics Metrics Are Calculated"): raw counts (`sent`, `opened`, `replied`, `bounced`) are additive; unique counts and `positive_replied` are distinct-lead counts and **cannot be summed across days**. `open_rate = unique_open_count / unique_lead_count`. `reply_rate = replied / unique_open_count` (falls back to `unique_lead_count` when open tracking is off). `positive_reply_rate = positive_replied / replied`. `bounce_rate = bounced / unique_lead_count`. "Positive" = lead whose category has `sentiment_type = 'positive'` with a genuine reply.

Counts available: sent, unique sent, opened total and unique, clicked total and unique, replied, positive, bounced, sender-bounced, unsubscribed, blocked. **No "delivered" count** in the well-documented endpoints. No LinkedIn counts except `linkedin_stats` inside `sequence-analytics` (shape undocumented).

## 8. Clients (sub-accounts, white label)

- `GET /client/`: all clients of the account. Envelope UNVERIFIED (legacy bare array; new example `{ ok, data }`). Legacy fields: `id`, `name`, `email`, `uuid`, `created_at`, `user_id`, `logo`, `logo_url`, `client_permision { permission[], retricted_category[] }` (both misspellings are literal). No pagination documented.
- `GET /client/{id}` (admin key only): `{ ok, data }` with opt-in `includePermissions`, `includeCredits`, `includeCodeIntegrations`, `includeWhitelabel`. Here the key is `client_permissions` (array), still with `retricted_category`.
- `GET /client/api-key`: list client keys (`clientId`, `status`, `keyName`).
- **How `client_id` ties things together:** each campaign has a nullable `client_id` (subsequences inherit it); email accounts have a nullable `client_id`. Filter with `GET /campaigns/?client_id=`, `GET /email-accounts/?client_id=`, `client_ids=` on `/analytics/...`, `filters.campaignClientId` in the master inbox. Webhook payloads carry `client_id`. A lead's unsubscribe state is per client (`unsubscribed_client_id_map`).
- One admin key sees every client. One client key sees only its client. There is no separate "workspace" concept above clients. The help center says each client can have one API key; the api.smartlead.ai page says several per client (conflict, not relevant to reads).

## 9. Webhooks

### Registration

| Endpoint | Notes |
| --- | --- |
| `POST /webhook/create` | Body `webhook_url`, `association_type` (`user` \| `client` \| `campaign`; the core page uses 1 / 2 / 3), `email_campaign_id` or `client_id`, `name`, `event_type_map` (`{ EVENT: true }`), `category_id_map`, `force_create`. Returns `{ ok, id, webhook_url }`. |
| `GET /webhook/{webhook_id}` | `{ ok, data }` with `event_type_map`, `category_id_map` |
| `PUT /webhook/update/:webhook_id` | Body `name`, `webhook_url`, `event_types[]`, `categories[]` |
| `DELETE /webhook/delete` | Body `{ id }` |
| `GET /campaigns/{campaign_id}/webhooks` | Campaign webhooks (legacy shape with `event_types[]`, `categories[]` by name) |
| `POST /campaigns/{campaign_id}/webhooks` | Upsert (`id: null` creates) |
| `GET /campaigns/{campaignId}/webhooks/summary`, `POST .../retrigger-failed-events` | Delivery summary and manual retry |
| `POST /webhook/{id}/signing-secret` (`?rotate=true`), `DELETE /webhook/{id}/signing-secret` | Turn HMAC signing on / off; 409 if JWT is on unless `{"replace_other_method": true}` |

No documented endpoint lists all webhooks of an account. `llms.txt` advertises `GET /webhooks` and `POST /webhooks`, which no reference page backs.

**Precedence trap:** only one webhook fires per event. A user-level webhook overrides client- and campaign-level ones; among several at the same level, the last updated wins.

Plan gating for webhooks is not documented (API access itself needs Pro or higher).

### Event types

`EMAIL_SENT`, `FIRST_EMAIL_SENT`, `EMAIL_OPEN`, `EMAIL_LINK_CLICK`, `EMAIL_REPLY`, `EMAIL_BOUNCE`, `LEAD_UNSUBSCRIBED`, `LEAD_CATEGORY_UPDATED`, `CAMPAIGN_STATUS_CHANGED`, `UNTRACKED_REPLIES`, `MANUAL_STEP_REACHED`. Separate per-user settings (not the campaign webhook system): `EMAIL_ACCOUNT_DISCONNECTED`, `LINKEDIN_DISCONNECTED`, and bounce auto-pause.

The names `EMAIL_OPENED`, `EMAIL_REPLIED`, `EMAIL_CLICKED`, `EMAIL_BOUNCED`, `LEAD_REPLIED` etc. that appear in the core page, the update page and the campaign-webhook page are **not** the real event names.

### Payload shape

Flat JSON object, discriminator `event_type`. Source: the Notion webhook guide (fixtures `webhook.<EVENT>.json`). Shared fields: `webhook_id`, `webhook_name`, `webhook_url`, `event_type`, `event_timestamp`, `campaign_id`, `campaign_name`, `campaign_status`, `client_id`, `secret_key`, `app_url`, `description`, `metadata.webhook_created_at`. Each payload carries both deprecated and replacement fields.

| Event | Specific fields |
| --- | --- |
| `EMAIL_SENT` | `stats_id`, `sl_email_lead_id`, `sl_email_lead_map_id`, `from_email`, `to_email`, `to_name`, `subject`, `sequence_number`, `sent_message { message_id, html, text, time }`; deprecated `time_sent`, `custom_subject`, `custom_email_message`, `sent_message_body`, `message_id`, `ui_master_inbox_link` |
| `EMAIL_OPEN` | as sent; deprecated `time_opened` |
| `EMAIL_LINK_CLICK` | as sent, plus `link_details[]`; deprecated `link_clicked[]`, `time_clicked` |
| `EMAIL_REPLY` | as sent, plus `sl_lead_email`, `reply_message { message_id, html, text, time }`, `reply_category`; `stats_thread_id` on threaded replies; deprecated `time_replied`, `reply_body`, `preview_text`, `message_id` |
| `EMAIL_BOUNCE` | as sent, plus `bounce_message { message_id, html, text, time }`; deprecated `is_bounced`, `bounce_reply_message_id`, `bounce_reply_email`, `bounce_reply_email_preview` |
| `LEAD_UNSUBSCRIBED` | `to_email`, `to_name`, `from_email`, `sequence_number`, `sent_message`, `unsubscribed_client_id_map`; deprecated `lead_email`, `lead_name` |
| `LEAD_CATEGORY_UPDATED` | `lead_id`, `lead_category { old_id, old_name, new_id, new_name }`, `lead_data { email, first_name, last_name, phone_number, company_name, website, location, custom_fields, linkedin_profile, company_url, category { name, sentiment_type } }`, `history[]` (`stats_id`, `type` SENT/REPLY, `message_id`, `time`, `email_body`, `subject`), `last_reply`; deprecated `category`, `lead_category_id`, `lead_email`, `lead_name`, `from`, `to`, `lastReply` |
| `CAMPAIGN_STATUS_CHANGED` | `previous_status`, `current_status` |
| `UNTRACKED_REPLIES` | `reply_message`, `sender_detail`, `recipient_detail`, `cc`, `bcc`, `subject`, `visible_text`, `has_attachment`; no campaign fields |
| `MANUAL_STEP_REACHED` | `lead_name`, `lead_id` (string), `lead_email`, `sent_message_ids[]`, `current_sequence_number` |

Notes: `from_email` is always the sending mailbox and `to_email` the lead, even on a reply. The example payloads omit `sl_email_lead_id` / `sl_email_lead_map_id` although the structure lists them, so most events may not carry a lead id; match on `to_email` + `campaign_id`. The `EMAIL_REPLY` example also omits `reply_category`. Test events carry `"is_test": true`. The two help-center samples for account disconnect and bounce threshold use a different envelope (`id`, `type`, `created_at`, `data`, `links`, `meta`).

### Verification

Three mechanisms are documented. Only the first two are recent and detailed.

1. **Signing secret, Standard Webhooks format** (help-center article 470, updated 2026-11-06). Off by default, enabled per webhook. Secret starts with `whsec_` (base64, 24 to 64 bytes). Headers `webhook-id` (stable across retries), `webhook-timestamp` (Unix seconds), `webhook-signature` (`v1,<base64>`). Verify over the raw body with the `standardwebhooks` library. Slack webhooks cannot be signed.
2. **JWT** (article 481). `Authorization: Bearer <jwt>` plus `webhook-id`. ES256, per-webhook public JWK, `iss` = `https://smartlead.ai`, `aud` = `smartlead:webhook:<webhook id>`, `exp` = `iat` + 300, and a `body_sha256` claim to compare with the SHA-256 of the raw body. Mutually exclusive with the signing secret. App-only, cannot be managed by API key.
3. **Legacy `secret_key` in the body.** Present in every payload; the help center says it "doesn't prove where a request came from".

`X-Smartlead-Signature: sha256=...`, `X-Request-Id` and `X-Webhook-Level` are described in article 403 and the api.smartlead.ai webhook guide, with no statement of where that secret comes from. They conflict with the newer `webhook-*` headers. UNVERIFIED; treat as possibly not sent.

### Delivery

Up to 8 attempts over about 28 hours; no retry on `400`, `413`, `422`; 60 s timeout per request; reply `401` (not `400`) on a bad signature so it is retried. The core page's "5 retries then disabled" schedule is contradicted and should be ignored.

## 10. Key check ("whoami")

**Not available.** No endpoint returns account or key identity. Cheapest validity probes: `GET /leads/fetch-categories` or `GET /campaigns/` (unpaginated, can be large). Invalid key returns `401 {"message": "Invalid API Key"}`. Key type (admin vs client) cannot be read directly; an admin-only endpoint returning `401` for an otherwise valid key implies a client key.

## Rate limits

See `limits.json`.

| Limit | Scope | Source |
| --- | --- | --- |
| 200 requests / minute (default) | Account: all admin keys share it | Help center article 68, updated 2026-11-12 |
| 60 requests / minute (default) | Each client API key | Articles 68 and 430 |
| 10 requests / 60 s | `GET /campaigns/{id}/leads-statistics`, `GET /campaigns/all-leads-activities`, `GET /analytics/mailbox/domain-wise-health-metrics`, each with its own counter, on top of the account limit | api.smartlead.ai rate-limit guide and endpoint pages |

Conflicts:

- The api.smartlead.ai guide's tier table (Standard 60/min + 1,000/hour + 10/s burst; Pro 120/min + 3,000/hour + 20/s burst; Enterprise custom) is contradicted by the help center and looks generic. UNVERIFIED.
- The "60 per 60 seconds" figure matches the client-key 429 text `You have exceeded the 60 requests in 1 min limit!`.
- Legacy docs: "10 requests every 2 seconds".

429 behaviour: the help center quotes three literal messages (see `fixtures/error.429.*.txt`); a 429'd call is not processed. For the endpoint-specific limits the window is fixed, starting at the first request and resetting 60 s later, and the 429 is plain text with **no** `Retry-After` or `X-RateLimit-*` headers. Whether account-level 429s send `X-RateLimit-Limit`, `X-RateLimit-Remaining`, `X-RateLimit-Reset`, `Retry-After` or the JSON body shown in the guide is UNVERIFIED.

## Errors

| Status | Documented body |
| --- | --- |
| 400 | `{"error": "..."}`; some `{"error": "...", "status": "error"}` |
| 401 | `{"message": "Invalid API Key"}`; also text "API key is required." and "API Key access denied" (plan) |
| 404 | `{"error": "Campaign not found - Invalid campaign_id."}`, `{"error": "Email account not found"}`, `{"message": "Client not found or does not belong to the user"}`, `{"ok": false, "error": "..."}` |
| 422 | `{"error": "limit must be less than or equal to 100"}` |
| 429 | Plain text (see above) |
| 500 | `{"message": "..."}` or `{"ok": false, "message": "..."}`; note assign-client reports validation failures as 500 |

There is no single error envelope. The structured shapes in the guides (`{ error: { code, message, details } }`, `{ success: false, error: { code: "UNAUTHORIZED" } }`) appear in no reference page; UNVERIFIED. Parse errors by trying `message`, then `error` (string or object), then raw text.

## Changelog (last ~6 months)

Smartlead publishes no API changelog (`/changelog` returns 404). Dated or clearly recent items found; most carry no date, so "recent" is inferred from article update dates:

- Webhook signing with a `whsec_` secret (Standard Webhooks) and JWT authentication; articles updated 2026-11-06.
- Multiple admin API keys (up to 25) sharing one account rate limit; client-level API keys with their own 60/min limit.
- Retry policy stated as 8 attempts over about 28 hours.
- `analytics-by-date` documents `total_reply_count` and `non_ooo_reply_count`; statistics document `sender_bounce` / `sender_bounce_count`.
- Endpoints with detailed, recent-looking pages: `sequence-analytics`, `leads/filter` (cursor search), `campaign-overview`, `sequence-details`, lead category create / update / delete, dedicated 10/min limits on three endpoints.
- `PATCH /master-inbox/mark-unread` deprecated after 2025-08-14 in favour of `change-read-status`.
- Help-center API articles were all touched between 2026-10-01 and 2026-11-13.

## Unverified / unclear

1. Response envelope of `GET /campaigns/{id}`, `/campaigns/{id}/sequences`, `/campaigns/{id}/email-accounts`, `/campaigns/{id}/statistics`, `/campaigns/{id}/webhooks`, `/client/` (bare vs `{ ok | success, data }`).
2. `message-history` shape (`history[]` + `from` / `to` vs `messages[]`).
3. Master inbox item fields, `GET /master-inbox/{id}` and untracked-replies item fields.
4. Response shape of `leads-statistics`, `mailbox-statistics`, `top-level-analytics-by-date`, bulk message history, `GET /leads/{lead_id}`.
5. Warmup stats field names; `warmup_reputation` type (string percent vs number); `warmup_key_id` type.
6. Sequence delay field casing on read (`delayInDays` vs `delay_in_days`) and variant label key (`variant_label` vs `variant_name`).
7. Whether `COMPLETED` is still a campaign status and whether `DRAFTED` is ever spelled `DRAFT`.
8. `total_leads` / `total_stats` type (string vs number).

## Step stats by day, and daily stats for every campaign (2026-11-23, for OUT-216 and OUT-217)

Fetched 2026-11-23: https://api.smartlead.ai/llms-full.txt (the pages it carries for `analytics/day-wise-stats`, `analytics/campaign-performance`, `analytics/followup-reply-rate`, `campaign-statistics/sequence-analytics` and `campaign-statistics/get-by-date-range`).

- **Steps.** `GET /campaigns/{campaign_id}/sequence-analytics` takes `start_date`, `end_date` and `time_zone` ("used to bucket the dates") and returns one entry per step with `total_stats` and a per-variant breakdown: totals over the window, no days. `GET /analytics/campaign/follow-up-reply-rate` returns one rate. No read gives a step's counts by day, so `stats.byStepDay` is `false`.
- **Every campaign by day.** `GET /analytics/day-wise-overall-stats` takes comma-separated `campaign_ids` and `client_ids`, but its documented response is `data.day_wise_stats[]` of `{ date, sent, opened, replied, bounced }` with no campaign id: the campaigns are added together. `GET /analytics/campaign/overall-stats` has a row per campaign (`campaign_wise_performance`) but for the whole window. No read keeps campaigns apart day by day, so daily stats for every campaign cost one request per campaign, and `stats.allCampaigns` stays `partial` (it grades the counts of the per-campaign totals, not days). A read of `campaign/overall-stats` per day would cost one request a day for every campaign, with that endpoint's fewer counts; the adapter does not do that.

## Unit of the reply counts (re-fetched 2026-12-09, OUT-158)

`https://api.smartlead.ai/reference/fetch-campaign-analytics-by-date-range`, fetched 2026-12-09: `reply_count` is "Replies in the date range, excluding any reply explicitly marked as ignored", `total_reply_count` is "Every reply received in the date range, with no exclusions", and `non_ooo_reply_count` is "Replies in the date range from leads not categorised as out-of-office". The `unique_*` fields are the ones the page describes as distinct leads. So `reply_count` and `non_ooo_reply_count` count reply **messages**, not people, and `docs/metric-glossary.md` now says `messages` for `replied` and `repliedAuto` (it said `people (unverified)`). That page documents the windowed read; the lifetime `reply_count` and the workspace `replied` rest on the "raw counts are additive" rule in "How Analytics Metrics Are Calculated" above.

The SDK's `MetricRow.replied` is defined as people, so on Smartlead it holds messages. No adapter mapping changed in OUT-158; moving the count to `repliedTotal` is a follow-up. `outbound stats` now says so in a note (`countUnits`).

## Lead list and custom fields (2026-12-09, for OUT-183)

No new fetch: this restates the campaign-lead row recorded above. `custom_fields` is a free-form object, so the adapter names a key whose value is an object or an array in `Lead.customNonScalar` and leaves it out of `custom`; the documented examples hold strings only, and a test feeds it an array. The row has no list, and Smartlead has no `lists.leads`, so `fields.lead.listRef` is `false`.

## Fresh documentation re-check (2026-12-27)

Fetched 2026-12-27: https://api.smartlead.ai/openapi/core.json (164 paths), https://api.smartlead.ai/llms.txt and the reference pages `analytics/overview`, `analytics/day-wise-stats`, `analytics/email-wise-health`, `analytics/campaign-performance`, `campaigns/get-sequences`, `leads/get-by-campaign`, `leads/get-lead-by-id`, `email-accounts/get-by-id`, `email-accounts/get-all`, `webhooks/events` and `core/leads`. Changes verified and fixed in the adapter:

- **Workspace totals need `full_data=true`.** `GET /analytics/overall-stats-v2` returns only `sent`, `opened`, `replied` and `bounced` unless `full_data=true`; the unique counts and `positive_replied` are omitted. The adapter now sends `full_data=true`.
- **Day-wise stats are nested.** Both `/analytics/day-wise-overall-stats` and `/analytics/day-wise-positive-reply-stats` document `data.day_wise_stats[].email_engagement_metrics` holding the counts. The adapter reads the nested object and keeps the older flat shape as a fallback; fixtures updated.
- **Mailbox health rows use `from_email`.** `/analytics/mailbox/name-wise-health-metrics` documents `email_health_metrics[].from_email`, not `email_account`. The adapter matches `from_email` and falls back to `email_account`; fixture updated.
- **A lead by id is a wrapped array.** `GET /leads/{id}` documents `{ ok, message, data: [lead] }` with `data: []` when the lead does not exist. The adapter now accepts that shape as well as an older bare or wrapped object; fixture and tests updated.
- **A suspended mailbox is paused.** The account-by-id response documents `is_suspended` and the suspend endpoint stops all sending; the adapter reports `paused` when `is_suspended` is true even if SMTP/IMAP still connect. The list example (`email-accounts/get-all`) does not show `is_suspended`, so a listed mailbox may still read as `active`. Tests extended.
- **Docs moved.** Smartlead now publishes an OpenAPI document (the earlier note that none exists is stale), accepts the key as `X-API-Key` or `Authorization: Bearer` as well as `api_key`, documents `name`/`status`/`limit`/`offset` on `GET /campaigns`, and publishes a webhook event-types endpoint including `MANUAL_REPLY_SENT`.
- **Still conflicting.** `core/leads` describes `BLOCKED` as "In block list", while earlier reference prose said "bounced or on the block list"; the adapter keeps the existing bounce mapping until a live read settles it. The day-wise example shows dates as `"1 Jan"` while the schema says string, so the real date format is still unverified. The adapter accepts ISO dates, and resolves `"1 Jan"` to the year that fits the requested range and `day_name`; a date that fits no year or several is refused, not guessed. `non_ooo_reply_count` can exceed `reply_count` (the docs say so), and the reply counts are messages; the existing `countUnits` declaration and window subtraction remain as recorded above.
