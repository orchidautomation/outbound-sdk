import { test } from "node:test";

import { cardFor } from "../../src/cards/index.ts";
import type { SegmentGroup, SegmentSignals } from "../../src/insights/index.ts";
import { excludes, includes, insight, read } from "./helpers.ts";

const group = (
  value: string,
  overrides: Partial<SegmentGroup>
): SegmentGroup => ({
  base: 40,
  basis: "contacted",
  evidence: "exact",
  leads: 50,
  leftCompany: 1,
  positive: 4,
  positiveRate: { count: 4, high: 0.2, low: 0.04, of: 40, rate: 0.1 },
  replied: 10,
  replyRate: { count: 10, high: 0.4, low: 0.14, of: 40, rate: 0.25 },
  status: "ok",
  value,
  wrongPerson: 2,
  ...overrides,
});

const answer: SegmentSignals = {
  campaign: "instantly:acme:c1",
  domains: null,
  fields: [
    {
      coverage: { count: 90, of: 100, rate: 0.9 },
      groups: [
        group("SaaS", {}),
        group("Retail", {
          positive: null,
          positiveRate: null,
          replied: 1,
          replyRate: null,
          status: "insufficient",
        }),
      ],
      groupsTotal: 2,
      insufficient: 1,
      key: "industry",
      ungrouped: 10,
    },
  ],
  lists: null,
  maxValues: 25,
  minCoverage: 0.3,
  minGroupSize: 20,
  skippedFields: [
    {
      coverage: 1,
      distinctValues: 100,
      key: "personalization",
      leadsWithValue: 100,
      reason: "too_many_values",
    },
  ],
  totals: {
    autoOnly: 3,
    leadsRead: 100,
    leftCompany: 1,
    moreLeadsExist: false,
    positive: 4,
    repliesRead: 20,
    replied: 11,
    wrongPerson: 2,
  },
};

test("segment_signals shows the best groups, and says which are too small and which fields were skipped", () => {
  const text = read(cardFor("segment_signals", insight(answer)));

  includes(
    text,
    "11 people replied of 100 leads read.",
    "SaaS",
    "25% (14–40%)",
    "too few leads",
    "`personalization` was not grouped: too many values."
  );
  excludes(text, "undefined");
});
