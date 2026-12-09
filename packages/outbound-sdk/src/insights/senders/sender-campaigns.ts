// sender_campaigns: which campaigns each sender is attached to, of any status.

import { z } from "zod";

import type { CampaignStatus } from "../../internal/entities.ts";
import { readCapped } from "../capped.ts";
import { defineInsight } from "../define.ts";
import { mapSenderCampaigns } from "./campaign-map.ts";
import type { AttachedVia, SelectionKind } from "./campaign-map.ts";
import { readSenders } from "./read.ts";

const input = z.object({
  max_campaigns: z
    .number()
    .int()
    .min(1)
    .max(1000)
    .default(100)
    .describe(
      "The most campaigns to read, of any status. Without sender selection in campaign settings, each costs one listing of its senders."
    ),
  max_senders: z
    .number()
    .int()
    .min(1)
    .max(1000)
    .default(1000)
    .describe("The most senders to read: 1 request per 100"),
});

export interface SenderCampaign {
  readonly campaign: string;
  readonly campaignName: string;
  readonly status: CampaignStatus;
  /**
   * `sender` when the campaign names the sender's address, `tag` when only a
   * tag the sender carries puts it there, `listed` when the provider listed
   * the sender for the campaign without saying how.
   */
  readonly via: AttachedVia;
  /** The labels of the campaign's tags the sender carries. */
  readonly tags: readonly string[];
}

export interface MappedSender {
  readonly sender: string;
  readonly address: string | null;
  readonly name: string | null;
  readonly status: string;
  /** Every campaign read that uses the sender, of any status. */
  readonly campaigns: readonly SenderCampaign[];
}

export interface MappedCampaign {
  readonly campaign: string;
  readonly campaignName: string;
  readonly status: CampaignStatus;
  /** What the campaign names: addresses, tags, both or neither; `listed` when the provider does not say. */
  readonly selection: SelectionKind;
  /** The senders read that the campaign uses. */
  readonly senders: number;
  /** The labels of the tags the campaign sends from. */
  readonly tags: readonly string[];
}

export interface SenderCampaigns {
  readonly senders: readonly MappedSender[];
  readonly campaigns: readonly MappedCampaign[];
  readonly totals: {
    readonly senders: number;
    readonly campaigns: number;
    /** Senders used by at least one campaign read, of any status. */
    readonly attachedSenders: number;
    readonly unattachedSenders: number;
    readonly campaignsByStatus: Readonly<Record<string, number>>;
  };
}

export const senderCampaigns = defineInsight({
  description:
    "Which campaigns each sender is used by, of any status (draft, active, paused, completed), for every sender in a few shared reads, and which senders and tags each campaign sends from. Use it to answer whether a mailbox is used by any campaign before removing it, or to see how campaigns share senders. Costs a sender listing, a campaign listing and, where the provider keeps each campaign's sender selection in its settings, one listing of those settings; otherwise one listing of senders per campaign. Statuses are the campaign names (draft, active, paused, completed), never a vendor's numbers.",
  inputSchema: input,
  key: "senderCampaigns",
  cost: (values, price) =>
    price.list("senders.list", values.max_senders) +
    price.list("campaigns.list", values.max_campaigns) +
    (price.capabilities["campaigns.settingsList"] === false
      ? price.campaigns(values.max_campaigns) *
        price.campaignSenders(values.max_senders)
      : price.list("campaigns.settingsList", values.max_campaigns)),
  scales: "max_campaigns",
  name: "sender_campaigns",
  needs: ["senders.list"],
  needsFor: (_values, capabilities) =>
    capabilities["campaigns.settingsList"] === false
      ? ["senders.byCampaign"]
      : [],
  partialOnCap: true,
  next: "Use sender_load to see which senders are overused or unused, or campaign_setup for how one campaign sends.",
  run: async (context, options) => {
    const { items: senders } = await readSenders(context, options.max_senders);

    const { items: campaigns } = await readCapped(
      context,
      (cap) => context.outbound.campaigns.listAll({ max: cap }),
      { input: "max_campaigns", max: options.max_campaigns, what: "campaigns" }
    );

    const map = await mapSenderCampaigns(context, {
      campaigns,
      maxSenders: options.max_senders,
      senders,
    });

    const mapped = [...map.known.values()].map((sender): MappedSender => ({
      address: sender.address,
      campaigns: (map.attachments.get(sender.ref) ?? []).map((each) => ({
        campaign: each.campaign.ref,
        campaignName: each.campaign.name,
        status: each.campaign.status,
        tags: each.tags,
        via: each.via,
      })),
      name: sender.name,
      sender: sender.ref,
      status: sender.status,
    }));

    const byStatus = new Map<string, number>();

    for (const campaign of campaigns) {
      byStatus.set(campaign.status, (byStatus.get(campaign.status) ?? 0) + 1);
    }

    const attached = mapped.filter((sender) => sender.campaigns.length > 0);

    const answer: SenderCampaigns = {
      campaigns: map.selections.map((selection) => ({
        campaign: selection.campaign.ref,
        campaignName: selection.campaign.name,
        selection: selection.kind,
        senders: selection.senders,
        status: selection.campaign.status,
        tags: selection.tags,
      })),
      senders: mapped,
      totals: {
        attachedSenders: attached.length,
        campaigns: campaigns.length,
        campaignsByStatus: Object.fromEntries(
          [...byStatus].toSorted(([left], [right]) => left.localeCompare(right))
        ),
        senders: mapped.length,
        unattachedSenders: mapped.length - attached.length,
      },
    };

    return answer;
  },
});
