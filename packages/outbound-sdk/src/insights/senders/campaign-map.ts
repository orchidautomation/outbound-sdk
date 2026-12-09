// The map between senders and campaigns, read from the campaign side: each
// campaign's sender selection says which mailboxes it uses, so one listing of
// every campaign's settings replaces one read of campaigns per mailbox.
// sender_campaigns shows the map and sender_load judges it.

import type { CampaignSettings } from "../../internal/entities-account.ts";
import type { Campaign, Sender } from "../../internal/entities.ts";
import { readCapped } from "../capped.ts";
import type { InsightContext } from "../define.ts";
import { readCampaignSenders } from "./read.ts";

/**
 * How a sender is attached to a campaign. `sender`: the campaign names its
 * address (also when it names the sender's tag). `tag`: only through a tag.
 * `listed`: the vendor listed it among the campaign's senders and does not
 * say how.
 */
export type Attachment = "listed" | "sender" | "tag";

/** What a campaign names. `unknown`: its selection could not be read. */
export type Selection =
  | "both"
  | "listed"
  | "none"
  | "senders"
  | "tags"
  | "unknown";

export interface AttachedSender {
  readonly sender: Sender;
  readonly via: Attachment;
}

export interface MappedCampaign {
  readonly campaign: Campaign;
  readonly selection: Selection;
  /** The labels of the tags the campaign sends from. */
  readonly tags: readonly string[];
  readonly attached: readonly AttachedSender[];
}

/** The most campaign settings one map reads: ten pages of 100. */
export const SETTINGS_AT_MOST = 1000;

const lower = (value: string): string => value.toLowerCase();

const selectionOf = (
  settings: CampaignSettings["senderSelection"]
): Selection => {
  if (settings === null || settings === undefined) {
    return "listed";
  }

  if (settings.senders.length > 0 && settings.tags.length > 0) {
    return "both";
  }

  if (settings.senders.length > 0) {
    return "senders";
  }

  return settings.tags.length > 0 ? "tags" : "none";
};

/** The senders a selection names, by address and by tag label. */
const attachedBy = (
  settings: NonNullable<CampaignSettings["senderSelection"]>,
  senders: readonly Sender[]
): AttachedSender[] => {
  const addresses = new Set(settings.senders);

  const labels = new Set(
    settings.tags.flatMap((tag) =>
      tag.label === null ? [] : [lower(tag.label)]
    )
  );

  return senders.flatMap((sender): AttachedSender[] => {
    if (sender.address !== null && addresses.has(lower(sender.address))) {
      return [{ sender, via: "sender" }];
    }

    return sender.tags.some((tag) => labels.has(lower(tag)))
      ? [{ sender, via: "tag" }]
      : [];
  });
};

/** The settings of every campaign, by campaign ref, read in a few pages. */
const readSettings = async (
  context: InsightContext
): Promise<Map<string, CampaignSettings>> => {
  const { items } = await readCapped(
    context,
    (cap) => context.outbound.campaignSettings.listAll({ max: cap }),
    {
      input: "max_campaigns",
      max: SETTINGS_AT_MOST,
      what: "campaign settings",
    }
  );

  return new Map(items.map((settings) => [settings.campaignRef, settings]));
};

/**
 * Where each of `campaigns` sends from, among `senders`. With
 * `campaigns.settingsList` the selections come from one listing of every
 * campaign's settings. A campaign whose settings carry no selection, and every
 * campaign where the adapter has no listing, is read through its own senders
 * instead, one campaign at a time. A campaign neither read can serve is
 * `unknown`, and the answer says so.
 */
export const readCampaignMap = async (
  context: InsightContext,
  campaigns: readonly Campaign[],
  senders: readonly Sender[],
  maxSenders: number
): Promise<MappedCampaign[]> => {
  const { capabilities } = context.outbound;
  const listing = capabilities["campaigns.settingsList"];
  const settings = listing
    ? await readSettings(context)
    : new Map<string, CampaignSettings>();

  const bySelection = new Map<string, MappedCampaign>();
  const perCampaign: Campaign[] = [];

  for (const campaign of campaigns) {
    const found = settings.get(campaign.ref);

    if (found === undefined && listing) {
      // Past the settings the listing reads: no other read is spent on it.
      continue;
    }

    const selection = found?.senderSelection;

    if (selection === null || selection === undefined) {
      perCampaign.push(campaign);
    } else {
      bySelection.set(campaign.ref, {
        attached: attachedBy(selection, senders),
        campaign,
        selection: selectionOf(selection),
        tags: selection.tags.flatMap((tag) =>
          tag.label === null ? [] : [tag.label]
        ),
      });
    }
  }

  const known = new Map(senders.map((sender) => [sender.ref, sender]));

  const listed = capabilities["senders.byCampaign"]
    ? await context.each(
        perCampaign,
        async (campaign) => ({
          campaign,
          own: await readCampaignSenders(
            context,
            campaign,
            maxSenders,
            "max_senders"
          ),
        }),
        "campaigns"
      )
    : [];

  const bySenders = new Map<string, MappedCampaign>(
    listed.map(({ campaign, own }) => [
      campaign.ref,
      {
        attached: own.map((sender) => ({
          sender: known.get(sender.ref) ?? sender,
          via: "listed" as const,
        })),
        campaign,
        selection: "listed" as const,
        tags: [],
      },
    ])
  );

  const unnamed = campaigns.flatMap((campaign) => {
    const selection = settings.get(campaign.ref)?.senderSelection;

    return selection === null || selection === undefined
      ? []
      : selection.tags.some((tag) => tag.label === null)
        ? [campaign.name]
        : [];
  });

  if (unnamed.length > 0) {
    context.partial(
      `${unnamed.length === 1 ? "A campaign names" : `${unnamed.length} campaigns name`} a tag the vendor gave no label for (${unnamed.slice(0, 3).join(", ")}), so the senders on it are not counted.`
    );
  }

  const mapped = campaigns.map(
    (campaign): MappedCampaign =>
      bySelection.get(campaign.ref) ??
      bySenders.get(campaign.ref) ?? {
        attached: [],
        campaign,
        selection: "unknown",
        tags: [],
      }
  );

  const unknown = mapped.filter(
    (entry) => entry.selection === "unknown"
  ).length;

  if (unknown > 0) {
    context.partial(
      `The senders of ${unknown} of ${campaigns.length} campaigns could not be read, so they show none.`
    );
  }

  return mapped;
};

/** Every attachment of each sender, by sender ref. */
export const attachmentsBySender = (
  mapped: readonly MappedCampaign[]
): Map<
  string,
  { readonly entry: MappedCampaign; readonly via: Attachment }[]
> => {
  const bySender = new Map<
    string,
    { readonly entry: MappedCampaign; readonly via: Attachment }[]
  >();

  for (const entry of mapped) {
    for (const { sender, via } of entry.attached) {
      bySender.set(sender.ref, [
        ...(bySender.get(sender.ref) ?? []),
        { entry, via },
      ]);
    }
  }

  return bySender;
};
