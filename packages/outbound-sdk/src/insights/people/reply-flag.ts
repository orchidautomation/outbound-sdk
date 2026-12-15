// Where a lead's own `replied` flag and the reply messages of its thread
// disagree. The flag is the vendor's counter on the lead; the thread is what
// the tool's email list holds, which on Instantly is not every email a
// campaign sent and leaves out a reply whose lead was deleted. Neither is
// wrong, so the answer keeps its values and says where they differ.

import type { Lead, Message } from "../../internal/entities.ts";
import { plural } from "../../internal/numbers.ts";

export type ReplyFlagGap = "flagWithoutMessage" | "messageWithoutFlag";

/** Records read, by how their flag and thread compare. */
export interface ReplyFlagGaps {
  flagWithoutMessage: number;
  messageWithoutFlag: number;
}

export const noGaps = (): ReplyFlagGaps => ({
  flagWithoutMessage: 0,
  messageWithoutFlag: 0,
});

/**
 * `flagWithoutMessage`: the lead says it replied and the thread holds no
 * received message. `messageWithoutFlag`: the lead says it did not and the
 * thread holds a received message that is not automatic. A flag the vendor
 * does not give (`null`) disagrees with nothing.
 */
export const replyFlagGap = (
  lead: Lead,
  messages: readonly Message[]
): ReplyFlagGap | null => {
  const received = messages.filter((message) => message.direction === "in");

  if (lead.replied === true && received.length === 0) {
    return "flagWithoutMessage";
  }

  return lead.replied === false &&
    received.some((message) => message.isAuto !== true)
    ? "messageWithoutFlag"
    : null;
};

/** The notes for the records read: one sentence per kind of gap, none when there is none. */
export const replyFlagNotes = (gaps: ReplyFlagGaps): string[] => [
  ...(gaps.flagWithoutMessage === 0
    ? []
    : [
        `${plural(gaps.flagWithoutMessage, "campaign record")} ha${gaps.flagWithoutMessage === 1 ? "s" : "ve"} replied: true on the lead but no reply message in the thread. replied is the vendor's own flag, not counted from reply messages, and the tool's thread can hold fewer messages than it sent or received; replied here follows the flag.`,
      ]),
  ...(gaps.messageWithoutFlag === 0
    ? []
    : [
        `${plural(gaps.messageWithoutFlag, "campaign record")} ha${gaps.messageWithoutFlag === 1 ? "s" : "ve"} a reply message in the thread but replied: false on the lead; replied here follows the thread.`,
      ]),
];
