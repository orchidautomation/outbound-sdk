import { mailGateways } from "outbound-sdk/insights";

import { nodeResolveMx } from "./mx-resolver.ts";
import { outbound } from "./recipient-bounces-outbound.ts";

// A stand-in for DNS, so this sample makes no request. In your project, call
// nodeResolveMx() with no argument.
const records = new Map([
  ["shielded.example.com", "us-smtp-inbound-1.mimecast.com"],
  ["plain.example.com", "plain-example-com.mail.protection.outlook.com"],
  ["tiny.example.com", "mail.tiny.example.com"],
]);

const gateways = mailGateways({
  resolveMx: nodeResolveMx((domain) =>
    Promise.resolve([{ exchange: records.get(domain) ?? "", priority: 10 }])
  ),
});

const { data } = await outbound.insights.bouncesByRecipientDomain({});
const report = await gateways.classify(data);

for (const row of report.gateways) {
  console.log(
    `${row.gateway}: ${row.bounced} of ${row.leads} bounced (${row.rate}), 95% interval ${row.low} to ${row.high}, ${row.domains} domain(s)`
  );
}

for (const row of report.domains.filter((each) => each.gateway === "other")) {
  console.log(`other: ${row.domain} -> ${row.mxHosts.join(", ")}`);
}
