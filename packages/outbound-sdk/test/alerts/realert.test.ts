// Re-alerting uses the caller's state store and an injected clock. Expected
// keys and transitions come from OUT-262 and the alert key contract.

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  alerts,
  memoryAlertDedupe,
  senderNotActive,
} from "../../src/alerts/index.ts";
import type {
  Alert,
  AlertDedupe,
  AlertDedupeState,
} from "../../src/alerts/index.ts";
import { createOutbound } from "../../src/index.ts";
import { memory } from "../../src/memory/index.ts";

const rules = [senderNotActive()];

const instance = (
  status: "active" | "disconnected",
  dedupe: AlertDedupe,
  options: {
    readonly now: () => number;
    readonly ttl?: number;
    readonly resolved?: boolean;
  },
  notify: (fired: readonly Alert[]) => void | Promise<void>
) =>
  createOutbound({
    adapter: memory({
      data: {
        senders: [
          {
            address: "alerts@example.test",
            id: "s1",
            status,
          },
        ],
      },
      workspaceId: "acme",
    }),
    plugins: [alerts({ dedupe, notify, rules, ...options })],
  });

const read = async (outbound: ReturnType<typeof instance>): Promise<void> => {
  await outbound.senders.list();
  await outbound.alerts.flush();
};

const firingAlert: Alert = {
  message: "Sender is disconnected",
  rule: "sender-not-active",
  subject: "memory:acme:s1",
  subjectName: "alerts@example.test",
  threshold: "active",
  value: "disconnected",
};

test("ttl is measured in seconds from successful notify and re-fires at expiry", async () => {
  const store = memoryAlertDedupe();
  const delivered: Alert[] = [];
  let clock = 0;
  let first = true;

  const notify = (fired: readonly Alert[]) => {
    delivered.push(...fired);

    if (first) {
      first = false;
      clock = 1000;
    }
  };

  await read(
    instance("disconnected", store, { now: () => clock, ttl: 10 }, notify)
  );
  assert.deepEqual(delivered, [firingAlert]);
  assert.equal(
    await store.has("sender-not-active|memory:acme:s1|disconnected"),
    true
  );

  clock = 10_999;
  await read(
    instance("disconnected", store, { now: () => clock, ttl: 10 }, notify)
  );
  assert.equal(
    delivered.length,
    1,
    "the key is still inside its ten-second TTL"
  );

  clock = 11_000;
  await read(
    instance("disconnected", store, { now: () => clock, ttl: 10 }, notify)
  );
  assert.deepEqual(delivered, [firingAlert, firingAlert]);
});

test("snooze holds a key through its window and reset allows it to fire again", async () => {
  const store = memoryAlertDedupe();
  const delivered: Alert[] = [];
  let clock = 1000;

  const notify = (fired: readonly Alert[]) => {
    delivered.push(...fired);
  };

  const outbound = instance(
    "disconnected",
    store,
    { now: () => clock },
    notify
  );

  await read(outbound);
  assert.deepEqual(delivered, [firingAlert]);

  await outbound.alerts.snooze(firingAlert, 5);
  clock = 5999;
  await read(outbound);
  assert.equal(delivered.length, 1);

  clock = 6000;
  await read(outbound);
  assert.deepEqual(delivered, [firingAlert, firingAlert]);

  await outbound.alerts.reset(firingAlert);
  await read(outbound);
  assert.deepEqual(delivered, [firingAlert, firingAlert, firingAlert]);
});

test("resolved is opt-in and marks only a successfully delivered alert", async () => {
  const store = memoryAlertDedupe();
  const delivered: Alert[] = [];

  const notify = (fired: readonly Alert[]) => {
    delivered.push(...fired);
  };

  const options = { now: () => 1000, resolved: true } as const;

  await read(instance("active", store, options, notify));
  assert.deepEqual(
    delivered,
    [],
    "a clear record with no prior alert is silent"
  );

  await read(instance("disconnected", store, options, notify));
  assert.deepEqual(delivered, [firingAlert]);
  assert.equal(Object.hasOwn(delivered[0] ?? {}, "event"), false);

  const absent = createOutbound({
    adapter: memory({ data: { senders: [] }, workspaceId: "acme" }),
    plugins: [
      alerts({
        dedupe: store,
        notify,
        resolved: true,
        now: options.now,
        rules,
      }),
    ],
  });

  await read(absent);
  assert.deepEqual(
    delivered,
    [firingAlert],
    "a missing record is not evidence of resolution"
  );

  await read(instance("active", store, options, notify));
  assert.deepEqual(delivered, [
    firingAlert,
    { ...firingAlert, event: "resolved" },
  ]);
});

