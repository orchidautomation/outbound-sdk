// Which calendar an insight's days follow: a zone the caller gave, else the
// zone the clients plugin has for the client whose campaigns are read, else
// UTC. Event times are re-bucketed with it. A vendor's daily counts are
// already cut at the vendor's midnight, so `vendorDays` says so.

import type { TimeRange } from "../internal/adapter.ts";
import type { Campaign } from "../internal/entities.ts";
import { localTimezone } from "../internal/local-day.ts";
import type { LocalTimezone, TimezoneValue } from "../internal/local-day.ts";
import type { OutboundApi } from "../internal/outbound/api.ts";
import type { CampaignScope } from "../internal/scope/rule.ts";

/** What the clients plugin adds that a zone is found with. */
interface Clients {
  readonly names: () => string[];
  readonly timezoneOf: (client: string) => TimezoneValue | undefined;
}

/** A campaign the run read. The clients plugin tags it with `client`. */
type Read = Pick<Campaign, "ref">;

/** The days a run asked a vendor to count, as its input writes them. */
export interface VendorRange {
  readonly from?: string | null | undefined;
  readonly to?: string | null | undefined;
  /** `true` when the vendor counts day by day, whatever the bounds. */
  readonly byDay?: boolean | undefined;
}

export interface DayZones {
  /**
   * The zone the run's days follow, or `null` for UTC: the `timezone` input,
   * else the one zone of the client whose campaigns the run reads, found from
   * its `campaign` input or its campaign scope.
   */
  readonly zone: () => Promise<LocalTimezone | null>;
  /** The zone for one campaign record: the `timezone` input, else its client's. */
  readonly zoneFor: (campaign: Pick<Campaign, "ref">) => LocalTimezone | null;
  /**
   * Says that counts for these days are vendor days, not local days, when the
   * run follows a zone. Does nothing on UTC, or for a range with no bound
   * that is not counted by day.
   */
  readonly vendorDays: (range: VendorRange) => Promise<void>;
}

export interface ZoneRun {
  /** The instance the clients plugin is on. */
  readonly root: OutboundApi;
  /** What the run reads through: under a campaign scope, only its campaigns. */
  readonly reading: OutboundApi;
  readonly scope: CampaignScope | null;
  /** The run's parsed input, with a campaign name already resolved. */
  readonly input: unknown;
  readonly now: number;
  /** Reads the campaign the input names, counting the read. */
  readonly campaign: (id: string) => Promise<Campaign>;
  readonly note: (text: string) => void;
  readonly partial: (reason: string) => void;
  /** Marks the answer as derived. */
  readonly derived: () => void;
}

const clientsOf = (outbound: OutboundApi): Clients | null => {
  // SAFETY: only the clients plugin adds `clients`, and an instance without it has none.
  const { clients } = outbound as OutboundApi & { readonly clients?: Clients };

  return clients?.names().some((name) => clients.timezoneOf(name) !== undefined)
    ? clients
    : null;
};

const clientZone = (clients: Clients, record: Read): TimezoneValue | null => {
  // SAFETY: the clients plugin tags every record it reads with `client`.
  const { client } = record as Read & { readonly client?: string };

  return client === undefined ? null : (clients.timezoneOf(client) ?? null);
};

const offsetWords = (minutes: number): string => {
  const size = Math.abs(minutes);
  const hours = String(Math.floor(size / 60)).padStart(2, "0");
  const rest = String(size % 60).padStart(2, "0");

  return `UTC${minutes < 0 ? "-" : "+"}${hours}:${rest}`;
};

/** `America/New_York`, or `UTC-05:00` for a fixed offset. */
export const zoneWords = (zone: LocalTimezone): string => {
  const { value } = zone;

  return Number.isInteger(value) ? offsetWords(Number(value)) : String(value);
};

export const dayZones = (run: ZoneRun): DayZones => {
  // SAFETY: an insight that takes these fields declares them in its schema, which parsed them.
  const { campaign, timezone } = (run.input ?? {}) as {
    readonly campaign?: string | null;
    readonly timezone?: TimezoneValue;
  };

  const given = timezone === undefined ? null : localTimezone(timezone);
  const clients = clientsOf(run.root);

  const recordsRead = async (): Promise<readonly Read[]> => {
    if (campaign !== undefined && campaign !== null) {
      return [await run.campaign(campaign)];
    }

    return run.scope === null
      ? []
      : await run.reading.campaigns.listAll().toArray();
  };

  const find = async (): Promise<LocalTimezone | null> => {
    if (given !== null || clients === null) {
      return given;
    }

    const records = await recordsRead();

    const values = [
      ...new Set(records.map((record) => clientZone(clients, record))),
    ];

    const [only] = values;

    if (values.length > 1) {
      run.note(
        "The campaigns read belong to clients with different timezones, or some with none, so days are UTC days. Pass timezone to choose one."
      );

      return null;
    }

    return only === undefined || only === null ? null : localTimezone(only);
  };

  let found: Promise<LocalTimezone | null> | undefined;

  const zone = (): Promise<LocalTimezone | null> => {
    found ??= find();

    return found;
  };

  return {
    vendorDays: async ({ byDay, from, to }) => {
      if (byDay !== true && (from ?? null) === null && (to ?? null) === null) {
        return;
      }

      const local = await zone();

      if (local === null) {
        return;
      }

      run.derived();
      run.note(
        `Daily vendor counts are cut at the vendor's own midnight and cannot be re-cut for ${zoneWords(local)}. Dates are read on that calendar, but these are not local-day numbers.`
      );

      const utcToday = new Date(run.now).toISOString().slice(0, 10);

      const last = to ?? null;

      if (last !== null && last >= utcToday && last < local.dayAt(run.now)) {
        run.partial(
          `${last} has ended in ${zoneWords(local)} but not in UTC, so the vendor's count for it may still grow.`
        );
      }
    },
    zone,
    zoneFor: (record) => {
      if (given !== null || clients === null) {
        return given;
      }

      const value = clientZone(clients, record);

      return value === null ? null : localTimezone(value);
    },
  };
};

/** The instants `from` and `to` cover: local days in `zone`, UTC days without one. */
export const dayInstants = (
  from: string | null | undefined,
  to: string | null | undefined,
  zone: LocalTimezone | null
): TimeRange => {
  const start = (day: string): string =>
    zone === null
      ? `${day}T00:00:00.000Z`
      : new Date(zone.bounds(day).start).toISOString();

  const end = (day: string): string =>
    zone === null
      ? `${day}T23:59:59.999Z`
      : new Date(zone.bounds(day).end - 1).toISOString();

  return {
    since: from === null || from === undefined ? undefined : start(from),
    until: to === null || to === undefined ? undefined : end(to),
  };
};
