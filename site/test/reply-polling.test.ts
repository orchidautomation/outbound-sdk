// The reply polling guide promises that a restart loses no reply. This holds
// the sample to that, with the clock and the waits injected.

import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";

// Resolves `outbound-sdk` to this repository's source and refuses the network.
// @ts-expect-error -- the loader is plain JavaScript with no types.
await import("../../scripts/examples-loader.mjs");

const { OutboundError } = await import("outbound-sdk");
const { memory } = await import("outbound-sdk/memory");

const { pollReplies } =
  await import("../content/_examples/reply-polling/poll.ts");

const { fileStore } =
  await import("../content/_examples/reply-polling/store.ts");

const { LATE, REPLIES, seed } =
  await import("../content/_examples/reply-polling/seed.ts");

const dir = mkdtempSync(path.join(tmpdir(), "reply-polling-test-"));

after(() => {
  rmSync(dir, { recursive: true });
});

const START = Date.parse("2026-11-14T12:00:00Z");
const ALL = ["reply_1", "reply_2", "reply_3", "reply_4", "reply_5", "reply_6"];

const account = (messages: typeof REPLIES) =>
  memory({ data: { messages }, pageSize: 2, workspaceId: "acme" });

const idOf = (ref: string): string => ref.split(":").at(-1) ?? "";
const noSleep = (): Promise<void> => Promise.resolve();

// The vendor lists the reply that arrived during the outage either after the
// stored cursor (oldest first) or before it (newest first).
for (const [order, afterRestart] of [
  ["after the cursor", [...REPLIES, LATE]],
  ["before the cursor", [LATE, ...REPLIES]],
] as const) {
  test(`a restart mid-loop delivers every reply, a new one listed ${order}`, async () => {
    const file = path.join(dir, `${order}.json`);
    const sent: string[] = [];

    const send = (alert: { subject: string }): Promise<void> => {
      sent.push(idOf(alert.subject));

      return Promise.resolve();
    };

    const store = fileStore(file);

    await assert.rejects(
      pollReplies({
        adapter: account(REPLIES),
        now: () => START,
        onError: (error) => {
          throw error;
        },
        send,
        sleep: noSleep,
        store: {
          ...store,
          handled: {
            ...store.handled,
            add: (ref) => {
              if (idOf(ref) === "reply_4") {
                throw new Error("killed");
              }

              return store.handled.add(ref);
            },
          },
        },
      }),
      /killed/u
    );
    assert.deepEqual(sent, ["reply_1", "reply_2", "reply_3", "reply_4"]);

    // Ten minutes on, a new process with nothing but the file.
    await pollReplies({
      adapter: account(afterRestart),
      now: () => START + 600_000,
      rounds: 2,
      send,
      sleep: noSleep,
      store: fileStore(file),
    });

    assert.deepEqual([...new Set(sent)].toSorted(), ALL);
    // Only the reply that was sent but not recorded comes twice.
    assert.deepEqual(
      sent.filter((id, at) => sent.indexOf(id) !== at),
      ["reply_4"]
    );
  });
}

test("a rate limit waits as long as the vendor asked, then delivers", async () => {
  const adapter = memory({ data: seed });
  const { listReplies } = adapter;
  assert.ok(listReplies);
  let limited = true;
  const waits: number[] = [];
  const sent: string[] = [];

  await pollReplies({
    adapter: {
      ...adapter,
      listReplies: (...args) => {
        if (limited) {
          limited = false;
          throw new OutboundError("RateLimited", "slow down", {
            retryAfterMs: 300_000,
            status: 429,
          });
        }

        return listReplies(...args);
      },
    },
    rounds: 3,
    send: (alert) => {
      sent.push(idOf(alert.subject));

      return Promise.resolve();
    },
    sleep: (ms) => {
      waits.push(ms);

      return Promise.resolve();
    },
    store: fileStore(path.join(dir, "limited.json")),
  });

  assert.deepEqual(waits, [300_000, 60_000]);
  assert.deepEqual(sent, ALL.slice(0, 5));
});

test("failures back off further each time and never below the interval", async () => {
  const waits: number[] = [];

  await pollReplies({
    adapter: memory({ data: seed }),
    everyMs: 60_000,
    random: () => 0.5,
    rounds: 4,
    send: () => Promise.reject(new Error("notifier is down")),
    sleep: (ms) => {
      waits.push(ms);

      return Promise.resolve();
    },
    store: fileStore(path.join(dir, "down.json")),
  });

  // Half of 1s, 2s and 4s of jitter, on top of the minute.
  assert.deepEqual(waits, [60_500, 61_000, 62_000]);
});

test("an unsupported listing stops the loop without waiting", async () => {
  const waits: number[] = [];

  await assert.rejects(
    pollReplies({
      adapter: memory({ capabilities: { "replies.list": false }, data: seed }),
      send: () => Promise.resolve(),
      sleep: (ms) => {
        waits.push(ms);

        return Promise.resolve();
      },
      store: fileStore(path.join(dir, "unsupported.json")),
    }),
    { code: "Unsupported" }
  );
  assert.deepEqual(waits, []);
});

test("a damaged store file is reported, never read as a first run", async () => {
  const file = path.join(dir, "damaged.json");
  writeFileSync(file, "{");
  const errors: Error[] = [];
  const sent: string[] = [];

  await pollReplies({
    adapter: memory({ data: seed }),
    onError: (error) => {
      errors.push(error);
    },
    rounds: 1,
    send: (alert) => {
      sent.push(alert.subject);

      return Promise.resolve();
    },
    sleep: noSleep,
    store: fileStore(file),
  });

  assert.equal(errors.length, 1);
  assert.deepEqual(sent, []);
});
