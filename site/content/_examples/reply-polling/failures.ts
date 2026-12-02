import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { OutboundError } from "outbound-sdk";
import { memory } from "outbound-sdk/memory";

import { pollReplies } from "./poll.ts";
import { seed } from "./seed.ts";
import { fileStore } from "./store.ts";

const dir = mkdtempSync(path.join(tmpdir(), "reply-polling-"));
let down = 3;

const sleep = (ms: number): Promise<void> => {
  console.log(`  waiting ${ms / 1000}s`);

  return Promise.resolve();
};

console.log("your notifier is down for three rounds:");

await pollReplies({
  adapter: memory({ data: seed }),
  onError: (error) => {
    console.log(`  failed: ${String(error)}`);
  },
  // The jitter is fixed here so the output is the same on every run.
  random: () => 0.5,
  rounds: 4,
  send: (alert) => {
    if (down > 0) {
      down -= 1;

      return Promise.reject(new Error("notifier is down"));
    }

    console.log(`  sent: ${alert.subject}`);

    return Promise.resolve();
  },
  sleep,
  store: fileStore(path.join(dir, "a.json")),
});

console.log("an adapter that cannot list replies:");

try {
  await pollReplies({
    adapter: memory({ capabilities: { "replies.list": false }, data: seed }),
    send: () => Promise.resolve(),
    sleep,
    store: fileStore(path.join(dir, "b.json")),
  });
} catch (error) {
  if (OutboundError.is(error)) {
    console.log(`  stopped: ${error.code}`);
  }
}

rmSync(dir, { recursive: true });
