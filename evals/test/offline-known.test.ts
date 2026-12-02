import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

import {
  KNOWN_OFFLINE_FAILURES,
  offlineFailureStatus,
} from "../offline-known.ts";
import { CASES } from "../suite.ts";

const EXPECTED = path.join(import.meta.dirname, "../offline-expected.json");
const README = path.join(import.meta.dirname, "../README.md");

test("only the exact recorded offline failure becomes known", () => {
  const failure = KNOWN_OFFLINE_FAILURES["7"];

  const candidate = {
    detail: failure.detail,
    id: 7,
    issue: failure.issue,
    status: "fail" as const,
  };

  assert.equal(offlineFailureStatus(candidate, false), "known");
  assert.equal(offlineFailureStatus(candidate, true), "fail");
  assert.equal(
    offlineFailureStatus(
      { ...candidate, detail: `${candidate.detail}.` },
      false
    ),
    "fail"
  );
  assert.equal(
    offlineFailureStatus({ ...candidate, issue: "OUT-999" }, false),
    "fail"
  );
  assert.equal(
    offlineFailureStatus({ ...candidate, status: "pass" }, false),
    "pass"
  );
  assert.equal(
    offlineFailureStatus({ ...candidate, status: "skip" }, false),
    "skip"
  );
});

test("every known offline failure has a matching case and recorded expectation", () => {
  const expected: Record<string, unknown> = JSON.parse(
    readFileSync(EXPECTED, "utf-8")
  );

  const readme = readFileSync(README, "utf-8");
  const knownIds: string[] = [];

  for (const [id, known] of Object.entries(KNOWN_OFFLINE_FAILURES)) {
    const testCase = CASES.find((candidate) => String(candidate.id) === id);

    assert.ok(testCase !== undefined, `case ${id} exists`);
    assert.equal(testCase.issue, known.issue, `case ${id} links to its issue`);
    assert.equal(expected[id], "known", `case ${id} is expected as known`);
    assert.notEqual(known.detail, "");
    assert.notEqual(known.reason, "");
    assert.ok(
      readme.includes(known.reason),
      `case ${id} has its reason in README`
    );
    assert.ok(
      readme.includes(known.issue),
      `case ${id} links its issue in README`
    );
    knownIds.push(id);
  }

  assert.deepEqual(
    Object.entries(expected)
      .filter(([, status]) => status === "known")
      .map(([id]) => id)
      .toSorted(),
    knownIds.toSorted()
  );
});
