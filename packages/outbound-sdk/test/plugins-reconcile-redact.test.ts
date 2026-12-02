import assert from "node:assert/strict";
import { test } from "node:test";

import { createOutbound, OutboundError } from "../src/index.ts";
import type { OutboundEvent } from "../src/index.ts";
import { memory } from "../src/memory/index.ts";
import type { MemoryData } from "../src/memory/index.ts";
import { reconcile } from "../src/reconcile/index.ts";
import { redact } from "../src/redact/index.ts";

const event = (messageRef: string, id = "e1"): OutboundEvent => ({
  campaignRef: null,
  data: {},
  id,
  leadRef: null,
  messageRef,
  occurredAt: "2026-10-01T10:00:00.000Z",
  provider: "memory",
  raw: null,
  schemaVersion: 1,
  senderRef: null,
  type: "message.sent",
  workspaceId: "default",
});

const assertUnsupported = async (promise: Promise<unknown>): Promise<void> => {
  await assert.rejects(
    promise,
    (error) =>
      OutboundError.is(error) &&
      error.code === "Unsupported" &&
      /stable key/u.test(error.message)
  );
};

test("reconcile refuses unstable redacted refs before listing", async () => {
  const prior = createOutbound({
    adapter: memory({ data: { senders: [{ id: "one@agency.example" }] } }),
    plugins: [redact(), reconcile()],
  });

  const held = (await prior.senders.list()).items.map((sender) => sender.ref);
  const actions: string[] = [];

  const current = createOutbound({
    adapter: memory({ data: { senders: [{ id: "one@agency.example" }] } }),
    hooks: {
      onAction: ({ action }) => {
        actions.push(action);
      },
    },
    plugins: [redact(), reconcile()],
  });

  await assertUnsupported(
    current.reconcile.deletions({ collection: "senders", known: held })
  );
  assert.deepEqual(actions, [], "the sender listing was not started");

  await assertUnsupported(
    current.reconcile.deletions({
      collection: "senders",
      known: ["memory:default:one@agency.example"],
    })
  );
  assert.deepEqual(actions, [], "a raw address ref is refused before listing");

  await assertUnsupported(
    current.reconcile.events({
      events: [event("memory:default:redacted:0123456789abcdef")],
      since: "2026-10-01",
    })
  );
  assert.deepEqual(actions, [], "the message listing was not started");
});

test("reconcile remains usable with stable or unmasked identifiers", async () => {
  const key = "a stable test redact key with enough length";

  const withStableKey = (data: MemoryData) =>
    createOutbound({
      adapter: memory({ data }),
      plugins: [redact({ key }), reconcile()],
    });

  const data = { senders: [{ id: "one@agency.example" }] };

  const stableHeld = (await withStableKey(data).senders.list()).items.map(
    (sender) => sender.ref
  );

  const stableReport = await withStableKey(data).reconcile.deletions({
    collection: "senders",
    known: stableHeld,
  });

  assert.deepEqual(stableReport.deleted, []);
  assert.deepEqual(stableReport.added, []);

  const idsOnly = createOutbound({
    adapter: memory({ data: { senders: [{ id: "sender-1" }] } }),
    plugins: [redact(), reconcile()],
  });

  const idsReport = await idsOnly.reconcile.deletions({
    collection: "senders",
    known: ["memory:default:gone"],
  });

  assert.deepEqual(idsReport.deleted, ["memory:default:gone"]);
  assert.deepEqual(idsReport.added, ["memory:default:sender-1"]);

  const unmaskedEmail = createOutbound({
    adapter: memory({ data }),
    plugins: [redact({ fields: ["name"] }), reconcile()],
  });

  const clearReport = await unmaskedEmail.reconcile.deletions({
    collection: "senders",
    known: ["memory:default:one@agency.example"],
  });

  assert.deepEqual(clearReport.deleted, []);
  assert.deepEqual(clearReport.added, []);
});
