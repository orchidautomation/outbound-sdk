// Capped reads every insight shares: a listing read up to a cap the caller
// set, whose note names the input that raises it, and the campaigns in some
// states up to one cap across all of them.

import type { Campaign, CampaignStatus } from "../internal/entities.ts";
import type { ListAll, PageResult } from "../internal/outbound/api.ts";
import type { InsightContext } from "./define.ts";
import { isCapStop } from "./run-cap.ts";
import { capNote, wasCutShort } from "./tracked-reads.ts";
import type { Cap } from "./tracked-reads.ts";

export interface Capped<Item> {
  readonly items: Item[];
  /** `true` when the cap stopped the read with more records left. */
  readonly capped: boolean;
}

/**
 * Reads up to `room` records, which is the cap unless less is left under it,
 * and says so in a note naming the cap's input when more exist.
 */
export const readCapped = async <Item>(
  context: InsightContext,
  open: (max: number) => ListAll<Item>,
  cap: Cap,
  room = cap.max
): Promise<Capped<Item>> => {
  if (room >= 1) {
    const walk = open(room);
    const items = await context.all(walk, cap);

    return { capped: walk.truncated || wasCutShort(items), items };
  }

  // No room left: `max` must be at least 1, so read one record to learn
  // whether any were left out, and keep none. With two or more left, `all`
  // already notes the cap.
  const probe = open(1);
  const left = await context.all(probe, cap);

  if (left.length > 0 && !probe.truncated) {
    context.partial(capNote(cap));
  }

  return { capped: left.length > 0, items: [] };
};

/** How many campaigns an insight read, and whether its cap left some unread. */
export interface CampaignsRead {
  /** Campaigns read, in the states asked for. */
  readonly campaignsRead: number;
  /** `true` when `max_campaigns` stopped the read with more campaigns left. */
  readonly moreCampaignsExist: boolean;
}

export const campaignsReadOf = (read: Capped<Campaign>): CampaignsRead => ({
  campaignsRead: read.items.length,
  moreCampaignsExist: read.capped,
});

/** The page, or `null` when a request cap stopped it. */
const settledPage = async <Item>(
  read: Promise<PageResult<Item>>
): Promise<PageResult<Item> | null> => {
  try {
    return await read;
  } catch (error) {
    if (isCapStop(error)) {
      return null;
    }

    throw error;
  }
};

/** `active`, `active or paused`, `active, paused or completed`. */
export const either = (words: readonly string[]): string =>
  words.length < 2
    ? words.join("")
    : `${words.slice(0, -1).join(", ")} or ${words.at(-1)}`;

/**
 * The campaigns in other states, counted for a note: `the first 8 campaigns:
 * 3 completed, 5 paused`. `undefined` when there are none.
 */
const othersCounted = (
  others: readonly Campaign[],
  more: boolean
): string | undefined => {
  if (others.length === 0) {
    return undefined;
  }

  const counts = new Map<string, number>();

  for (const campaign of others) {
    counts.set(campaign.status, (counts.get(campaign.status) ?? 0) + 1);
  }

  const byStatus = [...counts]
    .toSorted(([a], [b]) => a.localeCompare(b))
    .map(([status, count]) => `${count} ${status}`)
    .join(", ");

  return `${more ? "the first " : ""}${others.length} campaign${others.length === 1 ? "" : "s"}: ${byStatus}`;
};

/**
 * When no campaign is in the states asked for but the workspace has others,
 * the answer covers nothing, so it is marked incomplete with a note counting
 * them, instead of reading as a clean run with nothing found.
 */
const noneMatched = (
  context: InsightContext,
  wanted: readonly CampaignStatus[],
  others: readonly Campaign[],
  more: boolean
): string | null => {
  const counted = othersCounted(others, more);

  if (counted === undefined) {
    return null;
  }

  const reason = `No campaign is ${either(wanted)}, so nothing was checked (${counted}). Pass statuses to check the others.`;
  context.partial(reason);

  return reason;
};

