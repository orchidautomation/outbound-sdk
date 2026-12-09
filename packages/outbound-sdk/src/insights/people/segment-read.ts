// The replies segment_signals reads: they say which leads only ever got an
// automatic reply, and which person left the company.

import type { Reply } from "../../internal/entities.ts";
import type { InsightContext } from "../define.ts";
import { readCappedFlag } from "./read.ts";

/** The campaign's replies, up to `max_replies`, or `null` when the tool cannot list a campaign's replies. */
export const readReplies = async (
  context: InsightContext,
  values: { readonly campaign: string; readonly max_replies: number }
): Promise<Reply[] | null> => {
  const { outbound } = context;

  if (
    outbound.capabilities["replies.list"] === false ||
    outbound.capabilities["replies.byCampaign"] === false
  ) {
    context.note(
      "This tool cannot list a campaign's replies, so a lead whose only replies were automatic counts as replied when the vendor says so, and left-company outcomes are unknown."
    );

    return null;
  }

  const read = await readCappedFlag(
    context,
    (cap) => outbound.campaign(values.campaign).replies.listAll({ max: cap }),
    values.max_replies,
    "replies of a campaign",
    "max_replies"
  );

  return read.items;
};
