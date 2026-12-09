// variant_test's sender check, reading: a capped sample of the campaign's sent
// messages, each reduced to the step, variant, sender and domain it names.

import type { Capabilities } from "../../internal/capabilities.ts";
import type { Message } from "../../internal/entities.ts";
import type { FieldCoverage } from "../../internal/fields.ts";
import { parseRef } from "../../internal/ref.ts";
import { dayInstants } from "../../internal/zone.ts";
import { readCapped } from "../capped.ts";
import type { InsightContext } from "../define.ts";
import { domainOf } from "../senders/read.ts";
import type { Cap } from "../tracked-reads.ts";

/** One sampled send that names where it went out and which variant it was. */
export interface Send {
  readonly step: number;
  readonly variant: string;
  readonly sender: string;
  /** `null` when the sender's ref is not an address. */
  readonly domain: string | null;
}

export interface SentSample {
  readonly sends: readonly Send[];
  /** Messages read, of any direction. */
  readonly messagesRead: number;
  readonly sendsMatched: number;
  /** `false` when the cap stopped the read with more messages left. */
  readonly complete: boolean;
  readonly oldestSentAt: string | null;
}

export interface SenderSample {
  readonly messagesRead: number;
  readonly sendsMatched: number;
  readonly oldestSentAt: string | null;
  /** `false` when `max_messages` cut the read short. */
  readonly complete: boolean;
}

export const sampleOf = (sample: SentSample): SenderSample => ({
  complete: sample.complete,
  messagesRead: sample.messagesRead,
  oldestSentAt: sample.oldestSentAt,
  sendsMatched: sample.sendsMatched,
});

/**
 * Why a tool's messages cannot say which sender sent which variant, or `null`
 * when they can: it cannot list messages, or does not fill a message's
 * sender, step or variant.
 */
export const whyNoSenders = (
  capabilities: Capabilities,
  fields: FieldCoverage
): string | null => {
  if (capabilities["messages.list"] !== true) {
    return "This tool cannot list messages, so which sender sent each variant is unknown.";
  }

  const lacking = ["senderRef", "stepIndex", "variantKey"].filter(
    (field) => fields.message[field] === false
  );

  return lacking.length === 0
    ? null
    : `This tool's messages do not name their ${lacking.join(", ")}, so which sender sent each variant is unknown.`;
};

/** Why no sender mix will be read, or `null` when it can be. */
export const whyNotRead = (
  context: InsightContext,
  max: number
): string | null =>
  max === 0
    ? "The sender mix was not checked: max_messages is 0."
    : whyNoSenders(context.outbound.capabilities, context.outbound.fields);

const sendOf = (message: Message): Send | null => {
  if (
    message.direction !== "out" ||
    message.stepIndex === null ||
    message.variantKey === null ||
    message.senderRef === null
  ) {
    return null;
  }

  const address = parseRef(message.senderRef)?.sourceId ?? message.senderRef;

  return {
    domain: address.includes("@") ? domainOf(address) : null,
    sender: message.senderRef,
    step: message.stepIndex,
    variant: message.variantKey,
  };
};

/** Reads up to `max` of the campaign's messages and keeps the sends in the range. */
export const readSentSample = async (
  context: InsightContext,
  campaign: string,
  days: { readonly from: string | null; readonly to: string | null },
  max: number
): Promise<SentSample> => {
  const { outbound } = context;

  const { since, until } = dayInstants(
    days.from,
    days.to,
    await context.zone()
  );

  // A vendor that cannot filter by date is read from the newest back and filtered here.
  const filters =
    outbound.capabilities["messages.since"] === false ? {} : { since, until };

  const cap: Cap = { input: "max_messages", max, what: "messages" };

  const { capped, items } = await readCapped(
    context,
    (room) =>
      outbound.campaign(campaign).messages.listAll({ ...filters, max: room }),
    cap
  );

  if (
    outbound.capabilities["messages.since"] === false &&
    (since !== undefined || until !== undefined)
  ) {
    context.note(
      "This tool cannot filter messages by date, so the cap applies to all messages and ones outside the range were dropped after reading."
    );
  }

  const inRange = items.filter(
    (message) =>
      message.sentAt === null ||
      ((since === undefined || message.sentAt >= since) &&
        (until === undefined || message.sentAt <= until))
  );

  const sends = inRange.flatMap((message) => sendOf(message) ?? []);

  const [oldest] = inRange
    .map((message) => message.sentAt)
    .filter((at): at is string => at !== null)
    .toSorted();

  return {
    complete: !capped,
    messagesRead: items.length,
    oldestSentAt: oldest ?? null,
    sends,
    sendsMatched: sends.length,
  };
};
