// OUT-237: cache, failover and sync stores are keyed by the credential and by
// what the plugins in the instance change in an answer.

import assert from "node:assert/strict";
import { test } from "node:test";

import { cache, memoryCacheStore } from "../src/cache/index.ts";
import { failover } from "../src/failover/index.ts";
import { createOutbound, MemoryRateLimitStore } from "../src/index.ts";
import type { OutboundPlugin } from "../src/index.ts";
import { insights } from "../src/insights/index.ts";
import { instantly } from "../src/instantly/index.ts";
import { memory } from "../src/memory/index.ts";
import { redact } from "../src/redact/index.ts";
import { memoryCheckpointStore, sync } from "../src/sync/index.ts";
import type { Checkpoint, CheckpointStore } from "../src/sync/index.ts";
import { createClock } from "./helpers/clock.ts";
import { fixture } from "./helpers/fixtures.ts";
import { createFetch, json, testAdapter } from "./helpers/http.ts";
import type { Handler } from "./helpers/http.ts";

const systemNow = () => Date.now();

const KEY_A = "sk_client_a_000000000000000001";
const KEY_B = "sk_client_b_000000000000000002";

// Each client's account answers with its own campaigns, whatever the label.
const accountOf =
  (name: string): Handler =>
  () =>
    json({ items: [{ id: "c1", name }] });

const instance = <const Plugins extends readonly OutboundPlugin[]>(
  key: string,
  handler: Handler,
  plugins: Plugins
) => {
  const clock = createClock();
  const http = createFetch(handler);

  const outbound = createOutbound({
    adapter: testAdapter({ key }),
    fetch: http.fetch,
    plugins,
    rateLimitStore: new MemoryRateLimitStore(),
    runtime: clock.runtime,
    share: 1,
  });

  return { clock, http, outbound };
};

const names = async (one: {
  readonly clock: ReturnType<typeof createClock>;
  readonly outbound: ReturnType<typeof instance>["outbound"];
}): Promise<readonly string[]> =>
  (await one.clock.settle(one.outbound.campaigns.list())).items.map(
    (each) => each.name
  );

test("two credentials with the default label do not share a cache", async () => {
  const store = memoryCacheStore();

  const a = instance(KEY_A, accountOf("Client A"), [
    cache({ store, ttl: 600 }),
  ]);

  const b = instance(KEY_B, accountOf("Client B"), [
    cache({ store, ttl: 600 }),
  ]);

  assert.deepEqual(await names(a), ["Client A"]);
  assert.deepEqual(await names(b), ["Client B"]);
  assert.equal(b.http.requests.length, 1, "B asked its own vendor");
});

test("the same credential still shares a cache across instances", async () => {
  const store = memoryCacheStore();

  const first = instance(KEY_A, accountOf("Client A"), [
    cache({ store, ttl: 600 }),
  ]);

  const second = instance(KEY_A, accountOf("Client A"), [
    cache({ store, ttl: 600 }),
  ]);

  await names(first);
  assert.deepEqual(await names(second), ["Client A"]);
  assert.equal(second.http.requests.length, 0, "served from the shared entry");
});

test("failover never serves another credential's saved answer", async () => {
  const store = memoryCacheStore();
  const a = instance(KEY_A, accountOf("Client A"), [failover({ store })]);
  await names(a);

  const b = instance(KEY_B, down, [failover({ store })]);

  await assert.rejects(names(b));
});

test("failover still serves the same credential's saved answer", async () => {
  const store = memoryCacheStore();
  const up = instance(KEY_A, accountOf("Client A"), [failover({ store })]);
  await names(up);

  const again = instance(KEY_A, down, [failover({ store })]);

  assert.deepEqual(await names(again), ["Client A"]);
});

const down: Handler = () => json({ error: "down" }, 503);

interface Seen {
  readonly gets: {
    readonly key: string;
    readonly found: Checkpoint | undefined;
  }[];
  readonly sets: { readonly key: string; readonly checkpoint: Checkpoint }[];
}

// A checkpoint store that records what the sync plugin asked of it.
const recording = (
  inner: CheckpointStore
): CheckpointStore & { seen: Seen } => {
  const seen: Seen = { gets: [], sets: [] };

  return {
    delete: (key) => inner.delete(key),
    get: async (key) => {
      const found = await inner.get(key);
      seen.gets.push({ found, key });

      return found;
    },
    seen,
    set: (key, checkpoint) => {
      seen.sets.push({ checkpoint, key });

      return inner.set(key, checkpoint);
    },
  };
};

