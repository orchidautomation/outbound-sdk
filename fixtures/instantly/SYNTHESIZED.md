# Synthesized fixtures

Instantly's docs publish JSON Schemas with a per-field `example` value but (with one exception) no whole-response example. Every file listed here was BUILT from the schema in https://api.instantly.ai/openapi/api_v2.json (copy in `../sources/api_v2.openapi.json`) using each field's documented `example` value. Field names and nesting are exact; values are the docs' examples, with personal data replaced by fakes. They are not captured API responses. `../_gen/gen.py` regenerates them.

Conventions used when building:
- List fixtures contain 2 items (second item = first with ids/emails nudged so they differ).
- `*.page2.json` = assumed last page: one item and NO `next_starting_after`. UNVERIFIED: the docs never say how the last page is signalled; the field is merely optional in the schema.
- Every optional/nullable field is populated, so real responses will have more nulls and missing keys than these files.
- `getCampaignSequence.json` is the `sequences` field of the campaign object (there is no sequence endpoint).
- `listReplies.json` is `GET /emails` output with `ue_type` forced to 2 (Received).
- `createWebhook.json` is the response of the create call (the webhook object).
- `webhook.*.json` are built from the single generic payload schema in the webhook guide; Instantly documents no per-event payload example, so which optional fields appear for which event is UNVERIFIED. The event name in `webhook.email_link_clicked.json` follows the OpenAPI enum; the guide calls the same event `link_clicked`.

NOT synthesized:
- `getAccountWarmupAnalytics.json`: the documented whole-response example (emails normalised to person1/person2).
- `webhook.payload-schema.json`: the documented generic payload schema itself plus both documented event-name lists.

## Files

Only the files in this folder are listed. Values are fake: reserved domains and placeholder names.

Added on 2026-11-14 for the account-level reads, with values chosen so that no two mapped fields share one: `getAccountWarmupAnalytics.json`, `getEmail.json`, `listBlockListEntries*.json`, `listCustomTagMappings.json`, `listCustomTags*.json`, `listLeadLabels.json`, `listLeadLists*.json`, `listSubsequences*.json`, `listWebhooks*.json`, `testAccountVitals.json`. `getCampaign.json`, `listCampaigns*.json`, `getLead.json`, `listLeads*.json`, `listAccounts*.json`, `listEmails*.json` and `listReplies*.json` were edited the same day for the same reason (distinct settings, engagement counts, tags, and one truncated body per list). These were written by hand from the same schema, not by `gen.py`.

Added on 2026-11-14 for the lookup by email: `listLeadsByEmail*.json`, the response of `POST /leads/list` with `contacts` set, written by hand from the same schema. One address is in two campaigns and one list, and one record spells it with capitals, which is an assumption about what Instantly can return, not something documented.

Edited on 2026-11-16 for OUT-87: `lead_id` was removed from `getEmail.json`, `listEmails*.json` and `listReplies*.json`, because a live `GET /emails` reply (2026-11-15) carried `lead` and `from_address_email` but no `lead_id`; the reference marks `lead_id` "(if any)". Added the same day, by hand: `listReplies.sameLead.json`, two received emails in one thread from one lead, with only the keys seen on that live reply; and `listLeadsByEmail.repliers.json`, the lookup by email for the leads the email fixtures name, trimmed to the fields under test.

Added on 2026-11-16 for OUT-92, by hand: `listEmails.autoReplies.json`, one campaign's `GET /emails` in both directions, with only the keys seen on the live reply of 2026-11-15, and `listLeads.autoReplies.json`, its three leads trimmed to the fields under test. They follow a live campaign's shape and timing (a machine mailbox answering each step within seconds, a helpdesk autoresponder, a person answering the next day) with every address, name, company and body replaced.

