// One budget per credential. A request must fit every declared window, the
// lane's own windows when it has one, and the concurrency cap. After a 429
// the lane pauses and the rate halves, then climbs back slowly.

import { OutboundError } from "../errors.ts";
import { fire } from "../hooks.ts";
import type { OutboundHooks } from "../hooks.ts";
import { DEFAULT_CONCURRENCY, scaleWindow } from "../limits.ts";
import type { LimitDeclaration, RateWindow } from "../limits.ts";
import type { RateLimitStore } from "./rate-store.ts";
import { abortedError, sleep, throwIfAborted } from "./runtime.ts";
import type { Runtime } from "./runtime.ts";

export const DEFAULT_LANE = "default";

const MIN_FACTOR = 0.1;
const RECOVERY_STEP = 0.05;
const MIN_VENDOR_PAUSE_MS = 1000;

export interface AcquireOptions {
  readonly lane: string;
  readonly runtime: Runtime;
  readonly hooks: OutboundHooks;
  readonly signal?: AbortSignal | undefined;
  /** An epoch in milliseconds after which waiting is pointless. */
  readonly deadlineAt?: number | undefined;
}

export interface BudgetWindowUsage {
  readonly lane: string;
  /** Requests allowed in the window after `share` and any slowdown. */
  readonly requests: number;
  readonly perMs: number;
  readonly used: number;
}

export interface BudgetOptions {
  readonly key: string;
  readonly provider: string;
  readonly limits: LimitDeclaration;
  readonly share: number;
  readonly store: RateLimitStore;
}

export class Budget {
  readonly #options: BudgetOptions;
  readonly #waiting: (() => void)[] = [];
  /** Per lane, until when the vendor's last 429 asked it to wait. */
  readonly #vendorPausedUntil = new Map<string, number>();
  #inFlight = 0;
  /** Drops to slow down after a 429, then recovers toward 1. */
  #factor = 1;
  /** The first read of the store's saved factor, or a retry after it failed. */
  #factorRead: Promise<void> | undefined;

  constructor(options: BudgetOptions) {
    this.#options = options;
  }

  /** The vendor's published windows for `lane`. */
  declared(lane: string): readonly RateWindow[] {
    const { limits } = this.#options;

    return lane === DEFAULT_LANE
      ? limits.windows
      : (limits.lanes?.[lane] ?? []);
  }

  /** The windows a request on `lane` must fit, after `share` and any slowdown. */
  windows(lane: string): readonly RateWindow[] {
    const { share } = this.#options;

    return this.declared(lane).map((window) =>
      scaleWindow(window, share * this.#factor)
    );
  }

  /**
   * Takes up the factor another process saved, the first time this budget
   * acquires, so a new invocation starts slowed down after another's 429.
   */
  async #readFactor(): Promise<void> {
    const { key, store } = this.#options;
    const saved = await store.readFactor?.(key);

    if (
      saved !== undefined &&
      Number.isFinite(saved) &&
      saved >= MIN_FACTOR &&
      saved <= 1
    ) {
      this.#factor = saved;
    }
  }

  /** Reads the saved factor once; a failed read is retried by the next call. */
  async #ensureFactorRead(): Promise<void> {
    if (this.#factorRead === undefined) {
      const read = this.#readFactor();
      this.#factorRead = read;

      try {
        await read;
      } catch (error) {
        if (this.#factorRead === read) {
          this.#factorRead = undefined;
        }

        throw error;
      }

      return;
    }

