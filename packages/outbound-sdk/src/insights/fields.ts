// Input fields several insights take, written once so each means the same
// thing wherever it appears. The naming rule is in the insights docs, under
// "Names".

import { z } from "zod";

import type { CampaignStatus } from "../internal/entities.ts";
import { localTimezone } from "../internal/local-day.ts";
import { campaignStatusSchema } from "../internal/vocabulary.ts";

const knownZone = (value: string): boolean => {
  try {
    localTimezone(value);

    return true;
  } catch {
    return false;
  }
};

/** `timezone`: the calendar an insight's days follow, over the client's own. */
export const timezoneField = {
  timezone: z
    .union([
      z.string().refine(knownZone, "Not an IANA timezone name"),
      z.number().int().min(-720).max(840),
    ])
    .optional()
    .describe("Timezone for days: IANA name or UTC offset minutes"),
};

/** `from` and `to`: an inclusive range of days, UTC unless a timezone applies, where `null` is no bound. */
export const rangeFields = {
  from: z.iso
    .date()
    .nullable()
    .default(null)
    .describe("First day counted, YYYY-MM-DD. null for the whole history."),
  to: z.iso
    .date()
    .nullable()
    .default(null)
    .describe("Last day counted, YYYY-MM-DD. null for up to today."),
};

/** `statuses`: only campaigns in one of these states are read. */
export const statusesInput = (
  fallback: readonly [CampaignStatus, ...CampaignStatus[]]
) =>
  z
    .array(campaignStatusSchema)
    .min(1)
    .default([...fallback])
    .describe("Only campaigns in these states are read");
