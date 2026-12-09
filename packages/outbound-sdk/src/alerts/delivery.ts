import type { AlertObservation } from "./state.ts";
import { notifyWithState } from "./state.ts";
import type { Alert, AlertDedupe, AlertsOptions } from "./types.ts";

export interface FiredAlert {
  readonly alert: Alert;
  readonly key: string;
  readonly sourceKey: string;
}

export interface DeliveryQueue {
  readonly enqueue: (work: () => Promise<void>) => Promise<void>;
  readonly flush: () => Promise<void>;
  readonly track: (delivery: Promise<void>) => void;
}

const ignore = (): void => {
  // A notifier must never fail the read it reports on.
};

const fresh = async (
  fired: readonly FiredAlert[],
  seen: AlertDedupe
): Promise<FiredAlert[]> => {
  const unseen: FiredAlert[] = [];
  const inThisRead = new Set<string>();

  for (const each of fired) {
    if (!inThisRead.has(each.key)) {
      inThisRead.add(each.key);

      // oxlint-disable-next-line no-await-in-loop -- one key at a time.
      if (!(await seen.has(each.key))) {
        unseen.push(each);
      }
    }
  }

  return unseen;
};

const remember = async (
  due: readonly FiredAlert[],
  seen: AlertDedupe
): Promise<void> => {
  for (const { key } of due) {
    try {
      // oxlint-disable-next-line no-await-in-loop -- one key at a time.
      await seen.add(key);
    } catch {
      ignore();
    }
  }
};

export const createDeliveryQueue = (): DeliveryQueue => {
  let last: Promise<void> = Promise.resolve();
  const pending = new Set<Promise<void>>();

  const track = (delivery: Promise<void>): void => {
    const settled = delivery.catch(ignore);

    pending.add(settled);
    void settled.finally(() => pending.delete(settled));
  };

  const enqueue = (work: () => Promise<void>): Promise<void> => {
    const result = last.then(work);

    last = result.catch(ignore);
    track(result);

    return result;
  };

  const flush = async (): Promise<void> => {
    while (pending.size > 0) {
      // oxlint-disable-next-line no-await-in-loop -- queued work can schedule more work before it settles.
      await Promise.all(pending);
    }
  };

  return { enqueue, flush, track };
};

export const createNotifyRead = (
  options: AlertsOptions,
  statefulDedupe: AlertDedupe | undefined,
  now: () => number,
  queue: DeliveryQueue,
  statefulEnabled: () => boolean
): ((
  fired: readonly FiredAlert[],
  observations: readonly AlertObservation[],
  clears: boolean
) => void) => {
  const notifyAll = (fired: readonly Alert[]): void => {
    queue.track(
      (async () => {
        try {
          await options.notify(fired);
        } catch {
          ignore();
        }
      })()
    );
  };

  const notifyStateful = (
    dedupe: AlertDedupe,
    observations: readonly AlertObservation[],
    clears: boolean
  ): void => {
    void queue.enqueue(async () => {
      try {
        await notifyWithState(
          dedupe,
          observations,
          {
            clears,
            now,
            resolved: options.resolved === true,
            ttl: options.ttl,
          },
          options.notify
        );
      } catch {
        ignore();
      }
    });
  };

  const notifyLegacy = (
    fired: readonly FiredAlert[],
    dedupe: AlertDedupe
  ): void => {
    void queue.enqueue(async () => {
      try {
        const due = await fresh(fired, dedupe);

        if (due.length > 0) {
          await options.notify(due.map((each) => each.alert));
          await remember(due, dedupe);
        }
      } catch {
        ignore();
      }
    });
  };

  return (fired, observations, clears) => {
    if (options.dedupe === undefined) {
      if (fired.length > 0) {
        notifyAll(fired.map((each) => each.alert));
      }

      return;
    }

    if (statefulDedupe !== undefined && statefulEnabled()) {
      if (fired.length > 0 || options.resolved === true) {
        notifyStateful(statefulDedupe, observations, clears);
      }

      return;
    }

    if (fired.length > 0) {
      notifyLegacy(fired, options.dedupe);
    }
  };
};
