import { readFileSync, renameSync, writeFileSync } from "node:fs";

import type { AlertDedupe } from "outbound-sdk/alerts";
import type { Checkpoint, CheckpointStore } from "outbound-sdk/sync";

interface Saved {
  checkpoints: Record<string, Checkpoint>;
  handled: string[];
}

export interface PollStore {
  /** Where the sync plugin keeps its place. */
  readonly checkpoints: CheckpointStore;
  /** The refs of the replies already sent on. */
  readonly handled: AlertDedupe;
}

// Both things a poller must remember, in one JSON file, so a new process
// carries on where the last one stopped. For one poller on one machine; use
// your database when the disk does not outlive the process.
export const fileStore = (file: string): PollStore => {
  const read = (): Saved => {
    try {
      // SAFETY: only `write` below creates this file, and it writes a Saved.
      return JSON.parse(readFileSync(file, "utf-8")) as Saved;
    } catch (error) {
      // Only a missing file means "first run". Anything else must not.
      if (
        error instanceof Error &&
        "code" in error &&
        error.code === "ENOENT"
      ) {
        return { checkpoints: {}, handled: [] };
      }

      throw error;
    }
  };

  const write = (change: (saved: Saved) => void): void => {
    const saved = read();
    change(saved);
    // Written beside the file and renamed, so a crash cannot leave half a file.
    writeFileSync(`${file}.tmp`, JSON.stringify(saved));
    renameSync(`${file}.tmp`, file);
  };

  return {
    checkpoints: {
      delete: (key) => {
        write((saved) => {
          saved.checkpoints = Object.fromEntries(
            Object.entries(saved.checkpoints).filter(([each]) => each !== key)
          );
        });

        return Promise.resolve();
      },
      get: (key) => Promise.resolve(read().checkpoints[key]),
      set: (key, checkpoint) => {
        write((saved) => {
          saved.checkpoints[key] = checkpoint;
        });

        return Promise.resolve();
      },
    },
    handled: {
      add: (ref) => {
        write((saved) => {
          saved.handled.push(ref);
        });
      },
      has: (ref) => read().handled.includes(ref),
    },
  };
};
