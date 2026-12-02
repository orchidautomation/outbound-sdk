import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import type { Alert } from "outbound-sdk/alerts";
import { memory } from "outbound-sdk/memory";

import { pollReplies } from "./poll.ts";
import { later, seed } from "./seed.ts";
import { fileStore } from "./store.ts";

const dir = mkdtempSync(path.join(tmpdir(), "reply-polling-"));
const file = path.join(dir, "poller.json");

const send = (alert: Alert): Promise<void> => {
  console.log(`  sent: ${alert.subject}`);

  return Promise.resolve();
};

const sleep = (ms: number): Promise<void> => {
  console.log(`  waiting ${ms / 1000}s`);

  return Promise.resolve();
};

// Two replies a page, so five replies are three pages.
const account = (data: typeof seed) =>
  memory({ data, pageSize: 2, workspaceId: "acme" });

// Process 1 sends reply_4 and dies before it can record that it did.
const store = fileStore(file);

console.log("process 1:");

try {
  await pollReplies({
    adapter: account(seed),
    onError: (error) => {
      // Stands for the process being killed: the loop does not go on.
      throw error;
    },
    send,
    sleep,
    store: {
      ...store,
      handled: {
        ...store.handled,
        add: (ref) => {
          if (ref.endsWith("reply_4")) {
            throw new Error("process killed");
          }

          return store.handled.add(ref);
        },
      },
    },
  });
} catch (error) {
  console.log(`  ${String(error)}`);
}

// Process 2 starts from the file alone. reply_6 arrived in between.
console.log("process 2:");

await pollReplies({
  adapter: account(later),
  rounds: 2,
  send,
  sleep,
  store: fileStore(file),
});

rmSync(dir, { recursive: true });