const syncOf = (key: string, checkpoints: CheckpointStore) =>
  instance(key, accountOf("any"), [sync({ checkpoints })]);

const runSync = async (one: ReturnType<typeof syncOf>): Promise<void> => {
  await one.clock.settle(
    one.outbound.sync.run("campaigns", {
      onPage: () => {
        // Only the checkpoint matters here.
      },
    })
  );
};

// The key earlier versions wrote for testvendor, default, campaigns: the first 32 hex of its SHA-256.
const legacyKey = "outbound-sync:0c3209d849f8280f3d0b898d60daa549";
const SINCE = "2026-10-01T00:00:00.000Z";

test("two credentials with the default label keep separate sync checkpoints", async () => {
  const inner = memoryCheckpointStore();
  const first = recording(inner);
  const second = recording(inner);
  await runSync(syncOf(KEY_A, first));
  await runSync(syncOf(KEY_B, second));

  const [own] = second.seen.gets;
  const [theirs] = first.seen.sets;

  assert.equal(own?.found, undefined, "B did not resume A's checkpoint");
  assert.notEqual(own?.key, theirs?.key);
  assert.notEqual(own?.key, legacyKey);
});

test("a credential's checkpoint is found again by the same credential", async () => {
  const inner = memoryCheckpointStore();
  await runSync(syncOf(KEY_A, inner));
  const again = recording(inner);
  await runSync(syncOf(KEY_A, again));

  assert.notEqual(again.seen.gets[0]?.found?.since, undefined);
});

test("a checkpoint saved under the old key moves to the credential's key on its first read", async () => {
  const inner = memoryCheckpointStore();
  await inner.set(legacyKey, { since: SINCE });
  const one = recording(inner);
  await runSync(syncOf(KEY_A, one));

  const [moved] = one.seen.sets;
  assert.notEqual(moved?.key, legacyKey);
  assert.equal(moved?.checkpoint.since, SINCE, "the saved sync carries on");
  assert.equal(await inner.get(legacyKey), undefined, "the old key is removed");
});

test("the second credential does not inherit a checkpoint the first one claimed", async () => {
  const inner = memoryCheckpointStore();
  await inner.set(legacyKey, { since: SINCE });
  await runSync(syncOf(KEY_A, inner));
  const two = recording(inner);
  await runSync(syncOf(KEY_B, two));

  assert.equal(two.seen.gets[0]?.found, undefined);
});

test("reset clears the old key too, so a reset sync does not come back", async () => {
  const inner = memoryCheckpointStore();
  await inner.set(legacyKey, { since: SINCE });
  await syncOf(KEY_A, inner).outbound.sync.reset("campaigns");

  assert.equal(await inner.get(legacyKey), undefined);
  const after = recording(inner);
  await runSync(syncOf(KEY_A, after));
  assert.equal(after.seen.gets[0]?.found, undefined);
});

const leads = {
  campaigns: [{ id: "c1" }],
  leads: [
    {
      campaignId: "c1",
      email: "alice@client-a.example",
      firstName: "Alice",
      id: "l1",
    },
  ],
};

test("an instance that masks never takes an unmasked entry from a shared cache", async () => {
  const store = memoryCacheStore();

  const plain = createOutbound({
    adapter: memory({ data: leads, workspaceId: "w" }),
    plugins: [cache({ store, ttl: 600 })],
  });

  const masked = createOutbound({
    adapter: memory({ data: leads, workspaceId: "w" }),
    plugins: [cache({ store, ttl: 600 }), redact()],
  });

  await plain.leads.list();
  const [lead] = (await masked.leads.list()).items;

  assert.notEqual(lead?.email, "alice@client-a.example");
  assert.notEqual(lead?.firstName, "Alice");
});

test("instances with different redact settings do not share cache entries", async () => {
  const store = memoryCacheStore();
  const key = "k".repeat(40);

  const wide = createOutbound({
    adapter: memory({ data: leads, workspaceId: "w" }),
    plugins: [cache({ store, ttl: 600 }), redact({ key })],
  });

  const narrow = createOutbound({
    adapter: memory({ data: leads, workspaceId: "w" }),
    plugins: [cache({ store, ttl: 600 }), redact({ fields: ["email"], key })],
  });

  await wide.leads.list();
  const [lead] = (await narrow.leads.list()).items;

  assert.equal(lead?.firstName, "Alice", "narrow masks only the email");
});

