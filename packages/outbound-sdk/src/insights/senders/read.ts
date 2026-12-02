// What the senders insights share: capped listings, campaigns by status, and
// the checks made on one sender's health record.

import type { SenderHealth } from "../../internal/entities-account.ts";
import type {
  Campaign,
  CampaignStatus,
  Sender,
} from "../../internal/entities.ts";
import { OutboundError } from "../../internal/errors.ts";
import type { LocalTimezone } from "../../internal/local-day.ts";
import { readCampaignsIn, readCapped as readUpTo } from "../capped.ts";
import type { Capped } from "../capped.ts";
import type { InsightContext } from "../define.ts";

/** The campaigns in the given statuses, up to `max_campaigns`. */
export const readCampaigns = async (
  context: InsightContext,
  statuses: readonly CampaignStatus[],
  max: number
): Promise<Campaign[]> => {
  const { items } = await readCampaignsIn(context, statuses, max);

  return items;
};

/** The senders attached to one campaign, up to `max`. */
export const readCampaignSenders = async (
  context: InsightContext,
  campaign: Campaign,
  max: number,
  input: string
): Promise<Sender[]> => {
  // One note for every campaign the cap stopped in, not one per campaign.
  const { items } = await readUpTo(
    context,
    (cap) =>
      context.outbound.campaign(campaign.ref).senders.listAll({ max: cap }),
    { input, max, per: "campaigns", what: "senders" }
  );

  return items;
};

/** Every sender of the workspace, up to `max_senders`, and whether more exist. */
export const readSenders = (
  context: InsightContext,
  max: number
): Promise<Capped<Sender>> =>
  readUpTo(context, (cap) => context.outbound.senders.listAll({ max: cap }), {
    input: "max_senders",
    max,
    what: "senders",
  });

/**
 * One sender's health, or `null` when the vendor no longer finds the sender,
 * for example a mailbox deleted mid-run. That sender is left out with a note
 * naming it, and the answer is marked incomplete. Any other error throws.
 */
export const readHealth = async (
  context: InsightContext,
  sender: Sender
): Promise<SenderHealth | null> => {
  try {
    return context.one(await context.outbound.sender(sender.ref).health());
  } catch (error) {
    if (!OutboundError.is(error) || error.code !== "NotFound") {
      throw error;
    }

    context.partial(
      `Left out ${sender.address ?? sender.ref}: the vendor no longer finds this sender.`
    );

    return null;
  }
};

/**
 * Every sender's health from `senderHealth`, a page at a time, matched to
 * the senders read. A sender the listing did not return is left out, with
 * one note counting them, and the answer is marked incomplete.
 */
export const readHealthInPages = async (
  context: InsightContext,
  senders: readonly Sender[],
  max: number
): Promise<
  { readonly health: SenderHealth | null; readonly sender: Sender }[]
> => {
  const { items } = await readUpTo(
    context,
    (cap) => context.outbound.senderHealth.listAll({ max: cap }),
    { input: "max_senders", max, what: "senders' health" }
  );

  const byRef = new Map(items.map((health) => [health.senderRef, health]));
  const missing = senders.filter((sender) => !byRef.has(sender.ref)).length;

  if (missing > 0) {
    context.partial(
      `Left out ${missing} of ${senders.length} senders: the vendor returned no health for them.`
    );
  }

  return senders.map((sender) => ({
    health: byRef.get(sender.ref) ?? null,
    sender,
  }));
};

/** The part after the `@`, lowercased. `null` for a LinkedIn seat. */
export const domainOf = (address: string | null): string | null => {
  const domain = address?.split("@")[1]?.trim().toLowerCase() ?? "";

  return domain === "" ? null : domain;
};

export const DNS_RECORDS = ["spf", "dkim", "dmarc", "mx"] as const;

export type DnsRecord = (typeof DNS_RECORDS)[number];

/** The DNS records the vendor reports as missing or invalid. */
export const failingDns = (health: SenderHealth): DnsRecord[] =>
  DNS_RECORDS.filter((record) => health.dns[record] === false);

/** The DNS records the vendor says nothing about. */
export const unknownDns = (health: SenderHealth): DnsRecord[] =>
  DNS_RECORDS.filter((record) => health.dns[record] === null);

export interface WarmupSpam {
  /** Warmup emails counted: those sent, or inbox plus spam when sent is not reported. */
  readonly sent: number;
  readonly spam: number;
}

/** Warmup emails that landed in spam and the number they are counted against, or `null` when either is unknown. */
export const warmupSpam = (health: SenderHealth): WarmupSpam | null => {
  const { warmup } = health;

  if (warmup === null || warmup.spam === null) {
    return null;
  }

  const sent =
    warmup.sent ?? (warmup.inbox === null ? null : warmup.inbox + warmup.spam);

  return sent === null ? null : { sent, spam: warmup.spam };
};

/** Today in `zone` or UTC, plus or minus whole days, as `YYYY-MM-DD`. */
export const dayFrom = (
  now: number,
  offsetDays: number,
  zone: LocalTimezone | null = null
): string => {
  const today =
    zone === null ? now : Date.parse(`${zone.dayAt(now)}T00:00:00.000Z`);

  return new Date(today + offsetDays * 86_400_000).toISOString().slice(0, 10);
};

/** A count for every key, in the keys' alphabetical order. */
export const countEach = <Key extends string>(
  keys: readonly Key[],
  count: (key: Key) => number
): Readonly<Record<Key, number>> =>
  // SAFETY: the entries cover every key of the record.
  Object.fromEntries(keys.toSorted().map((key) => [key, count(key)])) as Record<
    Key,
    number
  >;