- getAccount.json
- getAccountDailyAnalytics.json
- getAccountWarmupAnalytics.json
- getCampaign.json
- getCampaignAnalyticsDaily.json
- getCampaignAnalyticsOverview.json
- getCampaignAnalyticsSteps.json
- getCurrentWorkspace.json
- getEmail.json
- getLead.json
- listAccounts.json
- listAccounts.page2.json
- listBlockListEntries.json
- listBlockListEntries.page2.json
- listCampaigns.json
- listCampaigns.page2.json
- listCustomTagMappings.json
- listCustomTags.byIds.json
- listCustomTags.json
- listCustomTags.page2.json
- listEmails.json
- listEmails.page2.json
- listEmails.autoReplies.json
- listEmails.followUp.json
- listEmails.timedAuto.json
- listLeadLabels.json
- listLeadLists.json
- listLeadLists.page2.json
- listLeads.json
- listLeads.page2.json
- listLeads.autoReplies.json
- listLeads.followUp.json
- listLeads.timedAuto.json
- listLeadsByEmail.json
- listLeadsByEmail.page2.json
- listLeadsByEmail.repliers.json
- listReplies.json
- listReplies.page2.json
- listReplies.sameLead.json
- listSubsequences.json
- listSubsequences.page2.json
- listWebhooks.json
- listWebhooks.page2.json
- testAccountVitals.json
- webhook.account_error.json
- webhook.campaign_completed.json
- webhook.email_bounced.json
- webhook.email_link_clicked.json
- webhook.email_opened.json
- webhook.email_sent.json
- webhook.lead_closed.json
- webhook.lead_interested.json
- webhook.lead_meeting_booked.json
- webhook.lead_meeting_completed.json
- webhook.lead_neutral.json
- webhook.lead_not_interested.json
- webhook.lead_out_of_office.json
- webhook.lead_unsubscribed.json
- webhook.lead_wrong_person.json
- webhook.reply_received.json

## Added 2026-11-14 for stats per campaign and a mailbox's campaigns

- `getCampaignsAnalytics.json` (`GET /campaigns/analytics`): built from the response schema in the OpenAPI specification, which has no example. Every count has its own value.
- `listAccountCampaignMappings.json`, `listAccountCampaignMappings.page2.json` (`GET /account-campaign-mappings/{email}`): built from the response schema. The campaign ids are those of `listCampaigns.json`.
- `getLeadList.json` (`GET /lead-lists/{id}`) and `getWebhook.json` (`GET /webhooks/{id}`): the first item of `listLeadLists.json` and of `listWebhooks.json`.
- `getLeadListVerificationStats.json` (`GET /lead-lists/{id}/verification-stats`): built from the response schema, each count with its own value.
- `listInboxPlacementTests.json`, `listInboxPlacementTests.page2.json` (`GET /inbox-placement-tests`): built from the response schema, which has no example.

## Added 2026-11-16 for OUT-110

- `getCampaign.negativeDelay.json` (`GET /campaigns/{id}`): written by hand. Its four steps carry the delays a live active campaign returned on 2026-11-16 (2, 2, -11 and 1 days); the reference documents `delay` as a number from 0 to 527040, so -11 is outside what it allows. The campaign keeps the id of `getCampaign.json`, and its name, dates and copy are made up. Only the keys the sequence read uses are kept.

## Added 2026-11-17 for OUT-140

- `getWebhookEvent.replyReceived.json` (`GET /webhook-events/{id}`): written by hand with the keys of a live `reply_received` delivery read on 2026-11-17, the event's and its payload's. Every value is made up. Its `unibox_url` has the form Instantly sent on that delivery, with a thread id shaped like the live ones (letters, digits and `-`) and the organization id of `listReplies.sameLead.json`.

## Added 2026-11-17 for OUT-146

- `listEmails.timedAuto.json` (`GET /emails`, both directions): written by hand in the shape of `listEmails.followUp.json`. Two threads in one campaign, each a step-1 send and an `i_status` 1 (positive) reply from a person's address with a plain body. The first reply arrives 31 seconds after its send, the shape of the live replies the agent and SDR manager runs counted as dropped (2026-11-17): no address, subject or phrase rule matches it, so only the one-minute timing rule, which needs the send, marks it automatic. The second arrives a day later. Every value is made up.
- `listLeads.timedAuto.json` (`POST /leads/list`): the two leads of those threads, trimmed to the fields under test.

## Added 2026-11-18 for OUT-175

- `listLeads.notContacted.json` (`POST /leads/list` with `filter: "FILTER_VAL_NOT_CONTACTED"`): written by hand, not captured. One campaign's leads Instantly has not contacted, in the shape the live counts recorded in OUT-175 showed: mostly skipped leads (`status` -3, nothing sent, two at one company) and one active lead not yet started (`status` 1). It is a single short page, and carries a cursor as live last pages do. Every value is made up.

## Added 2026-12-08 for OUT-276

- `listAuditLogs.json` (`GET /audit-logs`): written by hand from the `AuditLog` schema, not captured. Four events with codes 1, 9 and 125 (named in the spec's `x-enumDescriptions`) and 999, a code the spec does not list, so a test can check that an unknown code is not named. Ids are made up and addresses are from the documentation range 192.0.2.0/24.