test("an insight answered from the cache says how old its oldest read is", (context) => {
  // The insight dates its run by the system clock, as the reads do in use.
  context.mock.timers.enable({
    apis: ["Date"],
    now: Date.parse("2026-11-14T12:00:00.000Z"),
  });

  const outbound = createOutbound({
    adapter: memory({
      data: {
        campaigns: [
          { id: "c1", name: "One" },
          { id: "c2", name: "Two" },
        ],
        stats: [
          {
            campaignId: "c1",
            counts: { replied: 5, sent: 100 },
            date: "2026-11-01",
          },
          {
            campaignId: "c2",
            counts: { replied: 1, sent: 200 },
            date: "2026-11-01",
          },
        ],
      },
    }),
    plugins: [insights(), cache({ now: systemNow, ttl: 86_400 })],
    runtime: { now: systemNow },
  });

  return (async () => {
    const first = await outbound.insights.campaignRanking({});
    assert.equal(
      first.meta.oldestFetchedAt,
      undefined,
      "fresh reads need no age"
    );

    const firstAt = new Date(systemNow()).toISOString();
    context.mock.timers.tick(23 * 3_600_000);
    const later = await outbound.insights.campaignRanking({});

    assert.equal(later.meta.oldestFetchedAt, firstAt);

    assert.equal(
      later.meta.notes.some((note) => note.includes("23 hours")),
      true
    );
  })();
});

// The key earlier versions wrote for instantly, default, campaigns.
const LEGACY_INSTANTLY = "c6e9a5c29f01be5910d606809acecaa1";

// One admin key reaches several client workspaces through `asWorkspace`.
const asWorkspace = <const Plugins extends readonly OutboundPlugin[]>(
  target: string | undefined,
  plugins: Plugins
) => {
  const clock = createClock();

  const http = createFetch((request) =>
    new URL(request.url).pathname.endsWith("/campaigns")
      ? json({
          items: [
            {
              ...(fixture("instantly", "getCampaign.json") as object),
              name: request.headers["x-as-workspace"] ?? "admin",
            },
          ],
        })
      : json({ items: [] })
  );

  const outbound = createOutbound({
    adapter: instantly({ apiKey: KEY_A, asWorkspace: target }),
    fetch: http.fetch,
    plugins,
    rateLimitStore: new MemoryRateLimitStore(),
    runtime: clock.runtime,
    share: 1,
  });

  return { clock, http, outbound };
};

test("one key acting as two sub workspaces does not share cache entries", async () => {
  const store = memoryCacheStore();
  const one = asWorkspace("ws_one", [cache({ store, ttl: 600 })]);
  const two = asWorkspace("ws_two", [cache({ store, ttl: 600 })]);
  const again = asWorkspace("ws_one", [cache({ store, ttl: 600 })]);

  assert.deepEqual(await names(one), ["ws_one"]);
  assert.deepEqual(await names(two), ["ws_two"]);
  assert.deepEqual(await names(again), ["ws_one"]);
  assert.equal(again.http.requests.length, 0, "the same target still shares");
  assert.notEqual(one.outbound.credential, two.outbound.credential);
});

test("one key acting as two sub workspaces keeps separate sync checkpoints, and old checkpoints still move", async () => {
  const inner = memoryCheckpointStore();
  const plugin = [sync({ checkpoints: inner })] as const;
  const one = asWorkspace("ws_one", plugin);
  const two = asWorkspace("ws_two", plugin);

  const key = (outbound: { credential: string | undefined }) =>
    `outbound-sync:${LEGACY_INSTANTLY}:${outbound.credential}`;

  await inner.set(`outbound-sync:${LEGACY_INSTANTLY}`, { since: SINCE });

  const sink = {
    onPage: () => {
      // Only the checkpoint matters here.
    },
  };

  await one.clock.settle(one.outbound.sync.run("campaigns", sink));
  assert.notEqual(await inner.get(key(one.outbound)), undefined);
  assert.equal(await inner.get(`outbound-sync:${LEGACY_INSTANTLY}`), undefined);

  const before = await inner.get(key(two.outbound));
  assert.equal(before, undefined, "the other target did not inherit it");
});
