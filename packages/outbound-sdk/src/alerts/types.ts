import type { OutboundRecord } from "../internal/outbound/operations.ts";

/** An alert a rule reported for one record. */
export interface Alert {
  /** The rule's name. */
  readonly rule: string;
  /** The ref of the campaign, sender or workspace it is about. */
  readonly subject: string;
  /**
   * The subject as a person knows it: the sender's address, or the campaign's
   * name when this instance has read that campaign. `null` when neither is known.
   */
  readonly subjectName?: string | null | undefined;
  readonly message: string;
  /** What was measured. */
  readonly value: number | string | null;
  /** What it was compared with. */
  readonly threshold: number | string | null;
  /**
   * The day of the data point, `YYYY-MM-DD`, for an alert about a day's
   * counts. With `dedupe`, the same rule and subject on another day is a new
   * alert. `null` or absent for a record that is not one day's.
   */
  readonly day?: string | null | undefined;
  /**
   * The client the subject belongs to, as the `clients` plugin assigns it,
   * `unassigned` included. Absent when no client is known, including when it cannot be looked up.
   */
  readonly client?: string | undefined;
  /** Present only on a resolved event; firing alerts have no event field. */
  readonly event?: "resolved" | undefined;
}

/** State that an alert dedupe store may persist for the new opt-in features. */
export type AlertDedupeState =
  | {
      readonly kind: "alert";
      /** The last successfully delivered alert for this key. */
      readonly alert: Alert;
      /** Whether the alert was delivered; false represents a snooze set before delivery. */
      readonly delivered: boolean;
      /** Epoch milliseconds of a successful notification, when known. */
      readonly notifiedAt?: number | undefined;
      /** The source record index this alert belongs to, when known. */
      readonly sourceKey?: string | undefined;
      /** Epoch milliseconds until which this key is snoozed. */
      readonly snoozedUntil?: number | undefined;
    }
  | {
      readonly kind: "source";
      /** Successfully delivered alerts still active for one observed rule/record. */
      readonly active: readonly {
        readonly key: string;
        readonly alert: Alert;
      }[];
    };

/**
 * Remembers which alerts were already notified, by a key per alert. Supply
 * your own to remember across runs; the SDK stores nothing itself. A key is
 * added only after `notify` resolves (at least once), so an alert whose
 * notifier failed is sent again.
 */
export interface AlertDedupe {
  readonly has: (key: string) => boolean | Promise<boolean>;
  readonly add: (key: string) => void | Promise<void>;
  /** Optional state read used by TTL, snooze, reset and resolved alerts. */
  readonly get?:
    | ((
        key: string
      ) => AlertDedupeState | undefined | Promise<AlertDedupeState | undefined>)
    | undefined;
  /** Optional state write used by TTL, snooze, reset and resolved alerts. */
  readonly set?:
    | ((key: string, state: AlertDedupeState) => void | Promise<void>)
    | undefined;
  /**
   * Optional removal used by reset and resolved alerts. It must also remove a
   * matching key previously added with `add`.
   */
  readonly delete?: ((key: string) => void | Promise<void>) | undefined;
}

export interface AlertRule {
  readonly name: string;
  /** Returns an alert when the record breaks the rule, otherwise `null`. */
  readonly check: (record: OutboundRecord) => Alert | null;
  /**
   * The rule is about a state, such as a sender's status: with `dedupe`, a
   * new `value` for the same subject is a new alert (paused, then error).
   */
  readonly state?: boolean | undefined;
}

export interface AlertsOptions {
  readonly rules: readonly AlertRule[];
  readonly notify: (alerts: readonly Alert[]) => void | Promise<void>;
  /**
   * Notify once per distinct alert. With a stateful dedupe store, the same
   * alert can fire again after this many seconds from a successful notify.
   */
  readonly ttl?: number | undefined;
  /** The clock, in epoch milliseconds. */
  readonly now?: (() => number) | undefined;
  /** Send resolved alerts for previously delivered keys when their rule clears. */
  readonly resolved?: boolean | undefined;
  /**
   * Notify once per distinct alert: its rule, its subject, the day of its
   * data point when it has one, and its value for a state rule
   * (`no-sends|<campaign ref>|2026-11-10`, `sender-not-active|<sender ref>|paused`).
   * Without it, every read that shows the condition notifies again.
   */
  readonly dedupe?: AlertDedupe | undefined;
}

export interface AlertsExtension {
  readonly alerts: {
    /** Checks records against the rules without notifying. */
    readonly evaluate: (records: readonly OutboundRecord[]) => Alert[];
    /**
     * Resolves when every `notify` started so far has settled, including its
     * dedupe check and the storing of its keys. Never rejects.
     */
    readonly flush: () => Promise<void>;
    /** Snoozes this alert for `seconds`, then allows it to fire again. */
    readonly snooze: (alert: Alert, seconds: number) => Promise<void>;
    /** Clears this alert's dedupe and snooze state. */
    readonly reset: (alert: Alert) => Promise<void>;
  };
}

export interface RateRuleOptions {
  /** Ignore rows with fewer sends than this, where a rate is noise. Defaults to 50. */
  readonly minSent?: number | undefined;
}
