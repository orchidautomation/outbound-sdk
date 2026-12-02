import { setTimeout as sleep } from "node:timers/promises";

import { instantly } from "outbound-sdk/instantly";

import { pollReplies } from "./poll.ts";
import { fileStore } from "./store.ts";

export const watch = (apiKey: string): Promise<void> =>
  pollReplies({
    adapter: instantly({ apiKey, workspaceId: "acme" }),
    onError: (error) => {
      console.error(error);
    },
    send: (alert) => {
      // Replace with your channel. Reject if it did not arrive.
      console.log(alert.message);

      return Promise.resolve();
    },
    sleep: (ms) => sleep(ms),
    store: fileStore("reply-poller.json"),
  });
