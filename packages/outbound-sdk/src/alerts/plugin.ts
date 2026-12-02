// outbound-sdk/alerts: fixed rules, checked after reads. A rule is plain
// arithmetic on what was just read; no model is involved. When a rule fires,
// your `notify` function is called. It is fire-and-forget: a notifier that
// fails cannot fail the read. `flush()` waits for what is still being sent.

import { z } from "zod";

import type { Campaign, MetricRow, Sender } from "../internal/entities.ts";
import { computeRates } from "../internal/metrics.ts";
import { percentOf } from "../internal/numbers.ts";
import type { OutboundRecord } from "../internal/outbound/operations.ts";
import type {
  OperationInfo,
  OutboundPlugin,
} from "../internal/outbound/plugins.ts";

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

/**
 * Remembers which alerts were already notified, by a key per alert. Supply
 * your own to remember across runs; the SDK stores nothing itself. A key is
 * added only after `notify` resolves (at least once), so an alert whose
 * notifier failed is sent again.
 */
export interface AlertDedupe {
  readonly has: (key: string) => boolean | Promise<boolean>;
  readonly add: (key: string) => void | Promise<void>;
}

/** Remembers notified alerts in this process's memory, for one run or a test. */
export const memoryAlertDedupe = (): AlertDedupe => {
  const keys = new Set<string>();

  return {
    add: (key) => {
      keys.add(key);
    },
    has: (key) => keys.has(key),
  };
};

export interface AlertsOptions {
  readonly rules: readonly AlertRule[];
  readonly notify: (alerts: readonly Alert[]) => void | Promise<void>;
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
     * dedupe check and the storing of its keys. Never rejects. Await it at the
     * end of a scheduled run, or pass it to `waitUntil`, so the process is
     * not stopped with an alert still being sent.
     */
    readonly flush: () => Promise<void>;
  };
}

const isMetricRow = (record: OutboundRecord): record is MetricRow =>
  "scope" in record;

const isSender = (record: OutboundRecord): record is Sender =>
  "kind" in record && "dailyLimit" in record;

const isCampaign = (record: OutboundRecord): record is Campaign =>
  "channel" in record && "tags" in record && "status" in record;

export interface RateRuleOptions {
  /** Ignore rows with fewer sends than this, where a rate is noise. Defaults to 50. */
  readonly minSent?: number | undefined;
}

/** Fires when a row's bounce rate is above `threshold` (0 to 1). */
export const bounceRateAbove = (
  threshold: number,
  options: RateRuleOptions = {}
): AlertRule => ({
  check: (record) => {
    if (!isMetricRow(record) || (record.sent ?? 0) < (options.minSent ?? 50)) {
      return null;
    }

    const { value } = computeRates(record).bounceRate;

    return value !== null && value > threshold
      ? {
          message: `Bounce rate is ${percentOf(value)}, above ${percentOf(threshold)}`,
          day: record.date,
          rule: "bounce-rate-above",
          subject: record.scopeRef,
          threshold,
          value,
        }
      : null;
  },
  name: "bounce-rate-above",
});

/** Fires when a row's reply rate is below `threshold` (0 to 1). */
export const replyRateBelow = (
  threshold: number,
  options: RateRuleOptions = {}
): AlertRule => ({
  check: (record) => {
    if (!isMetricRow(record) || (record.sent ?? 0) < (options.minSent ?? 50)) {
      return null;
    }

    const { value } = computeRates(record).replyRate;

    return value !== null && value < threshold
      ? {
          message: `Reply rate is ${percentOf(value)}, below ${percentOf(threshold)}`,
          day: record.date,
          rule: "reply-rate-below",
          subject: record.scopeRef,
          threshold,
          value,
        }
      : null;
  },
  name: "reply-rate-below",
});

/** Fires for a sender that is paused, disconnected or in error. */
export const senderNotActive = (): AlertRule => ({
  check: (record) =>
    isSender(record) &&
    record.status !== "active" &&
    record.status !== "unknown"
      ? {
          message: `Sender is ${record.status}`,
          rule: "sender-not-active",
          subject: record.ref,
          subjectName: record.address ?? record.name,
          threshold: "active",
          value: record.status,
        }
      : null,
  name: "sender-not-active",
  state: true,
});

/** Fires for a row that reported sends on a day with none: a sender gone quiet. */
export const noSends = (): AlertRule => ({
  check: (record) =>
    isMetricRow(record) && record.date !== null && record.sent === 0
      ? {
          day: record.date,
          message: `Nothing was sent on ${record.date}`,
          rule: "no-sends",
          subject: record.scopeRef,
          threshold: 1,
          value: 0,
        }
      : null,
  name: "no-sends",
});

const tagged = z.object({ client: z.string() });

/** The client `clients()` put on a record, when it has been tagged. */
const taggedClient = (record: OutboundRecord): string | undefined =>
  tagged.safeParse(record).data?.client;

const ignore = (): void => {
  // A notifier must never fail the read it reports on.
};

