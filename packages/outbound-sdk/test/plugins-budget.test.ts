import assert from "node:assert/strict";
import { test } from "node:test";

import { budget } from "../src/budget/index.ts";
import {
  createOutbound,
  MemoryRateLimitStore,
  OutboundError,
} from "../src/index.ts";
import { instantly } from "../src/instantly/index.ts";
import { createClock } from "./helpers/clock.ts";
import { createFetch, json, KEY } from "./helpers/http.ts";

const rejection = async (promise: Promise<unknown>): Promise<unknown> => {
  try {
    await promise;

    return undefined;
  } catch (error) {
    return error;
  }
};

test("a run budget counts raw and native requests", async () => {
  const rawClock = createClock();
  const rawHttp = createFetch(() => json({ items: [] }));

  const raw = createOutbound({
    adapter: instantly({ apiKey: KEY }),
    fetch: rawHttp.fetch,
    plugins: [budget({ maxRequests: 2, per: "run" })],
    rateLimitStore: new MemoryRateLimitStore(),
    runtime: rawClock.runtime,
    share: 1,
  });

  await rawClock.settle(raw.raw.get("/campaigns"));
  await rawClock.settle(raw.raw.get("/campaigns"));

  const rawError = await rejection(rawClock.settle(raw.raw.get("/campaigns")));

  assert.ok(OutboundError.is(rawError));
  assert.equal(rawError.code, "RateLimited");
  assert.equal(rawError.limit, "run");
  assert.equal(rawHttp.requests.length, 2);
  assert.equal(raw.requestBudget.used(), 2);

  const nativeClock = createClock();
  const nativeHttp = createFetch(() => json({ items: [] }));

  const native = createOutbound({
    adapter: instantly({ apiKey: KEY }),
    fetch: nativeHttp.fetch,
    plugins: [budget({ maxRequests: 1, per: "run" })],
    rateLimitStore: new MemoryRateLimitStore(),
    runtime: nativeClock.runtime,
    share: 1,
  });

  const nativeName = Object.entries(native.native.catalog).find(
    ([, read]) => /campaign/iu.test(read.path) && !read.path.includes("{")
  )?.[0];

  assert.ok(nativeName, "Instantly declares a catalogued campaign read");

  await nativeClock.settle(native.native.read(nativeName, {}));

  const nativeError = await rejection(
    nativeClock.settle(native.native.read(nativeName, {}))
  );

  assert.ok(OutboundError.is(nativeError));
  assert.equal(nativeError.code, "RateLimited");
  assert.equal(nativeError.limit, "run");
  assert.equal(nativeHttp.requests.length, 1);
  assert.equal(native.requestBudget.used(), 1);
});
