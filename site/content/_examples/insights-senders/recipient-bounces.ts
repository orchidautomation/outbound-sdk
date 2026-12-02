import { outbound } from "./recipient-bounces-outbound.ts";

const { data } = await outbound.insights.bouncesByRecipientDomain({});

for (const row of data.domains) {
  console.log(
    `${row.domain}: ${row.bounced} of ${row.leads} bounced (${row.rate}), 95% interval ${row.low} to ${row.high}`
  );
}

for (const row of data.tooFew) {
  console.log(
    `${row.domain}: ${row.bounced} of ${row.leads}, too few leads to judge`
  );
}

console.log("unknown:", data.unknown);

console.log("totals:", data.totals);
