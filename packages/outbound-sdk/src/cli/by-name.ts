// The CLI's options that take a campaign or list by name as well as by ref
// or id, and `campaigns --search`.

import { foldCampaignName } from "../internal/campaign-name.ts";
import type { Campaign, CampaignStatus } from "../internal/entities.ts";
import type { OutboundApi } from "../internal/outbound/api.ts";
import { plural } from "../internal/plural.ts";
import { resolveCampaign, resolveList } from "../tools/by-name.ts";
import { Answer, coverageOf } from "./envelope.ts";
import type { Printed } from "./envelope.ts";

/**
 * The names a command matched only in part. Each is told to the person on
 * stderr as it happens, and kept to go in the answer's `meta.notes`, so the
 * answer says which campaign its numbers are for.
 */
export interface NameMatches {
  readonly notes: string[];
  readonly onPartial: (line: string) => void;
}

export const nameMatches = (note: (text: string) => void): NameMatches => {
  const notes: string[] = [];

  return {
    notes,
    onPartial: (line) => {
      notes.push(line);
      note(line);
    },
  };
};

/** The answer with the partial matches in its notes. */
export const withMatches = (
  printed: Printed,
  matches: NameMatches
): Printed => {
  if (matches.notes.length === 0) {
    return printed;
  }

  const { complete, notes } = coverageOf(printed);

  return printed instanceof Answer
    ? new Answer(
        printed.value,
        { complete, notes: [...matches.notes, ...notes] },
        printed.list,
        printed.walked,
        printed.text
      )
    : new Answer(printed, { complete, notes: [...matches.notes, ...notes] });
};

/** `--campaign` as the ref or id to read by, or `undefined` when not given. */
export const campaignOption = (
  outbound: OutboundApi,
  value: string | undefined,
  matches: NameMatches
): Promise<string | undefined> =>
  value === undefined
    ? Promise.resolve(undefined)
    : resolveCampaign(outbound, value, undefined, matches.onPartial);

/** `--list` as the ref or id to read by, or `undefined` when not given. */
export const listOption = (
  outbound: OutboundApi,
  value: string | undefined,
  matches: NameMatches
): Promise<string | undefined> =>
  value === undefined
    ? Promise.resolve(undefined)
    : resolveList(outbound, value, matches.onPartial);

/**
 * When `leads --campaign` or `--list` found no lead, reads the campaign or
 * list itself, so one that does not exist fails with `NotFound` as
 * `outbound campaign <id>` does, instead of printing an empty list. It costs
 * a request only when the list came back empty.
 */
export const confirmScope = async (
  outbound: OutboundApi,
  scope: {
    readonly campaignId?: string | undefined;
    readonly listId?: string | undefined;
  },
  found: number
): Promise<void> => {
  if (found > 0) {
    return;
  }

  if (scope.campaignId !== undefined) {
    await outbound.campaign(scope.campaignId).get();
  }

  if (scope.listId !== undefined && outbound.capabilities["lists.get"]) {
    await outbound.list(scope.listId).get();
  }
};

export interface CampaignSearch {
  readonly search: string;
  readonly status: CampaignStatus | undefined;
  readonly max: number;
  /** Writes a line for the person to stderr. */
  readonly note: (text: string) => void;
}

export interface CampaignSearchResult {
  readonly campaigns: Campaign[];
  readonly matched: number;
  readonly note: string | undefined;
}

/**
 * The campaigns whose name contains `search`, ignoring case. No vendor
 * searches campaigns by name, so every campaign is read and matched here.
 */
export const searchCampaigns = async (
  outbound: OutboundApi,
  { max, note, search, status }: CampaignSearch
): Promise<CampaignSearchResult> => {
  const wanted = foldCampaignName(search.trim());
  const all = await outbound.campaigns.listAll({ status }).toArray();

  const matches = all.filter((campaign) =>
    foldCampaignName(campaign.name).includes(wanted)
  );

  const partialNote =
    matches.length > max
      ? `Stopped at ${plural(max, "campaign")} of ${matches.length} that match. Pass --limit to read more.`
      : undefined;

  if (partialNote !== undefined) {
    note(partialNote);
  }

  return {
    campaigns: matches.slice(0, max),
    matched: matches.length,
    note: partialNote,
  };
};
