import type { AlertDedupe, AlertDedupeState } from "./types.ts";

/** Whether a caller-owned dedupe store can persist the new alert state. */
export const hasAlertState = (
  dedupe: AlertDedupe | undefined
): dedupe is AlertDedupe &
  Required<Pick<AlertDedupe, "get" | "set" | "delete">> =>
  dedupe?.get !== undefined &&
  dedupe.set !== undefined &&
  dedupe.delete !== undefined;

/** Remembers notified alerts and feature state in this process's memory. */
export const memoryAlertDedupe = (): AlertDedupe => {
  const keys = new Set<string>();
  const states = new Map<string, AlertDedupeState>();

  return {
    add: (key) => {
      keys.add(key);
    },
    delete: (key) => {
      keys.delete(key);
      states.delete(key);
    },
    get: (key) => states.get(key),
    has: (key) => keys.has(key),
    set: (key, state) => {
      states.set(key, state);
    },
  };
};
