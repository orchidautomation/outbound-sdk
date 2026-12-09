// sender_load: senders that are overused or unused.

import { z } from "zod";

import type {
  Campaign,
  CampaignStatus,
  Sender,
} from "../../internal/entities.ts";
import { campaignStatusSchema } from "../../internal/vocabulary.ts";
import { readCampaignsIn } from "../capped.ts";
import type { Capped } from "../capped.ts";
import { defineInsight } from "../define.ts";
import { statusesInput } from "../fields.ts";
import { mapSenderCampaigns } from "./campaign-map.ts";
import type { Attachment, SenderCampaignMap } from "./campaign-map.ts";
import { readSenders } from "./read.ts";

const input = z.object({
  max_campaigns: z
    .number()
    .int()
    .min(1)
    .max(1000)
    .default(50)
    .describe(
      "The most campaigns to read in the statuses asked for. Without sender selection in campaign settings, each costs one listing of its senders."
    ),
  max_campaigns_per_sender: z
    .number()
    .int()
    .min(1)
    .default(3)
    .describe(
      "A sender attached to more campaigns than this is overused. A tag's campaigns per sender is judged against it too"
    ),
  max_senders: z
    .number()
    .int()
    .min(1)
    .max(1000)
    .default(1000)
    .describe(
      "Most senders to read, for the workspace and each campaign: 1 request per 100 (Instantly campaigns: 2 per 100 mailboxes)."
    ),
  statuses: statusesInput(["active"]),
});

export interface LoadedSender {
  readonly sender: string;
  readonly address: string | null;
  readonly name: string | null;
  readonly status: string;
  readonly dailyLimit: number | null;
}

export interface OverusedSender extends LoadedSender {
  /** How many of the campaigns read the sender is attached to. */
  readonly campaigns: number;
  readonly over: number;
  readonly campaignRefs: readonly string[];
  readonly finding: string;
}

export type CampaignSenderIssue =
  | "inactive_sender"
  | "no_sender"
  | "single_sender";

/** A campaign that uses a sender, for the senders no campaign in the statuses asked for uses. */
export interface UsedBy {
  readonly campaign: string;
  readonly campaignName: string;
  readonly status: CampaignStatus;
}

export interface UnusedSender extends LoadedSender {
  /** The campaigns read, in other statuses, that use the sender. */
  readonly campaigns: readonly UsedBy[];
}

/** The campaigns that send from one tag, judged together: every sender carrying the tag shares them. */
export interface SenderPool {
  readonly tag: string;
  /** Senders read that carry the tag. */
  readonly senders: number;
  readonly campaigns: number;
  readonly campaignRefs: readonly string[];
  /** Campaigns per sender in the pool. */
  readonly perSender: number;
  /** `true` when `perSender` is over the limit of campaigns per sender. */
  readonly overused: boolean;
  readonly finding: string;
}

export interface CampaignSenderRisk {
  readonly campaign: string;
  readonly campaignName: string;
  readonly senders: number;
  readonly issues: readonly CampaignSenderIssue[];
  /** The campaign's senders whose status is not active. */
  readonly inactive: readonly LoadedSender[];
  readonly finding: string;
}

export interface SenderLoad {
  /**
   * Senders in more of the campaigns than allowed, the most loaded first. A
   * sender that campaigns reach only through a shared tag is judged in
   * `pools` instead.
   */
  readonly overused: readonly OverusedSender[];
  /** Active senders attached to no campaign read, of any status. */
  readonly unused: readonly LoadedSender[];
  /** Active senders attached to no campaign in the statuses asked for, each with the campaigns in other statuses that use it. */
  readonly unusedInStatuses: readonly UnusedSender[];
  /** One entry for each tag the campaigns in the statuses asked for send from. */
  readonly pools: readonly SenderPool[];
  /** Campaigns with no sender, one sender, or a sender that is not active. */
  readonly campaigns: readonly CampaignSenderRisk[];
  readonly totals: {
    readonly senders: number;
    readonly activeSenders: number;
    readonly campaigns: number;
    readonly overused: number;
    readonly unused: number;
    readonly unusedInStatuses: number;
    readonly pools: number;
    readonly overusedPools: number;
    readonly campaignsAtRisk: number;
  };
  readonly maxCampaignsPerSender: number;
}

const loaded = (sender: Sender): LoadedSender => ({
  address: sender.address,
  dailyLimit: sender.dailyLimit,
  name: sender.name,
  sender: sender.ref,
  status: sender.status,
});

const riskOf = (
  campaign: Campaign,
  senders: readonly Sender[]
): CampaignSenderRisk | null => {
  const inactive = senders.filter((sender) => sender.status !== "active");

  const issues: CampaignSenderIssue[] = [
    ...(senders.length === 0 ? ["no_sender" as const] : []),
    ...(senders.length === 1 ? ["single_sender" as const] : []),
    ...(inactive.length > 0 ? ["inactive_sender" as const] : []),
  ];

  if (issues.length === 0) {
    return null;
  }

  const count = senders.length === 1 ? "1 sender" : `${senders.length} senders`;

  return {
    campaign: campaign.ref,
    campaignName: campaign.name,
    finding:
      inactive.length > 0
        ? `${campaign.name} has ${count}, ${inactive.length} of them not active.`
        : `${campaign.name} has ${count}.`,
    inactive: inactive.map(loaded),
    issues,
    senders: senders.length,
  };
};

