// OUT-158: person_summary says where a lead's own `replied` flag and the
// reply messages of its thread disagree, and keeps every value as it was.

import assert from "node:assert/strict";
import { test } from "node:test";

import type { MemoryData } from "../../src/memory/index.ts";
import { NOW, single } from "./helpers.ts";

const SENT = {
  campaignId: "c1",
  direction: "out",
  id: "m1",
  leadId: "l1",
  sentAt: "2026-11-01T09:00:00.000Z",
  stepIndex: 0,
} as const;

const RECEIVED = {
  campaignId: "c1",
  direction: "in",
  id: "m2",
  leadId: "l1",
  sentAt: "2026-11-02T09:00:00.000Z",
} as const;

const read = (data: MemoryData) =>
  single({ campaigns: [{ id: "c1" }], ...data }).insights.personSummary(
    { person: "person1@example.com" },
    { now: NOW }
  );

const LEAD = { campaignId: "c1", email: "person1@example.com", id: "l1" };

const gapNotes = (notes: readonly string[]): string[] =>
  notes.filter((note) => note.includes("replied: "));

test("person_summary notes a record whose replied flag has no reply in its thread", async () => {
  const result = await read({
    leads: [{ ...LEAD, engagement: { replies: 1 }, replied: true }],
    messages: [SENT],
  });

  assert.equal(gapNotes(result.meta.notes).length, 1);

  assert.match(
    gapNotes(result.meta.notes)[0] ?? "",
    /^1 campaign record has replied: true on the lead but no reply message in the thread\./u
  );

  // Values are the flag's and the lead's own count, as before.
  assert.equal(result.data.campaigns[0]?.replied, true);
  assert.equal(result.data.campaigns[0]?.replies, 1);
});

test("person_summary notes a record whose thread has a reply the lead's flag lacks", async () => {
  const result = await read({
    leads: [{ ...LEAD, replied: false }],
    messages: [SENT, RECEIVED],
  });

  assert.deepEqual(gapNotes(result.meta.notes), [
    "1 campaign record has a reply message in the thread but replied: false on the lead; replied here follows the thread.",
  ]);

  assert.equal(result.data.campaigns[0]?.replied, true);
  assert.equal(result.data.campaigns[0]?.replies, 1);
});

test("person_summary adds no note where the flag and the thread agree, or the only reply is automatic", async () => {
  const agree = await read({
    leads: [{ ...LEAD, replied: true }],
    messages: [SENT, RECEIVED],
  });

  assert.deepEqual(gapNotes(agree.meta.notes), []);

  const automatic = await read({
    leads: [{ ...LEAD, replied: false }],
    messages: [SENT, { ...RECEIVED, isAuto: true }],
  });

  assert.deepEqual(gapNotes(automatic.meta.notes), []);

  const neither = await read({
    leads: [{ ...LEAD, replied: false }],
    messages: [SENT],
  });

  assert.deepEqual(gapNotes(neither.meta.notes), []);
});
