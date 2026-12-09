// A stale read is an older copy: it can fire an alert but never clears one.
// Expected events come from OUT-259 and the alerts.mdx resolved contract.

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  alerts,
  checkRule,
  memoryAlertDedupe,
  senderNotActive,
} from "../../src/alerts/index.ts";
import type { Alert, AlertRule } from "../../src/alerts/index.ts";
import { createOutbound } from "../../src/index.ts";
import type { OutboundPlugin } from "../../src/index.ts";
import { memory } from "../../src/memory/index.ts";

type Status = "active" | "disconnected" | "error" | "paused";

const label = (alert: Alert): string =>
  `${alert.event ?? "firing"}:${String(alert.value)}`;

// `live` is what the vendor says; `stale` makes the read come back the way
// `failover` serves it: an older stored answer with `stale: true`.
const setup = (rules: readonly AlertRule[], senders = ["s1"]) => {
  const delivered: Alert[] = [];

  const state = {
    live: "disconnected" as Status,
    stale: false,
    served: "active" as Status,
  };

  const oldCopy: OutboundPlugin = {
    name: "old-copy",
    wrap: async (operation, next) => {
      const output = await next(operation);
      const status = state.stale ? state.served : state.live;

      // Only `senders.list` runs here, so every item is a sender record.
      const items = output.items.map(
        (item) => ({ ...item, status }) as typeof item
      );

      return state.stale
        ? { ...output, items, stale: true }
        : { ...output, items };
    },
  };

  const outbound = createOutbound({
    adapter: memory({
      data: {
        senders: senders.map((id) => ({
          address: `${id}@example.test`,
          id,
          status: "active" as Status,
        })),
      },
      workspaceId: "acme",
    }),
    plugins: [
      alerts({
        dedupe: memoryAlertDedupe(),
        notify: (fired) => {
          delivered.push(...fired);
        },
        resolved: true,
        rules,
      }),
      oldCopy,
    ],
  });

  const read = async () => {
    await outbound.senders.list();
    await outbound.alerts.flush();
  };

  return { delivered, outbound, read, state };
};

const custom = checkRule({
  metric: "sender_status",
  op: "!=",
  value: "active",
});

for (const [name, rule] of [
  ["checkRule", custom],
  ["senderNotActive", senderNotActive()],
] as const) {
  test(`${name}: a stale read showing no breach does not resolve a delivered alert`, async () => {
    const { delivered, read, state } = setup([rule]);

    await read();
    state.stale = true;
    state.served = "active";
    await read();

    assert.deepEqual(delivered.map(label), ["firing:disconnected"]);
  });

  test(`${name}: a fresh read after a stale one still resolves the alert`, async () => {
    const { delivered, read, state } = setup([rule]);

    await read();
    state.stale = true;
    await read();
    state.stale = false;
    state.live = "active";
    await read();

    assert.deepEqual(delivered.map(label), [
      "firing:disconnected",
      "resolved:disconnected",
    ]);
  });
}

test("a breach on a stale read still fires", async () => {
  const { delivered, read, state } = setup([custom]);

  state.stale = true;
  state.served = "disconnected";
  await read();

  assert.deepEqual(delivered.map(label), ["firing:disconnected"]);
});

test("a stale read of a changed state fires the new state and resolves nothing", async () => {
  const { delivered, read, state } = setup([senderNotActive()]);

  state.live = "paused";
  await read();
  state.stale = true;
  state.served = "error";
  await read();
  assert.deepEqual(delivered.map(label), ["firing:paused", "firing:error"]);
  state.stale = false;
  state.live = "active";
  await read();

  // The stale read fired "error" but did not resolve "paused"; the fresh
  // read then resolves both, because state only gained keys in between.
  assert.deepEqual(delivered.map(label).toSorted(), [
    "firing:error",
    "firing:paused",
    "resolved:error",
    "resolved:paused",
  ]);
  assert.equal(delivered.filter((each) => each.event === "resolved").length, 2);
});

test("a page with more pages after it still clears what it read", async () => {
  const { delivered, outbound, state } = setup([custom], ["s1", "s2"]);

  await outbound.senders.list();
  await outbound.alerts.flush();
  state.live = "active";
  const page = await outbound.senders.list({ limit: 1 });

  await outbound.alerts.flush();

  assert.equal(page.meta.complete, false);
  assert.deepEqual(delivered.map(label).toSorted(), [
    "firing:disconnected",
    "firing:disconnected",
    "resolved:disconnected",
  ]);
});
