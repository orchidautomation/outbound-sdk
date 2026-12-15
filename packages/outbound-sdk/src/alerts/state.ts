import {
  alertStateKey,
  deleteAlertState,
  readAlertState,
  resolved,
  sourceStateKey,
  writeAlertState,
} from "./state-store.ts";
import type { Alert, AlertDedupe, AlertDedupeState } from "./types.ts";

export interface ObservedAlert {
  readonly key: string;
  readonly alert: Alert;
  readonly sourceKey: string;
}

export interface AlertObservation {
  readonly sourceKey: string;
  readonly active: readonly ObservedAlert[];
}

interface Candidate {
  readonly key: string;
  readonly exists: boolean;
  readonly state: AlertDedupeState | undefined;
}

interface SourceUpdate {
  readonly key: string;
  readonly active: readonly { readonly key: string; readonly alert: Alert }[];
}

interface PendingAlertState {
  alert: Alert;
  delivered: boolean;
  kind: "alert";
  notifiedAt?: number;
  snoozedUntil?: number;
  sourceKey?: string;
}

interface DeliveryPlan {
  readonly due: readonly ObservedAlert[];
  readonly hydrate: readonly ObservedAlert[];
  readonly resolutions: readonly ObservedAlert[];
  readonly sources: readonly SourceUpdate[];
}

const mergeObservations = (
  observations: readonly AlertObservation[]
): AlertObservation[] => {
  const bySource = new Map<string, Map<string, ObservedAlert>>();

  for (const observation of observations) {
    const active = bySource.get(observation.sourceKey) ?? new Map();

    for (const each of observation.active) {
      active.set(each.key, each);
    }

    bySource.set(observation.sourceKey, active);
  }

  return [...bySource].map(([sourceKey, active]) => ({
    active: [...active.values()],
    sourceKey,
  }));
};

const loadCandidates = async (
  dedupe: AlertDedupe,
  observations: readonly AlertObservation[]
): Promise<Map<string, Candidate>> => {
  const active = new Map<string, ObservedAlert>();

  for (const observation of observations) {
    for (const each of observation.active) {
      active.set(each.key, each);
    }
  }

  const entries = await Promise.all(
    [...active.keys()].map(async (key) => {
      const [exists, state] = await Promise.all([
        dedupe.has(key),
        readAlertState(dedupe, alertStateKey(key)),
      ]);

      return [key, { exists, key, state }] as const;
    })
  );

  return new Map(entries);
};

const loadSourceStates = async (
  dedupe: AlertDedupe,
  observations: readonly AlertObservation[]
): Promise<Map<string, AlertDedupeState | undefined>> => {
  const entries = await Promise.all(
    observations.map(
      async ({ sourceKey }) =>
        [
          sourceKey,
          await readAlertState(dedupe, sourceStateKey(sourceKey)),
        ] as const
    )
  );

  return new Map(entries);
};

const wasDelivered = (candidate: Candidate | undefined): boolean =>
  candidate?.exists === true ||
  (candidate?.state?.kind === "alert" && candidate.state.delivered);

const isDue = (
  candidate: Candidate | undefined,
  now: number,
  ttlMs: number | undefined
): boolean => {
  const state =
    candidate?.state?.kind === "alert" ? candidate.state : undefined;

  if (state?.snoozedUntil !== undefined && now < state.snoozedUntil) {
    return false;
  }

  if (candidate?.exists !== true) {
    return true;
  }

  if (state === undefined) {
    return ttlMs !== undefined;
  }

  if (!state.delivered) {
    return true;
  }

  if (state.snoozedUntil !== undefined && now >= state.snoozedUntil) {
    return true;
  }

  return (
    ttlMs !== undefined &&
    (state.notifiedAt === undefined || now - state.notifiedAt >= ttlMs)
  );
};

const distinctByKey = (items: readonly ObservedAlert[]): ObservedAlert[] => [
  ...new Map(items.map((each) => [each.key, each])).values(),
];

const keepPrior = (
  prior: AlertDedupeState | undefined,
  current: SourceUpdate["active"]
): SourceUpdate["active"] => {
  const currentKeys = new Set(current.map((each) => each.key));

  return [
    ...(prior?.kind === "source"
      ? prior.active.filter((each) => !currentKeys.has(each.key))
      : []),
    ...current,
  ];
};