/** A tool of a combined instance none of whose campaigns was read, because none is in the states asked for. */
export interface SkippedTool {
  /** The tool's `provider:workspaceId`. */
  readonly tool: string;
  readonly provider: string;
  readonly workspaceId: string;
  /** Why none of its campaigns was read. */
  readonly reason: string;
}

/** The campaigns read, and the tools of a combined instance left out because none of theirs is in the states asked for. */
export interface CampaignsListed extends Capped<Campaign> {
  readonly skipped: readonly SkippedTool[];
  /**
   * Why nothing was checked when no campaign is in the states asked for but
   * other campaigns exist, or could not be counted; `null` otherwise. The
   * answer is then incomplete, so a total over the campaigns is unknown.
   */
  readonly noneInStatuses: string | null;
}

/**
 * Campaigns in the states asked for, and every campaign when the read had
 * to list them all to filter by state.
 */
interface CampaignsIn extends Capped<Campaign> {
  readonly every?: readonly Campaign[];
  readonly skipped?: readonly SkippedTool[];
}

/**
 * When the read found no campaign in the states asked for and nothing was
 * left unread, counts the others: from the campaigns already listed when
 * there are any, otherwise from one page of the listing.
 */
const countOthers = async (
  context: InsightContext,
  wanted: readonly CampaignStatus[],
  every: readonly Campaign[] | undefined
): Promise<string | null> => {
  if (every !== undefined) {
    return noneMatched(context, wanted, every, false);
  }

  const page = await settledPage(context.outbound.campaigns.list());

  if (page === null) {
    const reason = `No campaign is ${either(wanted)}, so nothing was checked; a request cap stopped the count of the others.`;
    context.partial(reason);

    return reason;
  }

  return noneMatched(
    context,
    wanted,
    context.page(page),
    page.cursor !== undefined
  );
};

/**
 * The note for one tool of a combined instance that has no campaign in the
 * states asked for while another tool has some: the answer stands for the
 * tools that have them, so the run stays complete, but it must not read as
 * if that tool had nothing at all.
 */
const toolNoneMatched = async (
  context: InsightContext,
  label: string,
  wanted: readonly CampaignStatus[],
  every: readonly Campaign[] | undefined
): Promise<string> => {
  const none = `${label} has no campaign ${either(wanted)}, so it was not checked`;
  let counted: string | undefined;

  if (every === undefined) {
    const page = await settledPage(context.outbound.campaigns.list());

    if (page === null) {
      return `${none}; a request cap stopped the count of its others.`;
    }

    counted = othersCounted(context.page(page), page.cursor !== undefined);
  } else {
    counted = othersCounted(every, false);
  }

  return counted === undefined
    ? `${none}: it has no campaigns.`
    : `${none} (${counted}). Pass statuses to check them.`;
};

/**
 * How `max` is shared among tools that have `counts` campaigns each: the
 * tools with fewer than an even share keep all theirs, and the rest split
 * what they leave evenly.
 */
const fairShares = (counts: readonly number[], max: number): number[] => {
  const shares = counts.map(() => 0);
  let left = max;

  const order = counts
    .map((_, index) => index)
    .toSorted((a, b) => (counts[a] ?? 0) - (counts[b] ?? 0));

  for (const [at, index] of order.entries()) {
    const share = Math.min(
      counts[index] ?? 0,
      Math.floor(left / (order.length - at))
    );

    shares[index] = share;
    left -= share;
  }

  return shares;
};

/**
 * The campaigns in the given states of one tool, up to `cap.max`. Asks the
 * vendor per state when it can filter, and filters after reading when it
 * cannot, so there the cap counts every campaign read. A state read after
 * the cap is reached still asks for its first page, so campaigns left out
 * are reported instead of silently dropped.
 */