test("resolved mode hydrates a previously seen legacy key without re-notifying", async () => {
  const keys = new Set(["sender-not-active|memory:acme:s1|disconnected"]);
  const states = new Map<string, AlertDedupeState>();

  const store: AlertDedupe = {
    add: (key) => {
      keys.add(key);
    },
    delete: (key) => {
      keys.delete(key);
      states.delete(key);
    },
    get: (key) => states.get(key),
    has: (key) => keys.has(key),
    set: (key, state) => {
      states.set(key, state);
    },
  };

  const delivered: Alert[] = [];

  const notify = (fired: readonly Alert[]) => {
    delivered.push(...fired);
  };

  const options = { now: () => 1000, resolved: true } as const;

  await read(instance("disconnected", store, options, notify));
  assert.deepEqual(
    delivered,
    [],
    "a legacy key already represents a delivered firing"
  );

  await read(instance("active", store, options, notify));
  assert.deepEqual(delivered, [{ ...firingAlert, event: "resolved" }]);
});

test("reset clears the resolution index for a delivered alert", async () => {
  const store = memoryAlertDedupe();
  const delivered: Alert[] = [];

  const notify = (fired: readonly Alert[]) => {
    delivered.push(...fired);
  };

  const options = { now: () => 1000, resolved: true } as const;
  const outbound = instance("disconnected", store, options, notify);

  await read(outbound);
  await outbound.alerts.reset(firingAlert);
  await read(instance("active", store, options, notify));

  assert.deepEqual(delivered, [firingAlert]);
});

test("snooze and ttl must both expire before a delivered key re-fires", async () => {
  const store = memoryAlertDedupe();
  const delivered: Alert[] = [];
  let clock = 0;

  const notify = (fired: readonly Alert[]) => {
    delivered.push(...fired);
  };

  const outbound = instance(
    "disconnected",
    store,
    { now: () => clock, ttl: 10 },
    notify
  );

  await read(outbound);
  clock = 5000;
  await outbound.alerts.snooze(firingAlert, 20);
  clock = 20_000;
  await read(outbound);
  assert.equal(delivered.length, 1);

  clock = 25_000;
  await read(outbound);
  assert.deepEqual(delivered, [firingAlert, firingAlert]);
});

test("a failed firing is retried and cannot resolve before a successful delivery", async () => {
  const store = memoryAlertDedupe();
  const delivered: Alert[] = [];
  let shouldFail = true;

  const notify = (fired: readonly Alert[]) => {
    if (shouldFail) {
      shouldFail = false;
      throw new Error("notifier unavailable");
    }

    delivered.push(...fired);
  };

  const options = { now: () => 1000, resolved: true } as const;

  await read(instance("disconnected", store, options, notify));
  await read(instance("active", store, options, notify));
  assert.deepEqual(
    delivered,
    [],
    "the failed firing did not create a resolved event"
  );

  await read(instance("disconnected", store, options, notify));
  await read(instance("active", store, options, notify));
  assert.deepEqual(delivered, [
    firingAlert,
    { ...firingAlert, event: "resolved" },
  ]);
});

test("ttl requires state support while a legacy has/add store remains valid by default", async () => {
  const legacy: AlertDedupe = {
    add: () => {},
    has: () => false,
  };

  assert.throws(
    () => alerts({ dedupe: legacy, notify: () => {}, rules, ttl: 10 }),
    /get, set and delete/u
  );

  const delivered: Alert[] = [];

  const outbound = createOutbound({
    adapter: memory({
      data: {
        senders: [
          { address: "alerts@example.test", id: "s1", status: "disconnected" },
        ],
      },
      workspaceId: "acme",
    }),
    plugins: [
      alerts({
        dedupe: legacy,
        notify: (fired) => {
          delivered.push(...fired);
        },
        rules,
      }),
    ],
  });

  await outbound.senders.list();
  await outbound.alerts.flush();
  assert.deepEqual(delivered, [firingAlert]);
});