const planDelivery = async (
  dedupe: AlertDedupe,
  observations: readonly AlertObservation[],
  options: {
    readonly now: number;
    readonly ttlMs?: number;
    readonly resolved: boolean;
    readonly clears: boolean;
  }
): Promise<DeliveryPlan> => {
  const merged = mergeObservations(observations);

  const [candidates, priorSources] = await Promise.all([
    loadCandidates(dedupe, merged),
    options.resolved
      ? loadSourceStates(dedupe, merged)
      : Promise.resolve(new Map<string, AlertDedupeState | undefined>()),
  ]);

  const currentKeys = new Set(
    merged.flatMap((each) => each.active.map((active) => active.key))
  );

  const due: ObservedAlert[] = [];
  const hydrate: ObservedAlert[] = [];
  const delivered = new Map<string, Alert>();

  for (const observation of merged) {
    for (const active of observation.active) {
      const candidate = candidates.get(active.key);

      if (isDue(candidate, options.now, options.ttlMs)) {
        due.push(active);
        delivered.set(active.key, active.alert);
      } else if (wasDelivered(candidate)) {
        delivered.set(
          active.key,
          candidate?.state?.kind === "alert" && candidate.state.delivered
            ? candidate.state.alert
            : active.alert
        );

        if (candidate?.state?.kind !== "alert") {
          hydrate.push(active);
        }
      }
    }
  }

  // A read that cannot vouch for itself (stale) never clears an alert: no
  // resolutions, and a source's state only gains keys.
  const resolutions =
    options.resolved && options.clears
      ? distinctByKey(
          [...priorSources.values()].flatMap((state) =>
            state?.kind === "source"
              ? state.active
                  .filter((each) => !currentKeys.has(each.key))
                  .map((each) => ({
                    alert: resolved(each.alert),
                    key: each.key,
                    sourceKey: "",
                  }))
              : []
          )
        )
      : [];

  const sources = options.resolved
    ? merged.map((observation) => {
        const current = observation.active.flatMap(({ key }) => {
          const previous = delivered.get(key);

          return previous === undefined ? [] : [{ alert: previous, key }];
        });

        return {
          active: options.clears
            ? current
            : keepPrior(priorSources.get(observation.sourceKey), current),
          key: sourceStateKey(observation.sourceKey),
        };
      })
    : [];

  return {
    due: distinctByKey(due),
    hydrate: distinctByKey(hydrate),
    resolutions,
    sources,
  };
};

const persistPlan = async (
  dedupe: AlertDedupe,
  plan: DeliveryPlan,
  now: () => number
): Promise<void> => {
  const dueKeys = new Set(plan.due.map((each) => each.key));
  const hydrate = plan.hydrate.filter((each) => !dueKeys.has(each.key));

  await Promise.all(
    plan.resolutions.flatMap((each) => [
      deleteAlertState(dedupe, each.key),
      deleteAlertState(dedupe, alertStateKey(each.key)),
    ])
  );

  const persistedAt = plan.due.length > 0 ? now() : undefined;

  const writes = [
    ...hydrate.map((each) => ({
      alert: each.alert,
      delivered: true,
      key: each.key,
      kind: "alert" as const,
      sourceKey: each.sourceKey,
    })),
    ...plan.due.map((each) => ({
      alert: each.alert,
      delivered: true,
      key: each.key,
      kind: "alert" as const,
      notifiedAt: persistedAt,
      sourceKey: each.sourceKey,
    })),
  ];

  await Promise.all(
    writes.map(({ key, ...state }) =>
      writeAlertState(dedupe, alertStateKey(key), state)
    )
  );
  await Promise.all(
    plan.sources.map(({ key, active }) =>
      active.length === 0
        ? deleteAlertState(dedupe, key)
        : writeAlertState(dedupe, key, { active, kind: "source" })
    )
  );
  await Promise.all(plan.due.map((each) => dedupe.add(each.key)));
};

/** Checks, sends and records state for one serialized read. */
export const notifyWithState = async (
  dedupe: AlertDedupe,
  observations: readonly AlertObservation[],
  options: {
    readonly now: () => number;
    readonly ttl: number | undefined;
    readonly resolved: boolean;
    readonly clears: boolean;
  },
  notify: (alerts: readonly Alert[]) => void | Promise<void>
): Promise<void> => {
  const planOptions = {
    clears: options.clears,
    now: options.now(),
    resolved: options.resolved,
  };

  const plan =
    options.ttl === undefined
      ? await planDelivery(dedupe, observations, planOptions)
      : await planDelivery(dedupe, observations, {
          ...planOptions,
          ttlMs: options.ttl * 1000,
        });

  const alerts = [
    ...plan.due.map((each) => each.alert),
    ...plan.resolutions.map((each) => each.alert),
  ];

  if (alerts.length > 0) {
    await notify(alerts);
  }

  await persistPlan(dedupe, plan, options.now);
};

export const snoozeAlert = async (
  dedupe: AlertDedupe,
  key: string,
  alert: Alert,
  seconds: number,
  now: () => number
): Promise<void> => {
  const state = await readAlertState(dedupe, alertStateKey(key));
  const prior = state?.kind === "alert" ? state : undefined;
  const delivered = prior?.delivered ?? (await dedupe.has(key));

  const next: PendingAlertState = {
    alert: prior?.alert ?? alert,
    delivered,
    kind: "alert",
  };

  if (prior?.notifiedAt !== undefined) {
    next.notifiedAt = prior.notifiedAt;
  }

  if (prior?.sourceKey !== undefined) {
    next.sourceKey = prior.sourceKey;
  }

  if (seconds > 0) {
    next.snoozedUntil = now() + seconds * 1000;
  }

  await writeAlertState(dedupe, alertStateKey(key), next);
};

export const resetAlert = async (
  dedupe: AlertDedupe,
  key: string
): Promise<void> => {
  const state = await readAlertState(dedupe, alertStateKey(key));
  const alertState = state?.kind === "alert" ? state : undefined;

  if (alertState?.sourceKey !== undefined) {
    const indexKey = sourceStateKey(alertState.sourceKey);
    const index = await readAlertState(dedupe, indexKey);

    if (index?.kind === "source") {
      const active = index.active.filter((each) => each.key !== key);

      await (active.length === 0
        ? deleteAlertState(dedupe, indexKey)
        : writeAlertState(dedupe, indexKey, { active, kind: "source" }));
    }
  }

  await deleteAlertState(dedupe, key);
  await deleteAlertState(dedupe, alertStateKey(key));
};
