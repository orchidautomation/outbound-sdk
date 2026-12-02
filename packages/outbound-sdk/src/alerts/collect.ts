import { z } from "zod";

import type { Campaign } from "../internal/entities.ts";
import type { OutboundRecord } from "../internal/outbound/operations.ts";
import type { OperationInfo } from "../internal/outbound/plugins.ts";
import type { FiredAlert } from "./delivery.ts";
import { sourceKeyFor } from "./state-store.ts";
import type { AlertObservation } from "./state.ts";
import type { Alert, AlertRule } from "./types.ts";

const isCampaign = (record: OutboundRecord): record is Campaign =>
  "channel" in record && "tags" in record && "status" in record;

const tagged = z.object({ client: z.string() });

/** The client `clients()` put on a record, when it has been tagged. */
const taggedClient = (record: OutboundRecord): string | undefined =>
  tagged.safeParse(record).data?.client;

export interface FiredAlertWithRecord extends FiredAlert {
  /** The record the rule fired on. */
  readonly record: OutboundRecord;
}

export interface CollectedAlerts {
  readonly fired: FiredAlertWithRecord[];
  readonly observations: AlertObservation[];
}

const withClient = (alert: Alert, client: string | undefined): Alert =>
  client === undefined ? alert : { ...alert, client };

/** Names the client of an alert whose record has not been tagged yet. */
export const assignClients = async (
  fired: readonly FiredAlertWithRecord[],
  clientOf: NonNullable<OperationInfo["clientOf"]>
): Promise<FiredAlertWithRecord[]> => {
  const assigned: FiredAlertWithRecord[] = [];

  for (const each of fired) {
    let client = taggedClient(each.record);
    let { alert } = each;

    if (client === undefined) {
      try {
        // oxlint-disable-next-line no-await-in-loop -- a campaign lookup is memoised, so later records reuse it.
        client = await clientOf(each.record);
      } catch {
        // Alerting never fails the read and never guesses: a failed lookup
        // leaves the alert with no client, not even one its rule named.
        const { client: unconfirmed, ...unrouted } = alert;
        alert = unrouted;
      }
    }

    assigned.push({ ...each, alert: withClient(alert, client) });
  }

  return assigned;
};

export const keyOf = (alert: Alert, rule: AlertRule): string =>
  [
    alert.rule,
    alert.subject,
    ...(alert.day ? [alert.day] : []),
    ...(rule.state === true ? [String(alert.value)] : []),
  ].join("|");

export const collectAlerts = (
  records: readonly OutboundRecord[],
  rules: readonly AlertRule[],
  names: Map<string, string>
): CollectedAlerts => {
  const fired: FiredAlertWithRecord[] = [];
  const observations: AlertObservation[] = [];

  for (const record of records) {
    if (isCampaign(record)) {
      names.set(record.ref, record.name);
    }

    for (const rule of rules) {
      const sourceKey = sourceKeyFor(rule.name, record);
      const alert = rule.check(record);

      const active =
        alert === null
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
                sourceKey,
              },
            ];

      fired.push(...active);
      observations.push({
        active: active.map((each) => ({
          alert: each.alert,
          key: each.key,
          sourceKey: each.sourceKey,
        })),
        sourceKey,
      });
    }
  }

  return { fired, observations };
};
