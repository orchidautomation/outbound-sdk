// Aborting before the vendor request is sent stops the call, including when
// the signal aborts while the rate-limit store is reserving or inside the
// request's beforeRequest hook.

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  createOutbound,
  MemoryRateLimitStore,
  OutboundError,
} from "../src/index.ts";
import type {
  LimitDeclaration,
  OutboundPlugin,
  RateLimitStore,
} from "../src/index.ts";
import { createClock } from "./helpers/clock.ts";
import { createFetch, json, testAdapter } from "./helpers/http.ts";

const page = { items: [{ id: "c1" }] };

const failure = async (promise: Promise<unknown>): Promise<OutboundError> => {
  try {
    await promise;
  } catch (error) {
    assert.ok(OutboundError.is(error), String(error));

    return error;
  }

  throw new Error("expected the call to fail");
};

const abortingStore = (
  memory: MemoryRateLimitStore,
  controller: AbortController
): RateLimitStore => ({
  pause: (key, until) => memory.pause(key, until),
  reserve: async (key, windows, now) => {
    const wait = await memory.reserve(key, windows, now);
    controller.abort();

    return wait;
  },
  reserveMany: async (groupKey, reservations, now) => {
    const wait = await memory.reserveMany(groupKey, reservations, now);
    controller.abort();

    return wait;
  },
  usage: (key, windows, now) => memory.usage(key, windows, now),
});

const laneLimits: LimitDeclaration = {
  lanes: { emails: [{ perMs: 1000, requests: 1 }] },
  source: "test",
  windows: [{ perMs: 1000, requests: 10 }],
};

test("aborting while the store reserves the default budget sends nothing", async () => {
  const controller = new AbortController();
  const http = createFetch(() => json(page));

  const outbound = createOutbound({
    adapter: testAdapter(),
    fetch: http.fetch,
    rateLimitStore: abortingStore(new MemoryRateLimitStore(), controller),
  });

  const error = await failure(
    outbound.campaigns.list({ signal: controller.signal })
  );

  assert.equal(error.aborted, true);
  assert.equal(http.requests.length, 0);
});

test("aborting while the store reserves a lane budget sends nothing", async () => {
  const controller = new AbortController();
  const http = createFetch(() => json(page));

  const outbound = createOutbound({
    adapter: testAdapter({ lane: "emails", limits: laneLimits }),
    fetch: http.fetch,
    rateLimitStore: abortingStore(new MemoryRateLimitStore(), controller),
  });

  const error = await failure(
    outbound.campaigns.list({ signal: controller.signal })
  );

  assert.equal(error.aborted, true);
  assert.equal(http.requests.length, 0);
});

test("aborting inside beforeRequest sends nothing", async () => {
  const controller = new AbortController();
  const http = createFetch(() => json(page));

  const plugin: OutboundPlugin = {
    name: "abort-before-request",
    onCall: ({ state }) => {
      state.beforeRequest = () => {
        controller.abort();
      };
    },
  };

  const outbound = createOutbound({
    adapter: testAdapter(),
    fetch: http.fetch,
    plugins: [plugin],
    rateLimitStore: new MemoryRateLimitStore(),
  });

  const error = await failure(
    outbound.campaigns.list({ signal: controller.signal })
  );

  assert.equal(error.aborted, true);
  assert.equal(http.requests.length, 0);
});

test("aborting during a retry wait sends no further request", async () => {
  const controller = new AbortController();
  const clock = createClock();
  const http = createFetch(() => json({}, 500));

  const outbound = createOutbound({
    adapter: testAdapter(),
    fetch: http.fetch,
    hooks: {
      onRetry: () => {
        controller.abort();
      },
    },
    rateLimitStore: new MemoryRateLimitStore(),
    runtime: clock.runtime,
  });

  const error = await failure(
    clock.settle(outbound.campaigns.list({ signal: controller.signal }))
  );

  assert.equal(error.aborted, true);
  assert.equal(http.requests.length, 1);
});
