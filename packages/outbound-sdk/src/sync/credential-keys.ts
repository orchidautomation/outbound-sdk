// Sync checkpoints are keyed by credential. A checkpoint an earlier version
// saved sits under the key without it. It is read once, moved to the
// credential's key and removed, so no saved sync starts again from scratch.
// The first credential to read it claims it: that key may have been shared by
// several accounts, and a second account starts fresh rather than resume a
// cursor that was never its own.

import type { CheckpointStore } from "./types.ts";

// `outbound-sync:<32 hex>` is the key earlier versions wrote; the credential's
// fingerprint, sixteen hex characters, is added after it.
const CREDENTIAL_KEY = /^(?<earlier>outbound-sync:[0-9a-f]{32}):[0-9a-f]{16}$/u;

/** The key an earlier version saved this checkpoint under, or `undefined` when the key has no credential. */
export const earlierKey = (key: string): string | undefined =>
  CREDENTIAL_KEY.exec(key)?.groups?.["earlier"];

/** A store that moves an earlier key's checkpoint to the credential's key on first read. */
export const migrating = (store: CheckpointStore): CheckpointStore => ({
  delete: async (key) => {
    const earlier = earlierKey(key);
    await store.delete(key);

    if (earlier !== undefined) {
      await store.delete(earlier);
    }
  },
  get: async (key) => {
    const found = await store.get(key);
    const earlier = earlierKey(key);

    if (found !== undefined || earlier === undefined) {
      return found;
    }

    const saved = await store.get(earlier);

    if (saved !== undefined) {
      await store.set(key, saved);
      await store.delete(earlier);
    }

    return saved;
  },
  set: (key, checkpoint) => store.set(key, checkpoint),
});
