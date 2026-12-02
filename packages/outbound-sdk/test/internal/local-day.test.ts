import assert from "node:assert/strict";
import { test } from "node:test";

import { localTimezone } from "../../src/internal/index.ts";

test("an instant maps to the local calendar day for an offset or IANA zone", () => {
  const instant = Date.UTC(2026, 0, 2, 3);

  assert.equal(localTimezone(-300).dayAt(instant), "2026-01-01");
  assert.equal(localTimezone("America/New_York").dayAt(instant), "2026-01-01");
  assert.equal(
    localTimezone("America/New_York").dayAt(Date.UTC(2026, 2, 9, 4, 30)),
    "2026-03-09"
  );
  assert.throws(
    () => localTimezone("UTC").dayAt(Number.NaN),
    /valid UTC instant/u
  );
});

test("local spring and fall DST days map to 23-hour and 25-hour UTC intervals", () => {
  const timezone = localTimezone("America/New_York");
  const spring = timezone.bounds("2026-03-08");
  const fall = timezone.bounds("2026-11-01");

  assert.deepEqual(spring, {
    end: Date.UTC(2026, 2, 9, 4),
    start: Date.UTC(2026, 2, 8, 5),
  });
  assert.equal(spring.end - spring.start, 23 * 60 * 60 * 1000);

  assert.deepEqual(fall, {
    end: Date.UTC(2026, 10, 2, 5),
    start: Date.UTC(2026, 10, 1, 4),
  });
  assert.equal(fall.end - fall.start, 25 * 60 * 60 * 1000);
});

test("a fixed offset produces a 24-hour local day", () => {
  const bounds = localTimezone(-300).bounds("2026-01-02");

  assert.deepEqual(bounds, {
    end: Date.UTC(2026, 0, 3, 5),
    start: Date.UTC(2026, 0, 2, 5),
  });
});

test("local day bounds reject malformed or impossible calendar days", () => {
  const timezone = localTimezone("UTC");

  assert.throws(() => timezone.bounds("2026-02-29"), /valid calendar day/u);
  assert.throws(() => timezone.bounds("tomorrow"), /YYYY-MM-DD/u);
});
