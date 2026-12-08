// The account-level collections and lookups, and the capability each needs.

import { requireCapability } from "../capabilities.ts";
import {
  blockEntrySchema,
  campaignProgressSchema,
  campaignSettingsSchema,
  leadListSchema,
  placementTestSchema,
  senderHealthSchema,
  tagSchema,
  webhookSubscriptionSchema,
} from "../entities-account.ts";
import type {
  BlockEntry,
  CampaignProgress,
  CampaignSettings,
  LeadList,
  PlacementTest,
  SenderHealth,
  Tag,
  WebhookSubscription,
} from "../entities-account.ts";
import { sequenceSchema } from "../entities.ts";
import type { Sequence } from "../entities.ts";
import { OutboundError } from "../errors.ts";
import type { SenderFilters, WebhookFilters } from "./api.ts";
import type { GetSpec, ListSpec } from "./collections.ts";
import type { Core } from "./core.ts";

type NoFilters = Record<never, never>;

const refOf = (item: { readonly ref: string }): string => item.ref;

export const settingsGet = (core: Core): GetSpec<CampaignSettings> => ({
  action: "campaigns.settings",
  prepare: () => {
    requireCapability(
      core.gate,
      "campaigns.settings",
      "Reading a campaign's settings"
    );
  },
  schema: campaignSettingsSchema,
  toOperation: (id) => ({ id, kind: "campaigns.settings" }),
  what: "Settings for campaign",
});

export const progressGet = (core: Core): GetSpec<CampaignProgress> => ({
  action: "campaigns.progress",
  prepare: () => {
    requireCapability(
      core.gate,
      "campaigns.progress",
      "Reading a campaign's progress"
    );
  },
  schema: campaignProgressSchema,
  toOperation: (id) => ({ id, kind: "campaigns.progress" }),
  what: "Progress for campaign",
});

export const settingsList = (
  core: Core
): ListSpec<CampaignSettings, NoFilters> => ({
  action: "campaigns.settingsList",
  takes: {},
  keyOf: refOf,
  prepare: () => {
    requireCapability(
      core.gate,
      "campaigns.settingsList",
      "Listing every campaign's settings"
    );

    return {};
  },
  schema: campaignSettingsSchema,
  toOperation: (_filters, page) => ({
    kind: "campaigns.settingsList",
    query: page,
  }),
});

export const healthGet = (core: Core): GetSpec<SenderHealth> => ({
  action: "senders.health",
  prepare: () => {
    requireCapability(core.gate, "senders.health", "Reading a sender's health");
  },
  schema: senderHealthSchema,
  toOperation: (id) => ({ id, kind: "senders.health" }),
  what: "Health for sender",
});

export const healthList = (
  core: Core
): ListSpec<SenderHealth, SenderFilters> => ({
  action: "senders.healthList",
  takes: { campaignId: true },
  keyOf: (item) => item.senderRef,
  prepare: (filters) => {
    requireCapability(
      core.gate,
      "senders.healthList",
      "Listing every sender's health"
    );

    if (filters.campaignId !== undefined) {
      requireCapability(
        core.gate,
        "senders.byCampaign",
        "Listing a campaign's senders"
      );
    }

    return { campaignId: filters.campaignId };
  },
  schema: senderHealthSchema,
  toOperation: (filters, page) => ({
    kind: "senders.healthList",
    query: { ...filters, ...page },
  }),
});

export const subsequenceList = (
  core: Core
): ListSpec<Sequence, { readonly campaignId?: string | undefined }> => ({
  action: "sequence.subsequences",
  takes: { campaignId: true },
  keyOf: refOf,
  prepare: (filters) => {
    requireCapability(
      core.gate,
      "sequence.subsequences",
      "Listing a campaign's subsequences"
    );

    return { campaignId: filters.campaignId };
  },
  schema: sequenceSchema,
  toOperation: (filters, page) => {
    if (filters.campaignId === undefined) {
      throw new OutboundError("Invalid", "Subsequences need a campaign id");
    }

    return {
      kind: "sequence.subsequences",
      query: { campaignId: filters.campaignId, ...page },
    };
  },
});

export const listList = (core: Core): ListSpec<LeadList, NoFilters> => ({
  action: "lists.list",
  takes: {},
  keyOf: refOf,
  prepare: () => {
    requireCapability(core.gate, "lists.list", "Listing lead lists");

    return {};
  },
  schema: leadListSchema,
  toOperation: (_filters, page) => ({ kind: "lists.list", query: page }),
});

export const listGet = (core: Core): GetSpec<LeadList> => ({
  action: "lists.get",
  prepare: () => {
    requireCapability(core.gate, "lists.get", "Reading a lead list");
  },
  schema: leadListSchema,
  toOperation: (id) => ({ id, kind: "lists.get" }),
  what: "List",
});

export const webhookGet = (core: Core): GetSpec<WebhookSubscription> => ({
  action: "webhooks.get",
  prepare: () => {
    requireCapability(core.gate, "webhooks.get", "Reading a webhook");
  },
  schema: webhookSubscriptionSchema,
  toOperation: (id) => ({ id, kind: "webhooks.get" }),
  what: "Webhook",
});

export const blocklistList = (core: Core): ListSpec<BlockEntry, NoFilters> => ({
  action: "blocklist.list",
  takes: {},
  keyOf: refOf,
  prepare: () => {
    requireCapability(core.gate, "blocklist", "Listing the block list");

    return {};
  },
  schema: blockEntrySchema,
  toOperation: (_filters, page) => ({ kind: "blocklist.list", query: page }),
});

export const placementTestList = (
  core: Core
): ListSpec<PlacementTest, NoFilters> => ({
  action: "placementTests.list",
  takes: {},
  keyOf: refOf,
  prepare: () => {
    requireCapability(
      core.gate,
      "placementTests.list",
      "Listing inbox placement tests"
    );

    return {};
  },
  schema: placementTestSchema,
  toOperation: (_filters, page) => ({
    kind: "placementTests.list",
    query: page,
  }),
});

export const tagList = (core: Core): ListSpec<Tag, NoFilters> => ({
  action: "tags.list",
  takes: {},
  keyOf: refOf,
  prepare: () => {
    requireCapability(core.gate, "tags", "Listing tags");

    return {};
  },
  schema: tagSchema,
  toOperation: (_filters, page) => ({ kind: "tags.list", query: page }),
});

export const webhookList = (
  core: Core
): ListSpec<WebhookSubscription, WebhookFilters> => ({
  action: "webhooks.list",
  takes: { campaignId: true },
  keyOf: refOf,
  prepare: (filters) => {
    requireCapability(core.gate, "webhooks.list", "Listing webhooks");

    return { campaignId: filters.campaignId };
  },
  schema: webhookSubscriptionSchema,
  toOperation: (filters, page) => ({
    kind: "webhooks.list",
    query: { ...filters, ...page },
  }),
});
