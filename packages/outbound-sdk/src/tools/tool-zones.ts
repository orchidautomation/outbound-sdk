// The calendar a built-in tool's days follow, as an insight's do (OUT-267):
// the `timezone` input, else the zone of the client whose campaign is read,
// else UTC. The tool reports what the shared rule says, as notes, an
// incomplete flag and its evidence.

import type { Campaign } from "../internal/entities.ts";
import type { OutboundApi, WithMeta } from "../internal/outbound/api.ts";
import { dayZones } from "../internal/zone.ts";
import type { DayZones } from "../internal/zone.ts";

export interface ToolZones extends Pick<DayZones, "vendorDays" | "zone"> {
  /** What the zone rule said, in the order it said it. */
  readonly notes: () => readonly string[];
  /** `false` once the rule found part of the answer may still change. */
  readonly complete: () => boolean;
  /** `true` once the rule found the counts are not local-day numbers. */
  readonly derived: () => boolean;
  /** The vendor requests reading the campaign cost. */
  readonly requests: () => number;
}

/**
 * `read` gets the campaign the call is about; it is called only when the
 * client's own zone is looked up, never when `input.timezone` is given.
 */
export const toolZones = (
  outbound: OutboundApi,
  input: { readonly campaign: string; readonly timezone?: unknown },
  now: number,
  read: () => Promise<WithMeta<Campaign>>
): ToolZones => {
  const notes: string[] = [];
  let complete = true;
  let derived = false;
  let requests = 0;

  const { vendorDays, zone } = dayZones({
    campaign: async () => {
      const record = await read();
      requests += record.meta.requests;

      return record;
    },
    derived: () => {
      derived = true;
    },
    now,
    note: (text) => notes.push(text),
    partial: (reason) => {
      complete = false;
      notes.push(reason);
    },
    input,
    reading: outbound,
    root: outbound,
    scope: null,
  });

  return {
    complete: () => complete,
    derived: () => derived,
    notes: () => notes,
    requests: () => requests,
    vendorDays,
    zone,
  };
};
