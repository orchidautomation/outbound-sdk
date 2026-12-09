// outbound-sdk/alerts: fixed rules, checked after reads. A rule is plain
// arithmetic on what was just read; no model is involved. When a rule fires,
// your `notify` function is called. It is fire-and-forget: a notifier that
// fails cannot fail the read. `flush()` waits for what is still being sent.

import type { MetricRow, Sender } from "../internal/entities.ts";
import { OutboundError } from "../internal/errors.ts";
import { computeRates } from "../internal/metrics.ts";
import { percentOf } from "../internal/numbers.ts";
import type { OutboundRecord } from "../internal/outbound/operations.ts";
import type { OutboundPlugin } from "../internal/outbound/plugins.ts";
import { assignClients, collectAlerts, keyOf } from "./collect.ts";
import { hasAlertState } from "./dedupe.ts";
import { createDeliveryQueue, createNotifyRead } from "./delivery.ts";
import type { FiredAlert } from "./delivery.ts";
import { resetAlert, snoozeAlert } from "./state.ts";
import type {
  Alert,
  AlertRule,
  AlertsExtension,
  AlertsOptions,
  RateRuleOptions,
} from "./types.ts";

export type {
  Alert,
  AlertDedupe,
  AlertDedupeState,
  AlertRule,
  AlertsExtension,
  AlertsOptions,
  RateRuleOptions,
} from "./types.ts";

const isMetricRow = (record: OutboundRecord): record is MetricRow =>
  "scope" in record;

const isSender = (record: OutboundRecord): record is Sender =>
  "kind" in record && "dailyLimit" in record;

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

const keyForAlert = (alert: Alert, rules: readonly AlertRule[]): string => {
  const rule = rules.find((each) => each.name === alert.rule);

  if (rule === undefined) {
    throw new OutboundError(
      "Invalid",
      "alerts.snooze() and alerts.reset() need an alert from this plugin's rules"
    );
  }

  return keyOf(alert, rule);
};

const validateOptions = (options: AlertsOptions): void => {
  if (
    options.ttl === undefined ||
    (Number.isFinite(options.ttl) && options.ttl >= 0)
  ) {
    return;
  }

  throw new OutboundError(
    "Invalid",
    "alerts() needs ttl to be a finite number of seconds greater than or equal to 0"
  );
};

/** Runs fixed rules after reads and calls `notify` with what fired. */
export const alerts = (
  options: AlertsOptions
): OutboundPlugin<AlertsExtension> => {
  validateOptions(options);

  const statefulDedupe = hasAlertState(options.dedupe)
    ? options.dedupe
    : undefined;

  if (
    (options.ttl !== undefined || options.resolved === true) &&
    statefulDedupe === undefined
  ) {
    throw new OutboundError(
      "Unsupported",
      "alerts() ttl and resolved alerts require a dedupe store with get, set and delete methods"
    );
  }

  const now = options.now ?? (() => Date.now());
  const names = new Map<string, string>();
  let statefulEnabled = options.ttl !== undefined || options.resolved === true;
  const queue = createDeliveryQueue();

  const notifyRead = createNotifyRead(
    options,
    statefulDedupe,
    now,
    queue,
    () => statefulEnabled
  );

  const evaluate = (records: readonly OutboundRecord[]): Alert[] =>
    collectAlerts(records, options.rules, names).fired.map(
      (each) => each.alert
    );

  const snooze = (alert: Alert, seconds: number): Promise<void> => {
    if (statefulDedupe === undefined) {
      throw new OutboundError(
        "Unsupported",
        "alerts.snooze() requires a dedupe store with get, set and delete methods"
      );
    }

    if (!Number.isFinite(seconds) || seconds < 0) {
      throw new OutboundError(
        "Invalid",
        "alerts.snooze() needs seconds to be a finite number greater than or equal to 0"
      );
    }

    statefulEnabled = true;

    return queue.enqueue(() =>
      snoozeAlert(
        statefulDedupe,
        keyForAlert(alert, options.rules),
        alert,
        seconds,
        now
      )
    );
  };

  const reset = (alert: Alert): Promise<void> => {
    if (statefulDedupe === undefined) {
      throw new OutboundError(
        "Unsupported",
        "alerts.reset() requires a dedupe store with get, set and delete methods"
      );
    }

    statefulEnabled = true;

    return queue.enqueue(() =>
      resetAlert(statefulDedupe, keyForAlert(alert, options.rules))
    );
  };

  return {
    extend: () => ({ alerts: { evaluate, flush: queue.flush, reset, snooze } }),
    name: "alerts",
    wrap: async (operation, next, info) => {
      const output = await next(operation);
      const collected = collectAlerts(output.items, options.rules, names);

      const fired =
        info.clientOf === undefined
          ? collected.fired
          : await assignClients(collected.fired, info.clientOf);

      const activeBySource = new Map<string, FiredAlert[]>();

      for (const each of fired) {
        const active = activeBySource.get(each.sourceKey) ?? [];

        active.push(each);
        activeBySource.set(each.sourceKey, active);
      }

      const observations = collected.observations.map((each) => ({
        active: activeBySource.get(each.sourceKey) ?? [],
        sourceKey: each.sourceKey,
      }));

      // A stale read can fire alerts but never clears one: it is an older copy.
      notifyRead(fired, observations, output.stale !== true);

      return output;
    },
  };
};