    await this.#factorRead;
  }

  /** Moves the factor, and saves it where the store shares it. */
  async #setFactor(factor: number): Promise<void> {
    if (factor === this.#factor) {
      return;
    }

    this.#factor = factor;
    await this.#options.store.writeFactor?.(this.#options.key, factor);
  }

  #storeKey(lane: string): string {
    return lane === DEFAULT_LANE
      ? this.#options.key
      : `${this.#options.key}#${lane}`;
  }

  async #reserve(lane: string, now: number): Promise<number> {
    const { store } = this.#options;

    if (lane !== DEFAULT_LANE) {
      if (store.reserveMany !== undefined) {
        return await store.reserveMany(
          this.#options.key,
          [
            { key: this.#storeKey(lane), windows: this.windows(lane) },
            {
              key: this.#options.key,
              windows: this.windows(DEFAULT_LANE),
            },
          ],
          now
        );
      }

      const laneWait = await store.reserve(
        this.#storeKey(lane),
        this.windows(lane),
        now
      );

      if (laneWait > 0) {
        return laneWait;
      }
    }

    return await store.reserve(
      this.#options.key,
      this.windows(DEFAULT_LANE),
      now
    );
  }

  async #enter(options: AcquireOptions): Promise<void> {
    const cap = this.#options.limits.concurrency ?? DEFAULT_CONCURRENCY;

    if (this.#inFlight < cap) {
      this.#inFlight += 1;

      return;
    }

    // oxlint-disable-next-line promise/avoid-new -- a queue slot is resolved by release().
    await new Promise<void>((resolve, reject) => {
      const onAbort = (): void => {
        const index = this.#waiting.indexOf(enter);

        if (index !== -1) {
          this.#waiting.splice(index, 1);
        }

        reject(abortedError(this.#options.provider));
      };

      const enter = (): void => {
        options.signal?.removeEventListener("abort", onAbort);
        resolve();
      };

      this.#waiting.push(enter);
      options.signal?.addEventListener("abort", onAbort, { once: true });
    });
  }

  /**
   * Waits for a concurrency slot and for room in every window. Returns how
   * long it waited. The caller must call `release()` afterwards.
   */
  async acquire(options: AcquireOptions): Promise<number> {
    const { provider } = this.#options;
    const { deadlineAt, hooks, lane, runtime, signal } = options;

    throwIfAborted(provider, signal);

    await this.#enter(options);
    let waited = 0;

    try {
      throwIfAborted(provider, signal);
      await this.#ensureFactorRead();

      for (;;) {
        throwIfAborted(provider, signal);
        const now = runtime.now();
        // oxlint-disable-next-line no-await-in-loop -- each wait depends on the previous one.
        const waitMs = await this.#reserve(lane, now);

        throwIfAborted(provider, signal);

        if (waitMs === 0) {
          return waited;
        }

        if (deadlineAt !== undefined && now + waitMs > deadlineAt) {
          throw new OutboundError(
            "RateLimited",
            `${provider} rate budget is full and the deadline would pass before it frees up`,
            {
              limit: "deadline",
              provider,
              retryAfterMs: waitMs,
              timedOut: true,
            }
          );
        }

        fire(hooks.onThrottle, {
          cause:
            now < (this.#vendorPausedUntil.get(lane) ?? 0)
              ? "vendor"
              : "budget",
          declared: this.declared(lane),
          lane,
          provider,
          waitMs,
          windows: this.windows(lane),
        });
        // oxlint-disable-next-line no-await-in-loop -- waiting is the point.
        await sleep(runtime, waitMs, provider, signal);
        waited += waitMs;
      }
    } catch (error) {
      this.release();
      throw error;
    }
  }

  release(): void {
    const resume = this.#waiting.shift();

    if (resume === undefined) {
      this.#inFlight = Math.max(0, this.#inFlight - 1);
    } else {
      resume();
    }
  }

  /**
   * How long to pause a lane after a 429 that names no wait: the spacing of
   * its tightest published window, at least a second. For a limit of 20 a
   * minute that is 3 s, the time one more request takes to fit.
   */
  vendorPauseMs(lane: string): number {
    return Math.max(
      MIN_VENDOR_PAUSE_MS,
      ...this.declared(lane).map((window) =>
        Math.ceil(window.perMs / window.requests)
      )
    );
  }

  /** Called on a 429: pause the lane and halve the rate. */
  async rateLimited(
    lane: string,
    retryAfterMs: number,
    now: number
  ): Promise<void> {
    await this.#setFactor(Math.max(MIN_FACTOR, this.#factor / 2));
    this.#vendorPausedUntil.set(lane, now + retryAfterMs);
    await this.#options.store.pause(this.#storeKey(lane), now + retryAfterMs);
  }

  /** Called when the vendor's headers say the window is spent. */
  async exhausted(resetInMs: number, now: number): Promise<void> {
    await this.#options.store.pause(this.#options.key, now + resetInMs);
  }

  /** Called on a success: climb back toward the declared rate. */
  async succeeded(): Promise<void> {
    await this.#setFactor(Math.min(1, this.#factor + RECOVERY_STEP));
  }

  async usage(now: number): Promise<BudgetWindowUsage[]> {
    const lanes = [
      DEFAULT_LANE,
      ...Object.keys(this.#options.limits.lanes ?? {}),
    ];

    const perLane = await Promise.all(
      lanes.map(async (lane) => {
        const windows = this.windows(lane);

        const used = await this.#options.store.usage(
          this.#storeKey(lane),
          windows,
          now
        );

        return windows.map((window, index) => ({
          lane,
          perMs: window.perMs,
          requests: window.requests,
          used: used[index] ?? 0,
        }));
      })
    );

    return perLane.flat();
  }
}