const readOne = async (
  context: InsightContext,
  wanted: readonly CampaignStatus[],
  cap: Cap
): Promise<CampaignsIn> => {
  const { campaigns } = context.outbound;

  if (context.outbound.capabilities["campaigns.status"] === false) {
    const every = await readCapped(
      context,
      (room) => campaigns.listAll({ max: room }),
      cap
    );

    const items = every.items.filter((campaign) =>
      wanted.includes(campaign.status)
    );

    return { capped: every.capped, every: every.items, items };
  }

  const found: Campaign[] = [];
  let capped = false;

  for (const status of wanted) {
    // oxlint-disable-next-line no-await-in-loop -- each status reads only the room the earlier ones left under the cap.
    const listed = await readCapped(
      context,
      (room) => campaigns.listAll({ max: room, status }),
      cap,
      cap.max - found.length
    );

    found.push(...listed.items);
    capped ||= listed.capped;
  }

  return { capped, items: found };
};

/**
 * On a combined instance, each tool is read on its own, up to `cap.max`,
 * and the cap is then shared among them, so a tool with many campaigns
 * cannot take every place before another tool is read.
 */
const readShared = async (
  context: InsightContext,
  wanted: readonly CampaignStatus[],
  cap: Cap,
  quiet: boolean
): Promise<CampaignsIn> => {
  const { outbound } = context;
  const tools = await context.all(outbound.workspaces.listAll());

  const read = await Promise.all(
    tools.map(async (tool) => {
      const label = `${tool.provider}:${tool.workspaceId}`;

      return {
        label,
        provider: tool.provider,
        workspaceId: tool.workspaceId,
        read: await readOne(
          { ...context, outbound: outbound.workspace(label) },
          wanted,
          cap
        ),
      };
    })
  );

  if (!quiet && read.some((each) => each.read.items.length > 0)) {
    const notes = await Promise.all(
      read
        .filter((each) => each.read.items.length === 0 && !each.read.capped)
        .map(
          async (each) =>
            await toolNoneMatched(
              { ...context, outbound: outbound.workspace(each.label) },
              each.label,
              wanted,
              each.read.every
            )
        )
    );

    for (const note of notes) {
      context.note(note);
    }
  }

  const shares = fairShares(
    read.map((each) => each.read.items.length),
    cap.max
  );

  const items = read.flatMap((each, index) =>
    each.read.items.slice(0, shares[index])
  );

  const dropped = read.some(
    (each, index) => each.read.items.length > (shares[index] ?? 0)
  );

  if (dropped) {
    context.partial(capNote(cap));
    context.note(
      `${cap.input ?? "The cap"} is shared among the tools: ${read.map((each, index) => `${each.label} ${shares[index] ?? 0}`).join(", ")}.`
    );
  }

  const skipped = read.flatMap((each) =>
    each.read.items.length === 0 && !each.read.capped
      ? [
          {
            provider: each.provider,
            reason: `It has no campaign ${either(wanted)}.`,
            tool: each.label,
            workspaceId: each.workspaceId,
          },
        ]
      : []
  );

  return {
    capped: dropped || read.some((each) => each.read.capped),
    items,
    skipped,
  };
};

/**
 * The campaigns in the given states, up to `max` in all. On a combined
 * instance `max` is shared among its tools, so each gets its share. A
 * `quiet` read is a second read beside one that already did the checks: it
 * says nothing when no campaign is in those states and does not count them
 * as the campaigns the run found.
 */
export const readCampaignsIn = async (
  context: InsightContext,
  statuses: readonly CampaignStatus[],
  max: number,
  input = "max_campaigns",
  quiet = false
): Promise<CampaignsListed> => {
  const wanted = [...new Set(statuses)];
  const cap: Cap = { input, max, what: "campaigns" };

  const read =
    context.outbound.provider === "combined"
      ? await readShared(context, wanted, cap, quiet)
      : await readOne(context, wanted, cap);

  if (!quiet) {
    context.campaignsFound(read.items.length);
  }

  const noneInStatuses =
    !quiet && read.items.length === 0 && !read.capped
      ? await countOthers(context, wanted, read.every)
      : null;

  return {
    capped: read.capped,
    items: read.items,
    noneInStatuses,
    skipped: read.skipped ?? [],
  };
};
