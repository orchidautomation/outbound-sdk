// What the in-memory adapter's readers share: the seeded data, paging and
// the lookup of one campaign.

import type { Page, PageQuery } from "../internal/adapter.ts";
import type { CapabilityDeclaration } from "../internal/capabilities.ts";
import type { Channel } from "../internal/entities.ts";
import { OutboundError } from "../internal/errors.ts";
import { isNumber } from "../internal/json.ts";
import type { Identity } from "../internal/record.ts";
import type { MemoryCampaign, MemoryData, MemorySender } from "./data.ts";

export const paginate = <Item>(
  items: readonly Item[],
  query: PageQuery,
  pageSize: number
): Page<Item> => {
  const offset = isNumber(query.next) ? query.next : 0;
  const size = Math.min(query.limit ?? pageSize, pageSize);
  const end = offset + size;

  return end < items.length
    ? { items: items.slice(offset, end), next: end }
    : { items: items.slice(offset, end) };
};

export const notFound = (
  provider: string,
  what: string,
  id: string
): OutboundError =>
  new OutboundError("NotFound", `${what} ${id} was not found`, {
    provider,
    status: 404,
  });

export interface Store {
  readonly identity: Identity;
  readonly data: MemoryData;
  readonly pageSize: number;
  readonly capabilities: CapabilityDeclaration;
  readonly channelOf: (campaignId: string | undefined) => Channel;
  /** Whether a campaign, a stats row, a lead, a message or a sender names this campaign id. */
  readonly mentionsCampaign: (campaignId: string | undefined) => boolean;
}

export const findCampaign = (store: Store, id: string): MemoryCampaign => {
  const seed = store.data.campaigns?.find((campaign) => campaign.id === id);

  if (seed === undefined) {
    throw notFound(store.identity.provider, "Campaign", id);
  }

  return seed;
};

const lower = (value: string): string => value.trim().toLowerCase();

/**
 * Whether the campaign sends from this sender: the sender lists the campaign,
 * or the campaign's settings name its address or one of its tags.
 */
export const sendsFrom = (
  campaign: MemoryCampaign,
  sender: MemorySender
): boolean => {
  const { senderAddresses = [], senderTags = [] } = campaign.settings ?? {};
  const address = sender.address === undefined ? null : lower(sender.address);

  return (
    (sender.campaignIds ?? []).includes(campaign.id) ||
    (address !== null &&
      senderAddresses.some((named) => lower(named) === address)) ||
    (sender.tags ?? []).some((tag) =>
      senderTags.some((named) => lower(named) === lower(tag))
    )
  );
};

/** The addresses of the senders that list the campaign; those with no address cannot be named in a selection. */
export const listedAddresses = (
  data: MemoryData,
  campaignId: string
): string[] =>
  (data.senders ?? []).flatMap((sender) =>
    sender.address !== undefined &&
    (sender.campaignIds ?? []).includes(campaignId)
      ? [sender.address]
      : []
  );

/** The senders a campaign sends from, or every sender when none is asked for. */
export const sendersOf = (
  data: MemoryData,
  campaignId: string | undefined
): MemorySender[] => {
  if (campaignId === undefined) {
    return [...(data.senders ?? [])];
  }

  const campaign = (data.campaigns ?? []).find(
    (each) => each.id === campaignId
  );

  return (data.senders ?? []).filter((sender) =>
    campaign === undefined
      ? (sender.campaignIds ?? []).includes(campaignId)
      : sendsFrom(campaign, sender)
  );
};
