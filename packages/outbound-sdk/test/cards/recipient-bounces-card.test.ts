import { test } from "node:test";

import { cardFor } from "../../src/cards/index.ts";
import type { RecipientBounces } from "../../src/insights/index.ts";
import { includes, insight, read } from "./helpers.ts";

const bounces = (domains: RecipientBounces["domains"]): RecipientBounces => ({
  domains,
  minLeads: 20,
  tooFew: [],
  totals: {
    bounced: domains.reduce((sum, row) => sum + row.bounced, 0),
    checked: domains.reduce((sum, row) => sum + row.leads, 0),
    domains: domains.length,
    leadsRead: 205,
    noEmail: 3,
    rate: 0.42,
    tooFew: 0,
    unknown: 2,
  },
  unknown: { leads: 2, providers: [] },
});

test("bounces_by_recipient_domain names the worst domain and lists the rest with intervals", () => {
  includes(
    read(
      cardFor(
        "bounces_by_recipient_domain",
        insight(
          bounces([
            {
              bounced: 80,
              domain: "gateway.example",
              high: 0.8666,
              leads: 100,
              low: 0.7112,
              rate: 0.8,
            },
            {
              bounced: 1,
              domain: "clean.example",
              high: 0.0545,
              leads: 100,
              low: 0.0018,
              rate: 0.01,
            },
          ])
        )
      )
    ),
    "Most bounces: gateway.example, 80 of 100 leads (80%).",
    "gateway.example | 100",
    "Status not reported: 2",
    "No email address: 3"
  );
});

test("bounces_by_recipient_domain says when no domain has enough leads, or none was checked", () => {
  const none = bounces([]);

  includes(
    read(
      cardFor(
        "bounces_by_recipient_domain",
        insight({ ...none, totals: { ...none.totals, checked: 5 } })
      )
    ),
    "⚪ No domain has 20 leads of known bounce status yet."
  );
  includes(
    read(
      cardFor(
        "bounces_by_recipient_domain",
        insight({ ...none, totals: { ...none.totals, checked: 0 } })
      )
    ),
    "⚪ Nothing had enough data to check."
  );
});