const ALL_STATUSES = campaignStatusSchema.options;

/**
 * How many campaigns in other statuses are read, which only decide whether a
 * sender is unused. A provider that keeps each campaign's sender selection in
 * its settings reads them in pages of 100, so it reads as many as an insight
 * may; one that does not costs a sender listing for each, so it reads as many
 * as the statuses asked for.
 */
const OTHERS_MAX = 1000;

const othersMax = (settingsList: boolean, maxCampaigns: number): number =>
  settingsList ? OTHERS_MAX : maxCampaigns;

const lower = (value: string): string => value.trim().toLowerCase();

const nameOf = (sender: Sender): string =>
  sender.address ?? sender.name ?? sender.ref;

/** The senders each campaign uses, from the senders' attachments. */
const sendersByCampaign = (map: SenderCampaignMap): Map<string, Sender[]> => {
  const byCampaign = new Map<string, Sender[]>();

  for (const [ref, attached] of map.attachments) {
    const sender = map.known.get(ref);

    if (sender === undefined) {
      continue;
    }

    for (const { campaign } of attached) {
      byCampaign.set(campaign.ref, [
        ...(byCampaign.get(campaign.ref) ?? []),
        sender,
      ]);
    }
  }

  return byCampaign;
};

/** The pools: every tag some campaign in `inRefs` sends from, with how many campaigns share its senders. */
const poolsOf = (
  map: SenderCampaignMap,
  inRefs: ReadonlySet<string>,
  allowed: number
): SenderPool[] => {
  const tags = new Map<
    string,
    { label: string; campaigns: string[]; senders: Set<string> }
  >();

  for (const selection of map.selections) {
    if (!inRefs.has(selection.campaign.ref)) {
      continue;
    }

    for (const label of selection.tags) {
      const pool = tags.get(lower(label)) ?? {
        campaigns: [],
        label,
        senders: new Set<string>(),
      };

      pool.campaigns.push(selection.campaign.ref);
      tags.set(lower(label), pool);
    }
  }

  for (const [ref, attached] of map.attachments) {
    for (const { campaign, tags: carried } of attached) {
      for (const label of carried) {
        if (inRefs.has(campaign.ref)) {
          tags.get(lower(label))?.senders.add(ref);
        }
      }
    }
  }

  return [...tags.values()]
    .flatMap((pool): SenderPool[] => {
      if (pool.senders.size === 0) {
        return [];
      }

      const perSender = pool.campaigns.length / pool.senders.size;
      const overused = perSender > allowed;

      return [
        {
          campaignRefs: pool.campaigns,
          campaigns: pool.campaigns.length,
          finding: overused
            ? `${pool.campaigns.length} campaigns send from the tag ${pool.label}, which ${pool.senders.size === 1 ? "1 sender carries" : `${pool.senders.size} senders carry`}: ${perSender} campaigns per sender, over the limit of ${allowed}.`
            : `${pool.campaigns.length} campaigns share the tag ${pool.label}, carried by ${pool.senders.size} senders: ${perSender} campaigns per sender.`,
          overused,
          perSender,
          senders: pool.senders.size,
          tag: pool.label,
        },
      ];
    })
    .toSorted((left, right) => right.perSender - left.perSender);
};

/** The attachments that count toward a sender being overused: those a campaign names or a provider lists, not those through a shared tag. */
const counted = (
  attached: readonly Attachment[],
  inRefs: ReadonlySet<string>
): Attachment[] =>
  attached.filter(
    ({ campaign, via }) => via !== "tag" && inRefs.has(campaign.ref)
  );

interface Unused {
  readonly unused: readonly Sender[];
  readonly unusedInStatuses: readonly UnusedSender[];
}

/** The active senders no campaign uses, and those no campaign in `inRefs` uses, with the campaigns that do. */
const unusedOf = (
  active: readonly Sender[],
  map: SenderCampaignMap,
  inRefs: ReadonlySet<string>
): Unused => {
  const unused: Sender[] = [];
  const unusedInStatuses: UnusedSender[] = [];

  for (const sender of active) {
    const attached = map.attachments.get(sender.ref) ?? [];

    if (attached.length === 0) {
      unused.push(sender);
    }

    if (!attached.some(({ campaign }) => inRefs.has(campaign.ref))) {
      unusedInStatuses.push({
        ...loaded(sender),
        campaigns: attached.map(({ campaign }) => ({
          campaign: campaign.ref,
          campaignName: campaign.name,
          status: campaign.status,
        })),
      });
    }
  }

  return { unused, unusedInStatuses };
};

