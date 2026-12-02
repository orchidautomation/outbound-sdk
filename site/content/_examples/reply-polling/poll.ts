import { createOutbound, fullJitterBackoff, OutboundError } from "outbound-sdk";
import type { Adapter, Reply } from "outbound-sdk";
import { alerts } from "outbound-sdk/alerts";
import type { Alert, AlertRule } from "outbound-sdk/alerts";
import { sync } from "outbound-sdk/sync";

import type { PollStore } from "./store.ts";

// One alert for every reply. Return `null` for the ones nobody needs to see.
const everyReply: AlertRule = {
  check: (record) =>
    "direction" in record && record.direction === "in" && "category" in record
      ? {
          message: `${record.leadEmail ?? record.ref} replied`,
          rule: "new-reply",
          subject: record.ref,
          threshold: null,
          value: record.category,
        }
      : null,
  name: "new-reply",
};

export interface PollOptions {
  readonly adapter: Adapter;
  readonly store: PollStore;
  /** Your side: post to a channel, open a ticket. Throw if it did not arrive. */
  readonly send: (alert: Alert) => Promise<void>;
  /** The wait between rounds. */
  readonly sleep: (ms: number) => Promise<void>;
  readonly everyMs?: number;
  /** Stop after this many rounds. Without it the loop does not end. */
  readonly rounds?: number;
  /** Told of each failure the loop will retry. Throw from it to give up. */
  readonly onError?: (error: Error) => void;
  /** The clock the checkpoint is dated with, and the jitter, for tests. */
  readonly now?: () => number;
  readonly random?: () => number;
}

export const pollReplies = async (options: PollOptions): Promise<void> => {
  const { everyMs = 60_000, random = Math.random, store } = options;

  const outbound = createOutbound({
    adapter: options.adapter,
    plugins: [
      sync({
        checkpoints: store.checkpoints,
        now: options.now,
        // How far back each round looks again. See "Limits".
        overlapMinutes: 15,
      }),
      // `notify` is fire-and-forget: it cannot hold the checkpoint back, so a
      // reply could be lost there. It does nothing; `onPage` does the sending.
      alerts({ notify: () => Promise.resolve(), rules: [everyReply] }),
    ],
  });

  // The checkpoint moves only after this resolves.
  const onPage = async (page: readonly Reply[]): Promise<void> => {
    for (const alert of outbound.alerts.evaluate(page)) {
      if (!(await store.handled.has(alert.subject))) {
        await options.send(alert);
        // Recorded after the send: a crash in between sends it twice, never
        // zero times.
        await store.handled.add(alert.subject);
      }
    }
  };

  let failures = 0;

  for (let round = 1; round <= (options.rounds ?? Infinity); round += 1) {
    let asked = 0;

    try {
      await outbound.sync.run<Reply>("replies", { onPage });
      failures = 0;
    } catch (error) {
      // A rejected key or an unsupported call fails the same way every time.
      if (OutboundError.is(error) && error.permanent) {
        throw error;
      }

      options.onError?.(
        error instanceof Error ? error : new Error(String(error))
      );
      failures += 1;
      asked = OutboundError.is(error) ? (error.retryAfterMs ?? 0) : 0;
    }

    if (round !== options.rounds) {
      // After a failure: the usual wait plus a growing, random one, and
      // never sooner than the vendor asked.
      const extra = failures === 0 ? 0 : fullJitterBackoff(failures, random());

      await options.sleep(Math.max(everyMs + extra, asked));
    }
  }
};
