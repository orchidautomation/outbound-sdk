// Leads not yet started, on a campaign's total row. The real Smartlead adapter
// runs with a made-up key, and `fetch` answers with a payload shaped like
// Smartlead's documented campaign analytics. The counts are invented, not a
// live response.
import assert from "node:assert/strict";

import { createOutbound } from "outbound-sdk";
import { emailbison } from "outbound-sdk/emailbison";
import { heyreach } from "outbound-sdk/heyreach";
import { instantly } from "outbound-sdk/instantly";
import { smartlead } from "outbound-sdk/smartlead";

const outbound = createOutbound({
  adapter: smartlead({ apiKey: "example-key", workspaceId: "acme" }),
  fetch: (input, init) => {
    const { pathname } = new URL(new Request(input, init).url);

    return Promise.resolve(
      pathname.endsWith("/analytics")
        ? Response.json({
            campaign_lead_stats: {
              completed: 100,
              notStarted: 200,
              total: 500,
            },
            sent_count: "400",
          })
        : new Response("{}", { status: 404 })
    );
  },
});

const { rows } = await outbound.campaign("372").stats();

console.log("campaign total, not started:", rows[0]?.notStarted);

// A count of now, so `null` where the vendor does not report it, never 0.
const adapters = {
  emailbison: emailbison({ apiKey: "example-key" }),
  heyreach: heyreach({ apiKey: "example-key" }),
  instantly: instantly({ apiKey: "example-key" }),
  smartlead: smartlead({ apiKey: "example-key" }),
};

for (const [name, adapter] of Object.entries(adapters)) {
  const coverage = createOutbound({ adapter }).fields.metricRow.notStarted;

  console.log(name, "->", coverage);
}

assert.equal(rows[0]?.notStarted, 200);
