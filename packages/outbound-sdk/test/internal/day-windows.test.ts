// OUT-271: a range longer than a vendor's analytics window is read in windows.

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  dayWindows,
  emptyCounts,
  sumWindows,
} from "../../src/internal/index.ts";

test("a range inside the window is one window, the caller's own", () => {
  assert.deepEqual(dayWindows("2026-01-01", "2026-01-31", 31), [
    { from: "2026-01-01", to: "2026-01-31" },
  ]);
  assert.deepEqual(dayWindows("2026-01-05", "2026-01-05", 31), [
    { from: "2026-01-05", to: "2026-01-05" },
  ]);
});

test("62 days are two windows that meet at the month's end, each day once", () => {
  assert.deepEqual(dayWindows("2026-01-01", "2026-03-03", 31), [
    { from: "2026-01-01", to: "2026-01-31" },
    { from: "2026-02-01", to: "2026-03-03" },
  ]);
});

test("32 days are two halves, never a full window and a one-day rest", () => {
  assert.deepEqual(dayWindows("2026-01-01", "2026-02-01", 31), [
    { from: "2026-01-01", to: "2026-01-16" },
    { from: "2026-01-17", to: "2026-02-01" },
  ]);
});

test("a year and five months is 17 windows that cover every calendar day once", () => {
  const windows = dayWindows("2025-01-01", "2026-06-01", 31);
  assert.equal(windows.length, 17);

  const day = 86_400_000;
  const covered: string[] = [];

  for (const window of windows) {
    const first = Date.parse(`${window.from}T00:00:00Z`);
    const last = Date.parse(`${window.to}T00:00:00Z`);
    assert.ok(last - first <= 30 * day, `${window.from} is at most 31 days`);

    for (let at = first; at <= last; at += day) {
      covered.push(new Date(at).toISOString().slice(0, 10));
    }
  }

  // 365 days of 2025 and 152 days of 2026 up to June 1.
  assert.equal(covered.length, 365 + 152);
  assert.equal(new Set(covered).size, covered.length);
  assert.equal(covered[0], "2025-01-01");
  assert.equal(covered.at(-1), "2026-06-01");
  assert.deepEqual(covered, covered.toSorted());
});

test("window totals: a count one window leaves out is unknown, a window with no rows is not", () => {
  const day = { ...emptyCounts(), bounced: 1, sent: 10 };
  const noBounced = { ...emptyCounts(), sent: 5 };

  assert.equal(sumWindows([[day, day], [day]]).sent, 30);
  assert.equal(sumWindows([[day, day], [day]]).bounced, 3);

  assert.equal(sumWindows([[day], [noBounced]]).bounced, null);
  assert.equal(sumWindows([[day], [noBounced]]).sent, 15);

  assert.equal(sumWindows([[day], []]).bounced, 1);
  assert.equal(sumWindows([[], []]).sent, null);
});
