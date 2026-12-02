// The store the cache plugin keeps answers in. It lives here so another folder
// can take the same store; outbound-sdk/cache re-exports it.

import type { OperationOutput } from "./outbound/operations.ts";

export interface CacheEntry {
  readonly output: OperationOutput;
  /** When the answer was fetched, as an epoch in milliseconds. */
  readonly storedAt: number;
}

export interface CacheStore {
  readonly get: (key: string) => Promise<CacheEntry | undefined>;
  readonly set: (
    key: string,
    entry: CacheEntry,
    ttlMs: number
  ) => Promise<void>;
  readonly delete: (key: string) => Promise<void>;
}

/** An in-memory store that drops its oldest entry once it is full. */
export const memoryCacheStore = (maxEntries = 500): CacheStore => {
  const entries = new Map<string, CacheEntry>();

  return {
    delete: (key) => {
      entries.delete(key);

      return Promise.resolve();
    },
    get: (key) => Promise.resolve(entries.get(key)),
    set: (key, entry) => {
      entries.delete(key);
      entries.set(key, entry);

      if (entries.size > maxEntries) {
        const [oldest] = entries.keys();

        if (oldest !== undefined) {
          entries.delete(oldest);
        }
      }

      return Promise.resolve();
    },
  };
};
