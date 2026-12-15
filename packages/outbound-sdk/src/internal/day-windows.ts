// Splits a range of days into the windows a vendor's analytics read allows.

const DAY_MS = 86_400_000;

/** One read's range: both days included, `YYYY-MM-DD`. */
export interface DayWindow {
  readonly from: string;
  readonly to: string;
}

const dayNumber = (day: string): number => Date.parse(`${day}T00:00:00Z`);

const dayName = (number: number): string =>
  new Date(number).toISOString().slice(0, 10);

/**
 * The windows that cover `from` to `to`, both included, each at most
 * `maxDays` long. They are consecutive and never overlap, so every day is
 * in exactly one. Their sizes differ by at most one day, so a range just
 * over the limit is two halves, never a full window and a one-day rest (a
 * vendor may refuse a window whose two ends are the same day). A range that
 * fits is one window. `from` and `to` are days already checked, `from` not
 * after `to`.
 */
export const dayWindows = (
  from: string,
  to: string,
  maxDays: number
): DayWindow[] => {
  const start = dayNumber(from);
  const days = Math.round((dayNumber(to) - start) / DAY_MS) + 1;
  const count = Math.max(1, Math.ceil(days / maxDays));
  const size = Math.floor(days / count);
  const longer = days % count;

  let next = start;

  return Array.from({ length: count }, (_, index) => {
    const length = size + (index < longer ? 1 : 0);

    const window = {
      from: dayName(next),
      to: dayName(next + (length - 1) * DAY_MS),
    };

    next += length * DAY_MS;

    return window;
  });
};
