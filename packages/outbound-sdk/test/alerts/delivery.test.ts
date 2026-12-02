// Alerts are delivered at least once (OUT-244): a key is stored only after
// notify resolves, a caller can await delivery, and a check on a partial read
// is not a pass. Each test is built from the red-team repro for its finding.

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  alerts,
  evaluateCheck,
  senderNotActive,
} from "../../src/alerts/index.ts";
import type { Alert, AlertDedupe } from "../../src/alerts/index.ts";
import { createOutbound } from "../../src/index.ts";
import { memory } from "../../src/memory/index.ts";

const KEY = "sender-not-active|memory:acme:s1|disconnected";

const data = {
  senders: [
    { address: "a@x.example.com", id: "s1", status: "disconnected" as const },
  ],
};

const later = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });

// The caller's own async store, as a cron job would keep in a table.
const asyncStore = (persisted: Set<string>): AlertDedupe => ({
  add: async (key) => {
    await later(1);
    persisted.add(key);
  },
  has: async (key) => {
    await later(1);

    return persisted.has(key);
  },
});

const instance = (
  dedupe: AlertDedupe,
  notify: (a: readonly Alert[]) => Promise<void>
) =>
  createOutbound({
    adapter: memory({ data, workspaceId: "acme" }),
    plugins: [alerts({ dedupe, notify, rules: [senderNotActive()] })],
  });

test("a notifier that fails leaves the alert unseen, so the next run delivers it", async () => {
  const persisted = new Set<string>();
  const delivered: Alert[] = [];
  let slackUp = false;

  const notify = async (fired: readonly Alert[]) => {
    await later(5);

    if (!slackUp) {
      throw new Error("Slack 503");
    }

    delivered.push(...fired);
  };

  // Run 1: Slack is down.
  const first = instance(asyncStore(persisted), notify);

  await first.senders.list();
  await first.alerts.flush();
  assert.deepEqual(
    [...persisted],
    [],
    "a failed notify must not store the key"
  );
  assert.equal(delivered.length, 0);

  // Run 2: Slack is back and the sender is still disconnected.
  slackUp = true;

  const second = instance(asyncStore(persisted), notify);

  await second.senders.list();
  await second.alerts.flush();
  assert.equal(delivered.length, 1);
  assert.deepEqual([...persisted], [KEY]);

  // Run 3: delivered once, so it is a repeat now.
  const third = instance(asyncStore(persisted), notify);

  await third.senders.list();
  await third.alerts.flush();
  assert.equal(delivered.length, 1);
});

test("the same alert twice in one read is notified once", async () => {
  const persisted = new Set<string>();
  const batches: Alert[][] = [];

  const outbound = instance(asyncStore(persisted), (fired) => {
    batches.push([...fired]);

    return Promise.resolve();
  });

  await Promise.all([outbound.senders.list(), outbound.senders.list()]);
  await outbound.alerts.flush();
  assert.equal(batches.length, 1);
  assert.equal(batches[0]?.length, 1);
});

test("a store whose add fails after a good notify cannot fail the read", async () => {
  const delivered: Alert[] = [];

  const store: AlertDedupe = {
    add: () => Promise.reject(new Error("store down")),
    has: () => Promise.resolve(false),
  };

  const outbound = instance(store, (fired) => {
    delivered.push(...fired);

    return Promise.resolve();
  });

  const page = await outbound.senders.list();

  await outbound.alerts.flush();
  assert.equal(page.items.length, 1);
  assert.equal(delivered.length, 1);
});

test("flush waits for a dedupe notify that starts after the read returned", async () => {
  const delivered: Alert[] = [];

  const outbound = instance(asyncStore(new Set()), async (fired) => {
    await later(20);
    delivered.push(...fired);
  });

  await outbound.senders.list();
  assert.equal(delivered.length, 0, "the read returns before notify has run");
  await outbound.alerts.flush();
  assert.equal(delivered.length, 1);
});

test("flush waits for notify without a dedupe store, and does not reject when notify does", async () => {
  const delivered: Alert[] = [];
  let fail = false;

  const outbound = createOutbound({
    adapter: memory({ data, workspaceId: "acme" }),
    plugins: [
      alerts({
        notify: async (fired) => {
          await later(20);

          if (fail) {
            throw new Error("Slack 503");
          }

          delivered.push(...fired);
        },
        rules: [senderNotActive()],
      }),
    ],
  });

  await outbound.senders.list();
  await outbound.alerts.flush();
  assert.equal(delivered.length, 1);

  fail = true;
  await outbound.senders.list();
  await outbound.alerts.flush();
  assert.equal(delivered.length, 1);
});

test("flush with nothing pending resolves", async () => {
  const outbound = instance(asyncStore(new Set()), () => Promise.resolve());

  await outbound.alerts.flush();
});

// A suppression check that a request cap stopped after 100 of 4,000 leads.
const suppression = (meta: Record<string, unknown>, violations = 0) => ({
  data: {
    byCampaign: [
      {
        campaign: "memory:default:c1",
        campaignName: "One",
        leadsRead: 100,
        violations,
      },
    ],
    violations: [],
  },
  insight: "suppression_check",
  meta: {
    complete: true,
    computedAt: "2026-12-01T00:00:00Z",
    evidence: "exact",
    provider: "memory",
    requests: 10,
    stale: false,
    ...meta,
  },
});

const BLOCKED = { metric: "blocked_leads", op: ">", value: 0 } as const;

test("a clean check on a partial read is not a pass", () => {
  const result = evaluateCheck(
    BLOCKED,
    suppression({
      complete: false,
      evidence: "sampled",
      notes: ["A request cap stopped the read after 100 of 4,000 leads"],
      stale: true,
    })
  );

  assert.equal(result.status, "not_checked");
  assert.deepEqual(result.breaches, []);
  assert.match(result.reason ?? "", /partial/iu);
  assert.match(result.reason ?? "", /100 of 4,000 leads/u);
});

test("a clean check on a stale but complete read is not a pass", () => {
  const result = evaluateCheck(BLOCKED, suppression({ stale: true }));

  assert.equal(result.status, "not_checked");
  assert.match(result.reason ?? "", /stale/iu);
});

test("a clean check on a complete, fresh read still passes", () => {
  const result = evaluateCheck(BLOCKED, suppression({}));

  assert.equal(result.status, "pass");
  assert.equal(result.reason, null);
});

test("a breach found on a partial read still fails", () => {
  const result = evaluateCheck(
    BLOCKED,
    suppression({ complete: false, evidence: "sampled" }, 3)
  );

  assert.equal(result.status, "fail");
  assert.equal(result.breaches.length, 1);
});