test("optional state methods are untouched unless a new feature is enabled", async () => {
  const keys = new Set<string>();
  let stateMethodCalls = 0;

  const store: AlertDedupe = {
    add: (key) => {
      keys.add(key);
    },
    delete: () => {
      stateMethodCalls += 1;
    },
    get: () => {
      stateMethodCalls += 1;

      throw new Error("state method should stay unused");
    },
    has: (key) => keys.has(key),
    set: () => {
      stateMethodCalls += 1;
    },
  };

  const delivered: Alert[] = [];

  const outbound = instance(
    "disconnected",
    store,
    { now: () => 1000 },
    (fired) => {
      delivered.push(...fired);
    }
  );

  await read(outbound);
  await read(outbound);

  assert.deepEqual(delivered, [firingAlert]);
  assert.equal(stateMethodCalls, 0);
});

test("stateful options and extension inputs are validated", async () => {
  const legacy: AlertDedupe = {
    add: () => {},
    has: () => false,
  };

  assert.throws(
    () =>
      alerts({ dedupe: memoryAlertDedupe(), notify: () => {}, rules, ttl: -1 }),
    /ttl/u
  );
  assert.throws(
    () => alerts({ dedupe: legacy, notify: () => {}, resolved: true, rules }),
    /get, set and delete/u
  );

  const legacyOutbound = instance(
    "disconnected",
    legacy,
    { now: () => 1000 },
    () => {}
  );

  assert.throws(
    () => legacyOutbound.alerts.snooze(firingAlert, 1),
    /get, set and delete/u
  );
  assert.throws(
    () => legacyOutbound.alerts.reset(firingAlert),
    /get, set and delete/u
  );

  const statefulOutbound = instance(
    "disconnected",
    memoryAlertDedupe(),
    { now: () => 1000 },
    () => {}
  );

  assert.throws(
    () => statefulOutbound.alerts.snooze(firingAlert, -1),
    /seconds/u
  );
  await assert.rejects(
    statefulOutbound.alerts.reset({ ...firingAlert, rule: "unknown" }),
    /from this plugin's rules/u
  );
  await statefulOutbound.alerts.flush();
});

test("a failed state write leaves the key retryable after successful notify", async () => {
  const keys = new Set<string>();
  const states = new Map<string, AlertDedupeState>();
  let failStateWrite = true;

  const store: AlertDedupe = {
    add: (key) => {
      keys.add(key);
    },
    delete: (key) => {
      keys.delete(key);
      states.delete(key);
    },
    get: (key) => states.get(key),
    has: (key) => keys.has(key),
    set: (key, state) => {
      if (failStateWrite) {
        failStateWrite = false;
        throw new Error("state store unavailable");
      }

      states.set(key, state);
    },
  };

  const delivered: Alert[] = [];

  const notify = (fired: readonly Alert[]) => {
    delivered.push(...fired);
  };

  const options = { now: () => 1000, ttl: 10 } as const;

  await read(instance("disconnected", store, options, notify));
  assert.deepEqual(delivered, [firingAlert]);
  assert.equal(
    keys.size,
    0,
    "failed state persistence must not mark the key seen"
  );

  await read(instance("disconnected", store, options, notify));
  assert.deepEqual(delivered, [firingAlert, firingAlert]);
  assert.equal(keys.size, 1);

  await read(instance("disconnected", store, options, notify));
  assert.deepEqual(delivered, [firingAlert, firingAlert]);
});

test("flush never rejects when a stateful extension call rejects", async () => {
  const store: AlertDedupe = {
    ...memoryAlertDedupe(),
    set: () => {
      throw new Error("state store unavailable");
    },
  };

  const outbound = instance(
    "disconnected",
    store,
    { now: () => 1000 },
    () => {}
  );

  await assert.rejects(
    outbound.alerts.snooze(firingAlert, 10),
    /state store unavailable/u
  );
  await assert.doesNotReject(outbound.alerts.flush());
});
