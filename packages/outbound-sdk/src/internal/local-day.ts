import { OutboundError } from "./errors.ts";
import { isNumber, isString } from "./json.ts";

const DAY_MS = 86_400_000;
const SEARCH_RADIUS_MS = 2 * DAY_MS;

/** An IANA timezone name or a fixed offset in whole minutes from UTC. */
export type TimezoneValue = string | number;

/** UTC epoch-millisecond boundaries for a local calendar day: `[start, end)`. */
export interface LocalDayBounds {
  readonly start: number;
  readonly end: number;
}

/** A validated timezone with conversions for local calendar days. */
export interface LocalTimezone {
  readonly value: TimezoneValue;
  /** The local `YYYY-MM-DD` containing the UTC instant in epoch milliseconds. */
  readonly dayAt: (instant: number) => string;
  /** The local hour of day, 0 to 23, of a UTC instant in epoch milliseconds. */
  readonly hourAt: (instant: number) => number;
  /** The UTC start and exclusive end instants for a local `YYYY-MM-DD`. */
  readonly bounds: (day: string) => LocalDayBounds;
}

const invalid = (message: string): OutboundError =>
  new OutboundError("Invalid", `Invalid local day or timezone: ${message}`);

const requireInstant = (instant: number): Date => {
  const date = new Date(instant);

  if (!Number.isFinite(instant) || !Number.isFinite(date.getTime())) {
    throw invalid("expected a valid UTC instant");
  }

  return date;
};

const part = (
  parts: readonly Intl.DateTimeFormatPart[],
  type: "day" | "month" | "year"
): string | undefined => parts.find((each) => each.type === type)?.value;

const dayInZone = (formatter: Intl.DateTimeFormat, instant: number): string => {
  const parts = formatter.formatToParts(requireInstant(instant));
  const year = part(parts, "year");
  const month = part(parts, "month");
  const day = part(parts, "day");

  if (year === undefined || month === undefined || day === undefined) {
    throw invalid("Intl did not return a complete calendar day");
  }

  return `${year.padStart(4, "0")}-${month}-${day}`;
};

const parseDay = (day: string): number => {
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(day) || day.startsWith("0000")) {
    throw invalid("expected a calendar day in YYYY-MM-DD form");
  }

  const instant = Date.parse(`${day}T00:00:00.000Z`);

  if (
    !Number.isFinite(instant) ||
    new Date(instant).toISOString().slice(0, 10) !== day
  ) {
    throw invalid("expected a valid calendar day in YYYY-MM-DD form");
  }

  return instant;
};

const nextDay = (day: string): string => {
  const instant = parseDay(day) + DAY_MS;
  const next = new Date(instant);

  if (!Number.isFinite(next.getTime())) {
    throw invalid("calendar day is outside the supported date range");
  }

  return next.toISOString().slice(0, 10);
};

const firstInstantOnOrAfter = (
  day: string,
  dayAt: (instant: number) => string
): number => {
  const midnight = parseDay(day);
  let low = midnight - SEARCH_RADIUS_MS;
  let high = midnight + SEARCH_RADIUS_MS;

  if (
    !Number.isFinite(new Date(low).getTime()) ||
    !Number.isFinite(new Date(high).getTime()) ||
    dayAt(low) >= day ||
    dayAt(high) < day
  ) {
    throw invalid("calendar day is outside the supported date range");
  }

  while (high - low > 1) {
    const middle = low + Math.floor((high - low) / 2);

    if (dayAt(middle) < day) {
      low = middle;
    } else {
      high = middle;
    }
  }

  return high;
};

/**
 * Validates a timezone with Intl and returns conversions for that zone.
 * Fixed offsets are limited to civil timezone bounds, from UTC-12 through
 * UTC+14. No timezone library or machine-local timezone is used.
 */
export const localTimezone = (value: TimezoneValue): LocalTimezone => {
  if (isNumber(value)) {
    if (!Number.isInteger(value) || value < -720 || value > 840) {
      throw invalid("UTC offsets must be whole minutes from -720 through 840");
    }

    const dayAt = (instant: number): string =>
      new Date(requireInstant(instant).getTime() + value * 60_000)
        .toISOString()
        .slice(0, 10);

    return {
      bounds: (day) => {
        const endDay = nextDay(day);

        return {
          end: firstInstantOnOrAfter(endDay, dayAt),
          start: firstInstantOnOrAfter(day, dayAt),
        };
      },
      dayAt,
      hourAt: (instant) =>
        new Date(
          requireInstant(instant).getTime() + value * 60_000
        ).getUTCHours(),
      value,
    };
  }

  if (!isString(value)) {
    throw invalid("expected an IANA name or integer UTC offset in minutes");
  }

  let formatter: Intl.DateTimeFormat;

  try {
    formatter = new Intl.DateTimeFormat("en-US", {
      calendar: "iso8601",
      day: "2-digit",
      month: "2-digit",
      numberingSystem: "latn",
      timeZone: value,
      year: "numeric",
    });
  } catch {
    throw invalid("unsupported IANA timezone");
  }

  const dayAt = (instant: number): string => dayInZone(formatter, instant);

  const hours = new Intl.DateTimeFormat("en-US", {
    hour: "2-digit",
    hourCycle: "h23",
    numberingSystem: "latn",
    timeZone: value,
  });

  return {
    bounds: (day) => {
      const endDay = nextDay(day);

      return {
        end: firstInstantOnOrAfter(endDay, dayAt),
        start: firstInstantOnOrAfter(day, dayAt),
      };
    },
    dayAt,
    hourAt: (instant) => Number(hours.format(requireInstant(instant))),
    value,
  };
};