export const senderLoad = defineInsight({
  description:
    "Senders that are overused or unused: the senders attached to more campaigns than allowed, the active senders attached to no campaign of any status, and the campaigns that run on a single sender, on none, or on a sender that is not active. Campaigns that send from one shared tag are judged as a pool: campaigns per sender in the tag, not one count for every sender. Use it when sends are uneven or before adding a campaign or removing a mailbox. Only campaigns in the given statuses count toward overused and the campaigns at risk. `unused` means no campaign of any status uses the sender, so one used only by a paused or draft campaign is not unused; `unusedInStatuses` lists the senders the given statuses do not use, with the campaigns of other statuses that do. Costs a sender and a campaign listing, then, where the provider keeps each campaign's sender selection in its settings, one listing of those settings; otherwise one listing of each campaign's senders.",
  inputSchema: input,
  key: "senderLoad",
  cost: (values, price) => {
    const asked = new Set(values.statuses).size;
    const rest = ALL_STATUSES.length - asked;
    const settingsList = price.capabilities["campaigns.settingsList"] !== false;
    const beyond = othersMax(settingsList, values.max_campaigns);

    return (
      price.list("senders.list", values.max_senders) +
      price.campaignsIn(asked, values.max_campaigns) +
      // The other statuses only decide `unused`, so a run need not afford them.
      (rest > 0 ? price.upTo(price.campaignsIn(rest, beyond)) : 0) +
      (settingsList
        ? price.list(
            "campaigns.settingsList",
            values.max_campaigns + (rest > 0 ? beyond : 0)
          )
        : price.campaigns(values.max_campaigns) *
            price.campaignSenders(values.max_senders) +
          (rest > 0
            ? price.upTo(
                price.campaigns(beyond) *
                  price.campaignSenders(values.max_senders)
              )
            : 0))
    );
  },
  scales: "max_campaigns",
  name: "sender_load",
  needs: ["senders.list"],
  needsFor: (_values, capabilities) =>
    capabilities["campaigns.settingsList"] === false
      ? ["senders.byCampaign"]
      : [],
  partialOnCap: true,
  next: "Use sender_capacity to see whether the senders can cover the campaigns' daily limits, warmup_readiness for the senders that are not active, or sender_campaigns for the campaigns each sender is used by.",
  run: async (context, options) => {
    const allowed = options.max_campaigns_per_sender;
    const wanted = new Set(options.statuses);

    const { items: senders } = await readSenders(context, options.max_senders);

    const listed = await readCampaignsIn(
      context,
      options.statuses,
      options.max_campaigns
    );

    const inStatuses = listed.items;

    const rest = ALL_STATUSES.filter((status) => !wanted.has(status));

    // The other statuses only decide whether a sender is unused. When the cap
    // leaves some unread, a sender they use may still look unused.
    const beyondMax = othersMax(
      context.outbound.capabilities["campaigns.settingsList"] !== false,
      options.max_campaigns
    );

    const beyond: Capped<Campaign> =
      rest.length === 0
        ? { capped: false, items: [] }
        : await readCampaignsIn(
            context,
            rest,
            beyondMax,
            "max_campaigns",
            true
          );

    if (beyond.capped) {
      context.partial(
        `Campaigns in other statuses were read only up to ${beyondMax}, so a sender listed as unused (max_campaigns) may still be used by a campaign that was not read.`
      );
    }

    const map = await mapSenderCampaigns(context, {
      campaigns: [...inStatuses, ...beyond.items],
      maxSenders: options.max_senders,
      senders,
    });

    const inRefs = new Set(inStatuses.map((campaign) => campaign.ref));
    const byCampaign = sendersByCampaign(map);
    const risks: CampaignSenderRisk[] = [];

    for (const campaign of inStatuses) {
      const risk = riskOf(campaign, byCampaign.get(campaign.ref) ?? []);

      if (risk !== null) {
        risks.push(risk);
      }
    }

    const overused = [...map.attachments]
      .flatMap(([ref, attached]): OverusedSender[] => {
        const sender = map.known.get(ref);

        const refs = counted(attached, inRefs).map(
          ({ campaign }) => campaign.ref
        );

        return sender === undefined || refs.length <= allowed
          ? []
          : [
              {
                ...loaded(sender),
                campaignRefs: refs,
                campaigns: refs.length,
                finding: `${nameOf(sender)} is attached to ${refs.length} campaigns, ${refs.length - allowed} over the limit of ${allowed}.`,
                over: refs.length - allowed,
              },
            ];
      })
      .toSorted((left, right) => right.campaigns - left.campaigns);

    const pools = poolsOf(map, inRefs, allowed);

    const active = senders.filter((sender) => sender.status === "active");
    const { unused, unusedInStatuses } = unusedOf(active, map, inRefs);

    const answer: SenderLoad = {
      campaigns: risks.toSorted(
        (left, right) => right.issues.length - left.issues.length
      ),
      maxCampaignsPerSender: allowed,
      overused,
      pools,
      totals: {
        activeSenders: active.length,
        campaigns: inStatuses.length,
        campaignsAtRisk: risks.length,
        overused: overused.length,
        overusedPools: pools.filter((pool) => pool.overused).length,
        pools: pools.length,
        senders: senders.length,
        unused: unused.length,
        unusedInStatuses: unusedInStatuses.length,
      },
      unused: unused.map(loaded),
      unusedInStatuses,
    };

    return answer;
  },
});
