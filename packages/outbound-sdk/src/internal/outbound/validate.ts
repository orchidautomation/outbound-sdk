// Input checks. A wrong call throws `Invalid` before any plugin or request.

import type { TimeRange } from "../adapter.ts";
import { OutboundError } from "../errors.ts";

const DATE = /^\d{4}-\d{2}-\d{2}$/u;

const isCalendarDay = (value: string): boolean =>
  DATE.test(value) &&
  Number.isFinite(Date.parse(`${value}T00:00:00.000Z`)) &&
  new Date(`${value}T00:00:00.000Z`).toISOString().slice(0, 10) === value;

const invalid = (message: string): OutboundError =>
  new OutboundError("Invalid", message);

const DAY_MS = 86_400_000;

/**
 * An inclusive ISO 8601 UTC timestamp, or `undefined`. A date-only `until`
 * is the last millisecond of that UTC day, so the whole day is included.
 */
const normalizeInstant = (
  value: string | undefined,
  name: "since" | "until"
): string | undefined => {
  if (value === undefined) {
    return undefined;
  }

  const parsed = Date.parse(value);
  const day = DATE.test(value);

  const calendar = /^(?<day>\d{4}-\d{2}-\d{2})(?:$|[T ])/u.exec(value)?.groups
    ?.day;

  if (
    (day && !isCalendarDay(value)) ||
    (calendar !== undefined && !isCalendarDay(calendar))
  ) {
    throw invalid(`${name} must be a real ISO 8601 date, got "${value}"`);
  }

  const time = name === "until" && day ? parsed + DAY_MS - 1 : parsed;

  if (Number.isNaN(time)) {
    throw invalid(
      `${name} must be an ISO 8601 date or timestamp, got "${value}"`
    );
  }

  return new Date(time).toISOString();
};

export const normalizeRange = (range: TimeRange): TimeRange => {
  const since = normalizeInstant(range.since, "since");
  const until = normalizeInstant(range.until, "until");

  if (since !== undefined && until !== undefined && since > until) {
    throw invalid("since must not be after until");
  }

  return { since, until };
};

export const assertDay = (
  value: string | undefined,
  name: string
): string | undefined => {
  if (
    value !== undefined &&
    (!isCalendarDay(value) || Number.isNaN(Date.parse(value)))
  ) {
    throw invalid(`${name} must be a date in YYYY-MM-DD form, got "${value}"`);
  }

  return value;
};

export const assertLimit = (limit: number | undefined): number | undefined => {
  if (limit !== undefined && (!Number.isInteger(limit) || limit < 1)) {
    throw invalid(`limit must be a positive integer, got ${limit}`);
  }

  return limit;
};

/** `max` or `pages` for `listAll`: a positive integer, like `limit`. */
export const assertMax = (
  max: number | undefined,
  name = "max"
): number | undefined => {
  if (max !== undefined && (!Number.isInteger(max) || max < 1)) {
    throw invalid(`${name} must be a positive integer, got ${max}`);
  }

  return max;
};

/** A plain JavaScript caller can pass anything as an id. */
export const assertIdIsString = (id: string, what: string): string => {
  // oxlint-disable-next-line anti-slop/no-runtime-typeof -- `id` is a public argument a plain JavaScript caller can pass as anything
  if (typeof id !== "string") {
    throw invalid(`${what} id must be a string, got ${String(id)}`);
  }

  return id;
};

export const assertId = (id: string, what: string): string => {
  if (assertIdIsString(id, what).trim() === "") {
    throw invalid(`${what} id must not be empty`);
  }

  return id;
};
