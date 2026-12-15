// The in-memory adapter's account-level reads.

import type { Adapter, PageQuery } from "../internal/adapter.ts";
import type { LeadProgress } from "../internal/entities.ts";
import { recordBase } from "../internal/record.ts";
import { makeRef } from "../internal/ref.ts";
import {
  toBlockEntry,
  toHealth,
  toList,
  toPlacementTest,
  toSettings,
  toTag,
  toWebhook,
} from "./account.ts";
import { toLead, toSubsequence } from "./data.ts";
import { findCampaign, notFound, paginate } from "./store.ts";
import type { Store } from "./store.ts";

type AccountReads = Pick<
  Adapter,
  | "getCampaignProgress"
  | "getCampaignSettings"
  | "getList"
  | "listCampaignSettings"
  | "getSenderHealth"
  | "getWebhook"
  | "listBlocklist"
  | "listLists"
  | "listPlacementTests"
  | "listSubsequences"
  | "listTags"
  | "listWebhooks"
>;

/** A campaign's settings, and every campaign's, with the senders each names. */
const settingsReads = (
  store: Store
): Pick<Adapter, "getCampaignSettings" | "listCampaignSettings"> => ({
  getCampaignSettings: (id) => {
    const campaign = findCampaign(store, id);

    return Promise.resolve(
      toSettings(store.identity, id, campaign.settings ?? {}, campaign)
    );
  },
  listCampaignSettings: (query) =>
    Promise.resolve(
      paginate(
        (store.data.campaigns ?? []).map((campaign) =>
          toSettings(
            store.identity,
            campaign.id,
            campaign.settings ?? {},
            campaign
          )
        ),
        query,
        store.pageSize
      )
    ),
});

export const accountReads = (store: Store): AccountReads => {
  const { data, identity, pageSize } = store;

  const page = <Item>(items: readonly Item[], query: PageQuery) =>
    Promise.resolve(paginate(items, query, pageSize));

  // A list's size is the number of seeded leads on it.
  const sizeOf = (listId: string): number =>
    (data.leads ?? []).filter((lead) => (lead.listIds ?? []).includes(listId))
      .length;

  return {
    ...settingsReads(store),
    // Counted from the seeded leads of the campaign, by their progress.
    getCampaignProgress: (id) => {
      findCampaign(store, id);

      const mine = (data.leads ?? []).filter((lead) => lead.campaignId === id);

      const counted = (progress: LeadProgress): number =>
        mine.filter((lead) => toLead(identity, lead).progress === progress)
          .length;

      return Promise.resolve({
        ...recordBase(identity, id, null),
        blocked: null,
        campaignRef: makeRef(identity.provider, identity.workspaceId, id),
        completed: counted("completed"),
        failed: null,
        inProgress: counted("active"),
        leads: mine.length,
        notStarted: null,
        skipped: counted("skipped"),
        stopped: counted("paused"),
      });
    },
    getList: (id) => {
      const seed = data.lists?.find((list) => list.id === id);

      return seed === undefined
        ? Promise.reject(notFound(identity.provider, "List", id))
        : Promise.resolve(toList(identity, seed, sizeOf(seed.id)));
    },
    getSenderHealth: (id) => {
      const seed = data.senders?.find((sender) => sender.id === id);

      return seed === undefined
        ? Promise.reject(notFound(identity.provider, "Sender", id))
        : Promise.resolve(toHealth(identity, seed, seed.health ?? {}));
    },
    listBlocklist: (query) =>
      page(
        (data.blocklist ?? []).map((seed) => toBlockEntry(identity, seed)),
        query
      ),
    getWebhook: (id) => {
      const seed = data.webhooks?.find((webhook) => webhook.id === id);

      return seed === undefined
        ? Promise.reject(notFound(identity.provider, "Webhook", id))
        : Promise.resolve(toWebhook(identity, seed));
    },
    listLists: (query) =>
      page(
        (data.lists ?? []).map((seed) =>
          toList(identity, seed, sizeOf(seed.id))
        ),
        query
      ),
    listPlacementTests: (query) =>
      page(
        (data.placementTests ?? []).map((seed) =>
          toPlacementTest(identity, seed)
        ),
        query
      ),
    listSubsequences: (query) => {
      const campaign = findCampaign(store, query.campaignId);

      return page(
        (campaign.subsequences ?? []).map((seed) =>
          toSubsequence(identity, campaign, seed)
        ),
        query
      );
    },
    listTags: (query) =>
      page(
        (data.tags ?? []).map((seed) => toTag(identity, seed)),
        query
      ),
    listWebhooks: (query) =>
      page(
        (data.webhooks ?? []).flatMap((seed) =>
          query.campaignId === undefined || seed.campaignId === query.campaignId
            ? [toWebhook(identity, seed)]
            : []
        ),
        query
      ),
  };
};
