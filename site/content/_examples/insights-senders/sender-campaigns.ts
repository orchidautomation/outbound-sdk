import { outbound } from "./outbound.ts";

const { data } = await outbound.insights.senderCampaigns({});

for (const sender of data.senders) {
  console.log(
    sender.address ?? sender.name,
    sender.campaigns.map((each) => `${each.campaignName} (${each.status})`)
  );
}

console.log("totals:", data.totals);
