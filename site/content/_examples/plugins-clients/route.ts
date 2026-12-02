import { createOutbound } from "outbound-sdk";
import { alerts, senderNotActive, bounceRateAbove } from "outbound-sdk/alerts";
import { clients } from "outbound-sdk/clients";
import { memory } from "outbound-sdk/memory";

import { seed } from "../plugins-index/seed.ts";

// One channel per client. Anything else goes to the agency's own.
const channels = new Map([
  ["Acme", "#acme"],
  ["Globex", "#globex"],
]);

const outbound = createOutbound({
  adapter: memory({ data: seed, workspaceId: "agency" }),
  plugins: [
    clients({
      rules: [
        { campaignTag: "acme", client: "Acme" },
        { campaignName: /^Globex:/u, client: "Globex" },
      ],
    }),
    alerts({
      notify: (found) => {
        for (const alert of found) {
          const channel = channels.get(alert.client ?? "") ?? "#agency";

          console.log(`${channel} (${alert.client}): ${alert.message}`);
        }
      },
      rules: [bounceRateAbove(0.005), senderNotActive()],
    }),
  ],
});

for await (const campaign of outbound.campaigns.listAll()) {
  await outbound.campaign(campaign.ref).stats({
    from: "2026-11-12",
    to: "2026-11-13",
  });

  // The same rules, for code of your own that holds only a campaign's ref.
  console.log(`${campaign.ref} -> ${await outbound.clients.of(campaign.ref)}`);
}

await outbound.senders.list();

await outbound.alerts.flush();