interface Fired {
  readonly alert: Alert;
  /** What makes it a repeat: `rule|subject`, then the day and a state's value when there are. */
  readonly key: string;
  /** The record the rule fired on. */
  readonly record: OutboundRecord;
}

const withClient = (alert: Alert, client: string | undefined): Alert =>
  client === undefined ? alert : { ...alert, client };

/**
 * Names the client of an alert whose record has not been tagged yet. A lookup
 * that fails leaves the alert with no client, not even one its rule named:
 * alerting never fails the read, and never guesses.
 */
const assignClients = async (
  fired: readonly Fired[],
  clientOf: NonNullable<OperationInfo["clientOf"]>
): Promise<Fired[]> => {
  const assigned: Fired[] = [];

  for (const each of fired) {
    let client = taggedClient(each.record);
    let { alert } = each;

    if (client === undefined) {
      try {
        // oxlint-disable-next-line no-await-in-loop -- a campaign lookup is memoised, so later records reuse it.
        client = await clientOf(each.record);
      } catch {
        const { client: unconfirmed, ...unrouted } = alert;
        alert = unrouted;
      }
    }

    assigned.push({ ...each, alert: withClient(alert, client) });
  }

  return assigned;
};

const keyOf = (alert: Alert, rule: AlertRule): string =>
  [
    alert.rule,
    alert.subject,
    ...(alert.day ? [alert.day] : []),
    ...(rule.state === true ? [String(alert.value)] : []),
  ].join("|");

/**
 * The alerts not notified before. Nothing is marked as notified here: that
 * waits until `notify` has succeeded, so a failed notify is retried.
 */
const fresh = async (
  fired: readonly Fired[],
  seen: AlertDedupe
): Promise<Fired[]> => {
  const unseen: Fired[] = [];
  // The same alert twice in one read is notified once.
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

/** Marks alerts as notified. A store that fails cannot fail the read; the alert is sent again next time. */
const remember = async (
  due: readonly Fired[],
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

/** Runs fixed rules after reads and calls `notify` with what fired. */
export const alerts = (
  options: AlertsOptions
): OutboundPlugin<AlertsExtension> => {
  // The names of the campaigns read so far, so an alert about a campaign's
  // stats can name it without another read.
  const names = new Map<string, string>();

  const fire = (records: readonly OutboundRecord[]): Fired[] => {
    for (const record of records) {
      if (isCampaign(record)) {
        names.set(record.ref, record.name);
      }
    }

    return records.flatMap((record) =>
      options.rules.flatMap((rule) => {
        const alert = rule.check(record);

        return alert === null
          ? []
          : [
              {
                alert: withClient(
                  {
                    ...alert,
                    subjectName:
                      alert.subjectName ?? names.get(alert.subject) ?? null,
                  },
                  taggedClient(record)
                ),
                key: keyOf(alert, rule),
                record,
              },
            ];
      })
    );
  };

  const evaluate = (records: readonly OutboundRecord[]): Alert[] =>
    fire(records).map((each) => each.alert);

  const { dedupe } = options;

  // One at a time, so two reads that finish together cannot both find the
  // same alert unseen.
  let last: Promise<void> = Promise.resolve();

  // Every delivery still running, so `flush` can wait for them.
  const pending = new Set<Promise<void>>();

  const track = (delivery: Promise<void>): void => {
    pending.add(delivery);
    // oxlint-disable-next-line promise/prefer-await-to-then -- forgets the delivery when it settles.
    void delivery.then(() => pending.delete(delivery));
  };

  // At least once: the keys are stored only after `notify` resolves. If it
  // throws, they stay unseen and the next read or run notifies again.
  const notifyFresh = (fired: readonly Fired[], seen: AlertDedupe): void => {
    const before = last;

    const delivery = (async () => {
      await before;

      try {
        const due = await fresh(fired, seen);

        if (due.length > 0) {
          await options.notify(due.map((each) => each.alert));
          await remember(due, seen);
        }
      } catch {
        ignore();
      }
    })();

    last = delivery;
    track(delivery);
  };

  const notifyAll = (fired: readonly Alert[]): void => {
    track(
      (async () => {
        try {
          await options.notify(fired);
        } catch {
          ignore();
        }
      })()
    );
  };

  const flush = async (): Promise<void> => {
    while (pending.size > 0) {
      // oxlint-disable-next-line no-await-in-loop -- a delivery can start another before this one settles.
      await Promise.all(pending);
    }
  };

  return {
    extend: () => ({ alerts: { evaluate, flush } }),
    name: "alerts",
    wrap: async (operation, next, info) => {
      const output = await next(operation);
      const found = fire(output.items);

      const fired =
        info.clientOf === undefined
          ? found
          : await assignClients(found, info.clientOf);

      if (fired.length > 0) {
        if (dedupe === undefined) {
          notifyAll(fired.map((each) => each.alert));
        } else {
          notifyFresh(fired, dedupe);
        }
      }

      return output;
    },
  };
};
