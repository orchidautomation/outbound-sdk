// sender_load: senders that are overused or unused.

import { z } from "zod";

import type {
  Campaign,
  CampaignStatus,
  Sender,
} from "../../internal/entities.ts";
import { plural } from "../../internal/numbers.ts";
import { campaignStatusSchema } from "../../internal/vocabulary.ts";
import { readCapped } from "../capped.ts";
import { defineInsight } from "../define.ts";
import type { InsightContext } from "../define.ts";
import { statusesInput } from "../fields.ts";
import {
  attachmentsBySender,
  readCampaignMap,
  SETTINGS_AT_MOST,
} from "./campaign-map.ts";
import type { MappedCampaign } from "./campaign-map.ts";
import { readCampaigns, readSenders } from "./read.ts";

const input = z.object({
  max_campaigns: z
    .number()
    .int()
    .min(1)
    .max(1000)
    .default(50)
    .describe(
      "The most campaigns to read in the given statuses, and the most more in other statuses, to tell which senders are unused. Where the tool lists every campaign's settings they are read together; otherwise each campaign costs one listing of its senders."
    ),
  max_campaigns_per_sender: z
    .number()
    .int()
    .min(1)
    .default(3)
    .describe("A sender attached to more campaigns than this is overused"),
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

/** A campaign, of a status the answer was not asked about, that a sender is attached to. */
export interface OtherCampaign {
  readonly campaign: string;
  readonly campaignName: string;
  readonly status: CampaignStatus;
}

export interface UnusedSender extends LoadedSender {
  /** The campaigns outside `statuses` that use the sender; empty when it is on none of any status. */
  readonly campaigns: readonly OtherCampaign[];
}

/** The senders carrying one tag that campaigns send from, judged as one pool. */
export interface SenderPool {
  readonly tag: string;
  /** Senders read that carry the tag. */
  readonly senders: number;
  /** Campaigns read, in `statuses`, that send from the tag. */
  readonly campaigns: number;
  readonly campaignRefs: readonly string[];
  /** Campaigns per sender: the load each pool member carries, if shared evenly. */
  readonly perSender: number;
  readonly overused: boolean;
  readonly finding: string;
}

export type CampaignSenderIssue =
  | "inactive_sender"
  | "no_sender"
  | "single_sender";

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
   * Senders in more campaigns than allowed, the most loaded first. A sender
   * counts the campaigns that name its address, or that the vendor lists it
   * on; campaigns that reach it only through a tag are judged in `pools`.
   */
  readonly overused: readonly OverusedSender[];
  /** Active senders attached to no campaign read, of any status. */
  readonly unused: readonly LoadedSender[];
  /** Active senders attached to no campaign in `statuses`, each with the campaigns of other statuses that use it. */
  readonly unusedInStatuses: readonly UnusedSender[];
  /** Tag pools: campaigns that send from one tag, per sender carrying it. */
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
 * The campaigns outside `statuses`, so a sender used only by them is not
 * called unused: one walk of the listing of every campaign, which stops at
 * twice `max_campaigns` records. Where it stops short the answer is marked
 * incomplete.
 */
const readOthers = async (
  context: InsightContext,
  statuses: readonly CampaignStatus[],
  taken: ReadonlySet<string>,
  max: number
): Promise<Campaign[]> => {
  if (ALL_STATUSES.every((status) => statuses.includes(status))) {
    return [];
  }

  // Where every campaign's settings are listed, the others cost nothing more
  // to place, so the walk reads up to the most one settings listing covers.
  const listed = context.outbound.capabilities["campaigns.settingsList"];

  const { items } = await readCapped(
    context,
    (cap) => context.outbound.campaigns.listAll({ max: cap }),
    {
      input: "max_campaigns",
      max: listed ? SETTINGS_AT_MOST : 2 * max,
      what: "campaigns while looking for those in other statuses",
    }
  );

  const others = items.filter(
    (campaign) =>
      !statuses.includes(campaign.status) && !taken.has(campaign.ref)
  );

  return listed ? others : others.slice(0, max);
};

const poolsOf = (
  inStatuses: readonly MappedCampaign[],
  senders: readonly Sender[],
  allowed: number
): SenderPool[] => {
  const labels = new Map<string, string>();

  for (const entry of inStatuses) {
    for (const tag of entry.tags) {
      labels.set(tag.toLowerCase(), labels.get(tag.toLowerCase()) ?? tag);
    }
  }

  return [...labels].flatMap(([key, tag]): SenderPool[] => {
    const members = senders.filter((sender) =>
      sender.tags.some((own) => own.toLowerCase() === key)
    );

    const using = inStatuses.filter((entry) =>
      entry.tags.some((own) => own.toLowerCase() === key)
    );

    if (members.length === 0) {
      return [];
    }

    const perSender = Math.round((using.length / members.length) * 1000) / 1000;
    const overused = perSender > allowed;

    const shared = `${plural(using.length, "campaign")} ${using.length === 1 ? "sends" : "send"} from ${plural(members.length, "sender")} tagged ${tag}`;
    const load = `${perSender} ${perSender === 1 ? "campaign" : "campaigns"} per sender`;

    return [
      {
        campaignRefs: using.map((entry) => entry.campaign.ref),
        campaigns: using.length,
        finding: overused
          ? `${shared}: ${load}, over the limit of ${allowed}.`
          : `${shared}: ${load}, within the limit of ${allowed}.`,
        overused,
        perSender,
        senders: members.length,
        tag,
      },
    ];
  });
};

/** Senders past the limit on the campaigns that name them or list them; a tag is a pool. */
const overusedOf = (
  here: readonly MappedCampaign[],
  known: ReadonlyMap<string, Sender>,
  allowed: number
): OverusedSender[] => {
  const counted = new Map<string, string[]>();

  for (const entry of here) {
    for (const { sender, via } of entry.attached) {
      if (via !== "tag") {
        counted.set(sender.ref, [
          ...(counted.get(sender.ref) ?? []),
          entry.campaign.ref,
        ]);
      }
    }
  }

  return [...counted]
    .flatMap(([ref, refs]): OverusedSender[] => {
      const sender = known.get(ref);

      return sender === undefined || refs.length <= allowed
        ? []
        : [
            {
              ...loaded(sender),
              campaignRefs: refs,
              campaigns: refs.length,
              finding: `${sender.address ?? sender.name ?? ref} is attached to ${refs.length} campaigns, ${refs.length - allowed} over the limit of ${allowed}.`,
              over: refs.length - allowed,
            },
          ];
    })
    .toSorted((left, right) => right.campaigns - left.campaigns);
};

export const senderLoad = defineInsight({
  description:
    "Senders that are overused or unused: the senders attached to more campaigns than allowed, the active senders attached to no campaign of any status (unused) or to none in the given statuses (unusedInStatuses, with the campaigns of other statuses that use them), the tag pools campaigns share, and the campaigns that run on a single sender, on none, or on a sender that is not active. Use it when sends are uneven, before adding a campaign, or before removing a mailbox. Campaigns that send from a tag count as one pool, not as every member being overused. Costs a sender and a campaign listing, then every campaign's settings in a few shared requests where the tool lists them, otherwise one listing of each campaign's senders. Overuse and campaign risks cover the campaigns in the given statuses (active by default); a sender used only by a paused or draft campaign is not unused.",
  inputSchema: input,
  key: "senderLoad",
  cost: (values, price) => {
    const others = Math.min(
      ALL_STATUSES.length - new Set(values.statuses).size,
      1
    );

    return (
      price.list("senders.list", values.max_senders) +
      price.campaignsIn(new Set(values.statuses).size, values.max_campaigns) +
      others *
        price.list(
          "campaigns.list",
          price.capabilities["campaigns.settingsList"]
            ? SETTINGS_AT_MOST
            : 2 * values.max_campaigns
        ) +
      (price.capabilities["campaigns.settingsList"]
        ? price.list("campaigns.settingsList", SETTINGS_AT_MOST)
        : price.campaigns(values.max_campaigns * (1 + others)) *
          price.campaignSenders(values.max_senders))
    );
  },
  scales: "max_campaigns",
  name: "sender_load",
  needs: ["senders.list"],
  needsFor: (_values, capabilities) => [
    capabilities["campaigns.settingsList"]
      ? "campaigns.settingsList"
      : "senders.byCampaign",
  ],
  partialOnCap: true,
  next: "Use sender_capacity to see whether the senders can cover the campaigns' daily limits, or warmup_readiness for the senders that are not active.",
  run: async (context, options) => {
    const allowed = options.max_campaigns_per_sender;

    const { items: senders } = await readSenders(context, options.max_senders);

    const inStatuses = await readCampaigns(
      context,
      options.statuses,
      options.max_campaigns
    );

    const others = await readOthers(
      context,
      options.statuses,
      new Set(inStatuses.map((campaign) => campaign.ref)),
      options.max_campaigns
    );

    const mapped = await readCampaignMap(
      context,
      [...inStatuses, ...others],
      senders,
      options.max_senders
    );

    const wanted = new Set(inStatuses.map((campaign) => campaign.ref));
    const here = mapped.filter((entry) => wanted.has(entry.campaign.ref));
    const known = new Map(senders.map((sender) => [sender.ref, sender]));
    const risks: CampaignSenderRisk[] = [];

    for (const entry of here) {
      // A campaign whose senders could not be read says nothing about its risk.
      if (entry.selection !== "unknown") {
        const risk = riskOf(
          entry.campaign,
          entry.attached.map((attached) => attached.sender)
        );

        if (risk !== null) {
          risks.push(risk);
        }
      }

      for (const { sender } of entry.attached) {
        known.set(sender.ref, sender);
      }
    }

    const overused = overusedOf(here, known, allowed);

    const bySender = attachmentsBySender(mapped);

    const active = senders.filter((sender) => sender.status === "active");

    const unused = active.filter((sender) => !bySender.has(sender.ref));

    const unusedInStatuses = active
      .filter(
        (sender) =>
          !(bySender.get(sender.ref) ?? []).some(({ entry }) =>
            wanted.has(entry.campaign.ref)
          )
      )
      .map((sender): UnusedSender => ({
        ...loaded(sender),
        campaigns: (bySender.get(sender.ref) ?? []).map(({ entry }) => ({
          campaign: entry.campaign.ref,
          campaignName: entry.campaign.name,
          status: entry.campaign.status,
        })),
      }));

    const pools = poolsOf(here, senders, allowed).toSorted(
      (left, right) => right.perSender - left.perSender
    );

    const answer: SenderLoad = {
      campaigns: risks.toSorted(
        (left, right) => right.issues.length - left.issues.length
      ),
      maxCampaignsPerSender: allowed,
      overused,
      pools,
      totals: {
        activeSenders: active.length,
        campaigns: here.length,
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
