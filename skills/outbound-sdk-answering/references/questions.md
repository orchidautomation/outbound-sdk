# Which tool answers which question

Each row is a question an operator asks and the tool that answers it, under both of its names:

- **MCP and CLI** is the name `outbound mcp` lists and `outbound tool <name>` runs. Neighbouring tools are merged into one, picked by `view` (one answer) or `checks` (one answer per check named, in one call). `` `sender_health` check `bounces` `` means `sender_health` with `{"checks":["bounces"]}`.
- **Code** is the name `createTools` and `insightTools` give it in a program, and the name `outbound insight <name>` runs.

Call a tool only if it is in your tool list: the list holds only what this adapter and its plugins can serve. Each tool's own description and input schema, which your client shows you, are the authority on its inputs.

The test suite checks this page against the SDK. Every tool and insight appears once, every name here exists, and each MCP name is the one the server lists.

## Campaigns

| Question | MCP and CLI | Code |
| --- | --- | --- |
| How are my campaigns doing? | `campaigns` view `list` | `campaign_overview` |
| How did replies (or sends, bounces) move day by day? | `campaigns` view `trend` | `campaign_trend` |
| Which campaigns are best, fairly ranked at different volumes? | `campaigns` view `ranking` | `campaign_ranking` |
| Which step or variant gets the replies? | `step_funnel` view `winners` | `winning_steps` |
| Where in the sequence do replies come from? | `step_funnel` view `funnel` | `step_funnel` |
| Is the A/B leader ahead by more than chance, and did the variants go out through the same senders? Read `comparability` before calling a winner. | `copy_review` check `variants` | `variant_test` |
| Why is this campaign underperforming? | `campaign_diagnosis` | `campaign_diagnosis` |
| How did this period compare with the one before? | `period_comparison` | `period_comparison` |
| Which days broke from the trend? | `anomalies` | `anomalies` |
| How is email doing against LinkedIn? | `channel_mix` | `channel_mix` |
| How do results add up by campaign tag? | `tag_rollup` | `tag_rollup` |
| How is this campaign set up to send (windows, caps, tracking, stop rules)? | `campaign_setup` | `campaign_setup` |
| Which campaign settings are risky? | `settings_audit` | `settings_audit` |
| When does this campaign run out of leads? An estimate. | `lead_runway` view `runway` | `lead_runway` |
| How many leads and days are left, and what replies to expect? | `lead_runway` view `forecast` | `pipeline_forecast` |
| A report for one client or workspace, with action items | `client_report` | `client_report` |
| The same counts for every client, side by side (needs the `clients` plugin) | `compare_clients` | `compare_clients` |

## Senders and deliverability

| Question | MCP and CLI | Code |
| --- | --- | --- |
| Which senders are paused, disconnected or in error? | `sender_health` check `status` | `sender_health` |
| Are DNS, sign-in and warmup in order for each sender? | `sender_health` check `deliverability` | `deliverability_check` |
| How is each sending domain doing? | `sender_health` check `domains` | `domain_health` |
| Which campaigns or senders are bouncing too much? | `sender_health` check `bounces` | `bounce_watch` |
| Which recipient domains are bouncing? (not offered while `redact` masks emails) | `bounces_by_recipient_domain` | `bounces_by_recipient_domain` |
| Which senders are not ready to send yet? | `sender_health` check `warmup` | `warmup_readiness` |
| Can my senders send what my campaigns ask of them? | `sender_capacity` view `capacity` | `sender_capacity` |
| Which senders are on too many campaigns, and which sit idle? | `sender_capacity` view `load` | `sender_load` |
| Which campaigns, of any status, use each sender? | `sender_capacity` view `map` | `sender_campaigns` |

## Replies, leads and people

| Question | MCP and CLI | Code |
| --- | --- | --- |
| Show me recent replies, or only the positive ones | `reply_samples` | `reply_samples` |
| Which replies has nobody answered? | `unanswered_replies` | `dropped_replies` |
| How fast do people reply, and on which days and hours? | `reply_timing` | `reply_timing` |
| Who should I call first? | `hot_leads` | `hot_leads` |
| Which kinds of leads in this campaign reply: by custom-field value, list or company domain? (not offered while `redact` masks custom fields; needs `--no-redact`) | `segment_signals` | `segment_signals` |
| Before following up: who wrote last in these conversations, is a meeting booked, and what does the latest message say? Takes lead refs or thread ids | `thread_context` | `thread_context` |
| What has happened with this one person? Under `redact`, give a lead ref; email/profile lookup needs `--no-redact` | `person` view `summary` | `person_summary` |
| Every record and message for one person, across tools (not offered while `redact` masks emails or LinkedIn; needs `--no-redact`) | `person` view `timeline` | `cross_channel_lead` |
| Who at this company have we contacted? (not offered while `redact` is on; needs `--no-redact`) | `person` view `account` | `account_summary` |
| Who is in two campaigns at once? | `list_hygiene` check `collisions` | `lead_collisions` |
| Is anyone on the block list still in a campaign? (domain entries go unmatched while `redact` masks emails, as `outbound mcp` does) | `list_hygiene` check `suppression` | `suppression_check` |
| Which leads will get broken copy from an empty merge variable? | `copy_review` check `personalization` | `personalization_gaps` |
| What lead lists exist, and how big are they? | `audience_lists` | `audience_lists` |

## Copy

| Question | MCP and CLI | Code |
| --- | --- | --- |
| What is wrong with this copy: length, links, spam words, variables? | `copy_review` check `audit` | `copy_audit` |
| What does this templated copy look like for a real lead? | `copy_preview` | `copy_preview` |
| How does the same copy do in different campaigns? | `copy_review` check `reuse` | `copy_reuse` |

## Anything else

| Question | MCP and CLI | Code |
| --- | --- | --- |
| Something the vendor reports that no tool above covers | `vendor_read` | `vendor_read` |

`vendor_read` with no `name` lists the vendor's own reads and makes no request. With a `name` it runs one and returns the vendor's response as the vendor sent it (a catalog entry may add a name beside a code, as `auditLogs` does with `activity_type_name`; a parameter's note appears in `meta.notes`): not normalized, not masked, and wrapped as untrusted content. It is not offered on the in-memory adapter, or when the `redact` plugin is on. From a shell, `outbound native` does the same.
