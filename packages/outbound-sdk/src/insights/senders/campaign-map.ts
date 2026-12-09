// The map of which campaigns each sender is attached to, built from the
// campaign side. A provider that keeps each campaign's sender selection in its
// settings (`campaigns.settingsList`) gives every campaign's addresses and
// tags in a few shared reads, and the map matches them to the senders read.
// A provider that does not is asked for each campaign's senders, one listing
// per campaign, and every attachment it returns is marked `listed`.

import type { CampaignSettings } from "../../internal/entities-account.ts";
import type { Campaign, Sender } from "../../internal/entities.ts";
import type { InsightContext } from "../define.ts";
import { readCampaignSenders } from "./read.ts";

/**
 * How a campaign came to use a sender: `sender` when it names the address,
 * `tag` when only a tag the sender carries does, `listed` when the provider
 * listed the sender for the campaign and does not say how.
 */
export type AttachedVia = "listed" | "sender" | "tag";

export interface Attachment {
  readonly campaign: Campaign;
  readonly via: AttachedVia;
  /** The labels of the campaign's tags this sender carries. */
  readonly tags: readonly string[];
}

export type SelectionKind = "both" | "listed" | "none" | "senders" | "tags";

/** One campaign's sender selection, as far as the map could read it. */
export interface CampaignSelection {
  readonly campaign: Campaign;
  readonly kind: SelectionKind;
  /** The senders read that the campaign uses. */
  readonly senders: number;
  /** The labels of the tags it sends from, in its settings' order. */
  readonly tags: readonly string[];
}

export interface SenderCampaignMap {
  /** Every sender known, those listed and any a campaign's own listing added. */
  readonly known: ReadonlyMap<string, Sender>;
  /** The senders listed, in listing order. */
  readonly senders: readonly Sender[];
  /** Each sender's attachments by sender ref. */
  readonly attachments: ReadonlyMap<string, readonly Attachment[]>;
  readonly selections: readonly CampaignSelection[];
}

const lower = (value: string): string => value.trim().toLowerCase();

const attach = (
  attachments: Map<string, Attachment[]>,
  sender: Sender,
  attachment: Attachment
): void => {
  attachments.set(sender.ref, [
    ...(attachments.get(sender.ref) ?? []),
    attachment,
  ]);
};

/** The most campaign settings the shared listing reads before the rest are read one by one. */
const SETTINGS_LISTING_MAX = 1000;

/**
 * Every campaign's settings, matched by the campaign's ref. The listing is
 * read without a cap note of its own, since the campaigns asked about are
 * already capped; one it did not reach is read on its own.
 */
const readSettings = async (
  context: InsightContext,
  campaigns: readonly Campaign[]
): Promise<Map<string, CampaignSettings | null>> => {
  const found = new Map<string, CampaignSettings | null>();

  if (context.outbound.capabilities["campaigns.settingsList"] === false) {
    return found;
  }

  const items =
    campaigns.length === 0
      ? []
      : await context.all(
          context.outbound.campaignSettings.listAll({
            max: SETTINGS_LISTING_MAX,
          })
        );

  for (const settings of items) {
    found.set(settings.campaignRef, settings);
  }

  const left = campaigns.filter((campaign) => !found.has(campaign.ref));

  if (left.length > 0 && context.outbound.capabilities["campaigns.settings"]) {
    const read = await context.each(
      left,
      async (campaign) => ({
        campaign,
        settings: context.one(
          await context.outbound.campaign(campaign.ref).settings()
        ),
      }),
      "campaigns"
    );

    for (const { campaign, settings } of read) {
      found.set(campaign.ref, settings);
    }
  }

  return found;
};

interface Names {
  readonly byAddress: ReadonlyMap<string, Sender>;
  readonly byTag: ReadonlyMap<string, readonly Sender[]>;
}

const namesOf = (senders: readonly Sender[]): Names => {
  const byAddress = new Map<string, Sender>();
  const byTag = new Map<string, Sender[]>();

  for (const sender of senders) {
    if (sender.address !== null) {
      byAddress.set(lower(sender.address), sender);
    }

    for (const tag of sender.tags) {
      byTag.set(lower(tag), [...(byTag.get(lower(tag)) ?? []), sender]);
    }
  }

  return { byAddress, byTag };
};

const kindOf = (
  settings: CampaignSettings["senderSelection"]
): SelectionKind => {
  const named = (settings?.senders.length ?? 0) > 0;
  const tagged = (settings?.tags.length ?? 0) > 0;

  if (named && tagged) {
    return "both";
  }

  if (named) {
    return "senders";
  }

  return tagged ? "tags" : "none";
};

/**
 * Maps `senders` to the `campaigns` they are used by. `maxSenders` is the cap
 * on a campaign's own sender listing when the provider has no selection.
 */
export const mapSenderCampaigns = async (
  context: InsightContext,
  input: {
    readonly senders: readonly Sender[];
    readonly campaigns: readonly Campaign[];
    readonly maxSenders: number;
  }
): Promise<SenderCampaignMap> => {
  const { campaigns, senders } = input;
  const settings = await readSettings(context, campaigns);
  const names = namesOf(senders);
  const known = new Map(senders.map((sender) => [sender.ref, sender]));
  const attachments = new Map<string, Attachment[]>();
  const selections: CampaignSelection[] = [];
  let unnamed = false;

  const fromListing: Campaign[] = [];

  for (const campaign of campaigns) {
    const selection = settings.get(campaign.ref)?.senderSelection ?? null;

    if (selection === null) {
      fromListing.push(campaign);
      continue;
    }

    const labels = selection.tags.flatMap((tag) => tag.label ?? []);
    unnamed ||= selection.tags.some((tag) => tag.label === null);

    const used = new Map<string, Attachment>();

    for (const address of selection.senders) {
      const sender = names.byAddress.get(lower(address));

      if (sender !== undefined) {
        used.set(sender.ref, { campaign, tags: [], via: "sender" });
      }
    }

    for (const label of labels) {
      for (const sender of names.byTag.get(lower(label)) ?? []) {
        const before = used.get(sender.ref);

        used.set(sender.ref, {
          campaign,
          tags: [...(before?.tags ?? []), label],
          via: before?.via ?? "tag",
        });
      }
    }

    for (const [ref, attachment] of used) {
      const sender = known.get(ref);

      if (sender !== undefined) {
        attach(attachments, sender, attachment);
      }
    }

    selections.push({
      campaign,
      kind: kindOf(selection),
      senders: used.size,
      tags: labels,
    });
  }

  if (unnamed) {
    context.note(
      "A campaign sends from a tag whose label Instantly did not return, so the senders on that tag could not be matched."
    );
  }

  const listed = await context.each(
    fromListing,
    async (campaign) => ({
      campaign,
      own: await readCampaignSenders(
        context,
        campaign,
        input.maxSenders,
        "max_senders"
      ),
    }),
    "campaigns"
  );

  for (const { campaign, own } of listed) {
    for (const sender of own) {
      known.set(sender.ref, sender);
      attach(attachments, sender, { campaign, tags: [], via: "listed" });
    }

    selections.push({
      campaign,
      kind: "listed",
      senders: own.length,
      tags: [],
    });
  }

  const order = new Map(
    campaigns.map((campaign, index) => [campaign.ref, index])
  );

  return {
    attachments,
    known,
    selections: selections.toSorted(
      (left, right) =>
        (order.get(left.campaign.ref) ?? 0) -
        (order.get(right.campaign.ref) ?? 0)
    ),
    senders,
  };
};
