# Insights

Drive:

```sh
node $B insight --provider memory --compact                    # the list of insights
node $B insight client_report --provider memory --card         # one, rendered as text
node $B insight campaign_diagnosis --provider memory --input '{"campaign":"cmp_founders"}' --compact
```

Expect exit 0 each time. The list names every insight (`client_report`, `campaign_diagnosis` and the rest). The card starts `Client report`, gives a seven-day window ending today, the sent, replies and bounce lines, and `👉` actions. The diagnosis returns `"campaign":"memory:default:cmp_founders"` with a `findings` array whose entries each carry a `code`. The demo data is dated relative to today, so check the shape, not the numbers.

Failure control:

```sh
node $B insight campaign_diagnosis --provider memory --input '{"campaign_id":"nope"}' --compact
```

Exit 1 with `error.code` `Invalid`, saying `"campaign_id" is not an input` and listing the inputs it takes.
