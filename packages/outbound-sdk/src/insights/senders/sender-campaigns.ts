// sender_campaigns: which campaigns each sender is attached to, of any status.

import { z } from "zod";

import type { CampaignStatus, Sender } from "../../internal/entities.ts";
import { campaignStatusSchema } from "../../internal/vocabulary.ts";
import { readCapped } from "../capped.ts";
import { defineInsight } from "../define.ts";
import type { Attachment, MappedCampaign, Selection } from "./campaign-map.ts";
import {
  attachmentsBySender,
  readCampaignMap,
  SETTINGS_AT_MOST,
} from "./campaign-map.ts";
import { readSenders } from "./read.ts";

const input = z.object({
  max_campaigns: z
    .number()
    .int()
    .min(1)
    .max(1000)
    .default(100)
    .describe(
      "The most campaigns to read, of every status. They are listed 100 to a page."
    ),
  max_senders: z
    .number()
    .int()
    .min(1)
    .max(1000)
    .default(1000)
    .describe("The most senders to read: 1 request per 100."),
});

export interface SenderCampaign {
  readonly campaign: string;
  readonly campaignName: string;
  readonly status: CampaignStatus;
  /** `sender`: the campaign names the address. `tag`: only through a tag. `listed`: the vendor lists it, how is not known. */
  readonly via: Attachment;
  /** The campaign's tags the sender carries, when attached through a tag. */
  readonly tags: readonly string[];
}

export interface MappedSender {
  readonly sender: string;
  readonly address: string | null;
  readonly name: string | null;
  readonly status: string;
  readonly campaigns: readonly SenderCampaign[];
}

export interface CampaignSelection {
  readonly campaign: string;
  readonly campaignName: string;
  readonly status: CampaignStatus;
  /** What the campaign names: addresses, tags, both, `listed` when the vendor gives no selection, `none`, or `unknown` when it could not be read. */
  readonly selection: Selection;
  /** How many of the senders read it sends from. */
  readonly senders: number;
  /** The labels of the tags it sends from. */
  readonly tags: readonly string[];
}

export interface SenderCampaigns {
  /** Every sender read, with its campaigns of any status. */
  readonly senders: readonly MappedSender[];
  readonly campaigns: readonly CampaignSelection[];
  readonly totals: {
    readonly senders: number;
    readonly campaigns: number;
    /** Senders attached to at least one campaign of any status. */
    readonly attachedSenders: number;
    readonly unattachedSenders: number;
    readonly campaignsByStatus: Readonly<
      Partial<Record<CampaignStatus, number>>
    >;
  };
}

const senderOf = (
  sender: Sender,
  attached: readonly {
    readonly entry: MappedCampaign;
    readonly via: Attachment;
  }[]
): MappedSender => ({
  address: sender.address,
  campaigns: attached.map(({ entry, via }) => ({
    campaign: entry.campaign.ref,
    campaignName: entry.campaign.name,
    status: entry.campaign.status,
    tags:
      via === "tag"
        ? entry.tags.filter((tag) =>
            sender.tags.some((own) => own.toLowerCase() === tag.toLowerCase())
          )
        : [],
    via,
  })),
  name: sender.name,
  sender: sender.ref,
  status: sender.status,
});

export const senderCampaigns = defineInsight({
  cost: (values, price) =>
    price.list("senders.list", values.max_senders) +
    price.list("campaigns.list", values.max_campaigns) +
    (price.capabilities["campaigns.settingsList"]
      ? price.list("campaigns.settingsList", SETTINGS_AT_MOST)
      : price.campaigns(values.max_campaigns) *
        price.campaignSenders(values.max_senders)),
  description:
    "Which campaigns each sender is attached to, of every status (draft, active, paused, completed), for every sender in one answer, and which senders each campaign names by address or by tag. Use it to see whether a mailbox is used at all before removing it, or which campaigns a mailbox change touches. Reads the senders, the campaigns, then the settings of every campaign in a few shared requests where the tool lists them, otherwise each campaign's senders one campaign at a time. Statuses use the campaign names, never the vendor's numbers.",
  inputSchema: input,
  key: "senderCampaigns",
  name: "sender_campaigns",
  needs: ["senders.list"],
  needsFor: (_values, capabilities) => [
    capabilities["campaigns.settingsList"]
      ? "campaigns.settingsList"
      : "senders.byCampaign",
  ],
  next: "Use sender_load to see which senders are overused or unused, or sender_health to check a sender before removing it.",
  partialOnCap: true,
  run: async (context, options) => {
    const { items: senders } = await readSenders(context, options.max_senders);

    const { items: campaigns } = await readCapped(
      context,
      (cap) => context.outbound.campaigns.listAll({ max: cap }),
      { input: "max_campaigns", max: options.max_campaigns, what: "campaigns" }
    );

    context.campaignsFound(campaigns.length);

    const mapped = await readCampaignMap(
      context,
      campaigns,
      senders,
      options.max_senders
    );

    const bySender = attachmentsBySender(mapped);

    const known = new Map(senders.map((sender) => [sender.ref, sender]));

    for (const entry of mapped) {
      for (const { sender } of entry.attached) {
        known.set(sender.ref, sender);
      }
    }

    const rows = [...known.values()].map((sender) =>
      senderOf(sender, bySender.get(sender.ref) ?? [])
    );

    const campaignsByStatus = Object.fromEntries(
      campaignStatusSchema.options.flatMap((status) => {
        const count = campaigns.filter(
          (campaign) => campaign.status === status
        ).length;

        return count === 0 ? [] : [[status, count]];
      })
    );

    const answer: SenderCampaigns = {
      campaigns: mapped.map((entry) => ({
        campaign: entry.campaign.ref,
        campaignName: entry.campaign.name,
        selection: entry.selection,
        senders: entry.attached.length,
        status: entry.campaign.status,
        tags: entry.tags,
      })),
      senders: rows,
      totals: {
        attachedSenders: rows.filter((row) => row.campaigns.length > 0).length,
        campaigns: campaigns.length,
        campaignsByStatus,
        senders: rows.length,
        unattachedSenders: rows.filter((row) => row.campaigns.length === 0)
          .length,
      },
    };

    return answer;
  },
  scales: "max_campaigns",
});
