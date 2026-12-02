import { z } from "zod";

import type { OutboundRecord } from "../internal/outbound/operations.ts";
import { stableId } from "../internal/sha256.ts";
import type { Alert, AlertDedupe, AlertDedupeState } from "./types.ts";

const alertSchema = z
  .object({
    client: z.string().optional(),
    day: z.string().nullable().optional(),
    event: z.literal("resolved").optional(),
    message: z.string(),
    rule: z.string(),
    subject: z.string(),
    subjectName: z.string().nullable().optional(),
    threshold: z.union([z.number(), z.string()]).nullable(),
    value: z.union([z.number(), z.string()]).nullable(),
  })
  .passthrough();

const stateSchema = z.discriminatedUnion("kind", [
  z.object({
    alert: alertSchema,
    delivered: z.boolean(),
    kind: z.literal("alert"),
    notifiedAt: z.number().finite().optional(),
    snoozedUntil: z.number().finite().optional(),
    sourceKey: z.string().optional(),
  }),
  z.object({
    active: z.array(z.object({ alert: alertSchema, key: z.string() })),
    kind: z.literal("source"),
  }),
]);

const STATE_PREFIX = "outbound:alerts:state:";

/** Internal state keys are separate from the unchanged public alert keys. */
export const alertStateKey = (key: string): string =>
  `${STATE_PREFIX}alert:${stableId(key)}`;

/** One index lists active alert keys for an observed rule/source-record pair. */
export const sourceStateKey = (key: string): string =>
  `${STATE_PREFIX}source:${key}`;

/** Stable identity for an observed rule and source record. */
export const sourceKeyFor = (rule: string, record: OutboundRecord): string => {
  const identity =
    "scope" in record
      ? [
          "stats",
          record.scope,
          record.scopeRef,
          record.date,
          record.stepIndex,
          record.variantKey,
        ]
      : ["entity", record.ref];

  return stableId(rule, JSON.stringify(identity));
};

export const readAlertState = async (
  dedupe: AlertDedupe,
  key: string
): Promise<AlertDedupeState | undefined> => {
  const value: unknown = await dedupe.get?.(key);

  if (value === undefined) {
    return undefined;
  }

  const parsed = stateSchema.safeParse(value);

  if (!parsed.success) {
    throw new Error("The alert dedupe store returned invalid state");
  }

  return parsed.data;
};

export const writeAlertState = async (
  dedupe: AlertDedupe,
  key: string,
  state: AlertDedupeState
): Promise<void> => {
  await dedupe.set?.(key, state);
};

export const deleteAlertState = async (
  dedupe: AlertDedupe,
  key: string
): Promise<void> => {
  await dedupe.delete?.(key);
};

export const resolved = (alert: Alert): Alert => ({
  ...alert,
  event: "resolved",
});
