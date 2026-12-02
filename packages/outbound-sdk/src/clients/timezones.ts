import { OutboundError } from "../internal/errors.ts";
import { localTimezone } from "../internal/local-day.ts";
import type { LocalTimezone, TimezoneValue } from "../internal/local-day.ts";

/** Validates per-client zone keys and resolves each value once at creation. */
export const resolveClientTimezones = (
  clients: readonly string[],
  timezones: Readonly<Record<string, TimezoneValue>>
): ReadonlyMap<string, LocalTimezone> => {
  const names = new Set(clients);

  return new Map(
    Object.entries(timezones).map(([client, value]) => {
      if (!names.has(client)) {
        throw new OutboundError(
          "Invalid",
          "Invalid client timezone: key must name a client configured by a rule"
        );
      }

      return [client, localTimezone(value)] as const;
    })
  );
};
