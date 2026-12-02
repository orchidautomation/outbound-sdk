// outbound-sdk/redis: one rate budget shared by every process on a
// credential. The in-memory store counts requests per process, so three
// workers on one key each spend their own share; with this store they spend
// one share between them.
//
// The package ships no Redis client. Pass a function that runs a Lua script
// on yours; ioredis, node-redis, Upstash and Valkey all can.

import { MemoryRateLimitStore } from "../internal/engine/rate-store.ts";
import type { RateLimitStore } from "../internal/engine/rate-store.ts";
import type { RateWindow } from "../internal/limits.ts";
import {
  COPY_LEGACY_LANE,
  PAUSE,
  READ_FACTOR,
  READ_LEGACY_LANE,
  RESERVE,
  RESERVE_MANY,
  USAGE,
  WRITE_FACTOR,
} from "./scripts.ts";

/** What a Redis script can answer with. */
export type RedisReply = number | string | null | readonly RedisReply[];

/**
 * Runs a Lua script on Redis and resolves with its reply.
 *
 * - ioredis: `(script, keys, args) => redis.eval(script, keys.length, ...keys, ...args)`
 * - node-redis: `(script, keys, args) => client.eval(script, { keys, arguments: args })`
 * - Upstash: `(script, keys, args) => redis.eval(script, keys, args)`
 */
export type RedisEvaluate = (
  script: string,
  keys: readonly string[],
  args: readonly string[]
) => Promise<RedisReply>;

export interface RedisRateLimitOptions {
  readonly evaluate: RedisEvaluate;
  /** Prepended to every key. Defaults to `outbound-sdk:rate`. */
  readonly prefix?: string | undefined;
  /**
   * Called when Redis cannot be reached. The request is then counted in this
   * process only, so a Redis outage slows nothing down and still limits each
   * process on its own.
   */
  readonly onError?: ((cause: Error) => void) | undefined;
}

/**
 * How long a saved slowdown factor is kept: a process that was throttled and
 * stopped before it recovered does not slow the next ones for longer.
 */
const FACTOR_TTL_MS = 10 * 60_000;

const DEFAULT_PREFIX = "outbound-sdk:rate";

const groupFor = (key: string): string => {
  const separator = key.indexOf("#");

  return separator === -1 ? key : key.slice(0, separator);
};

const logKey = (prefix: string, key: string, groupKey = key): string =>
  key === groupKey
    ? `${prefix}:{${groupKey}}:log`
    : `${prefix}:{${groupKey}}:lane:${encodeURIComponent(key.slice(groupKey.length + 1))}:log`;

const pauseKey = (prefix: string, key: string, groupKey = key): string =>
  key === groupKey
    ? `${prefix}:{${groupKey}}:pause`
    : `${prefix}:{${groupKey}}:lane:${encodeURIComponent(key.slice(groupKey.length + 1))}:pause`;

const legacyLogKey = (prefix: string, key: string): string =>
  `${prefix}:{${key}}:log`;

const legacyPauseKey = (prefix: string, key: string): string =>
  `${prefix}:{${key}}:pause`;

const factorKey = (prefix: string, key: string): string =>
  `${prefix}:{${key}}:factor`;

const toError = (cause: unknown): Error =>
  cause instanceof Error ? cause : new Error(String(cause));

const toCount = (reply: RedisReply): number => {
  const value = Number(reply);

  return Number.isFinite(value) ? value : 0;
};

let sequence = 0;

// Two requests in the same millisecond need different members.
const member = (now: number): string => {
  sequence = (sequence + 1) % Number.MAX_SAFE_INTEGER;

  return `${now}-${sequence}-${Math.random().toString(36).slice(2)}`;
};

type RedisGuard = <Result>(
  remote: () => Promise<Result>,
  fallback: () => Promise<Result>
) => Promise<Result>;

const createGuard =
  (onError?: ((cause: Error) => void) | undefined): RedisGuard =>
  async <Result>(
    remote: () => Promise<Result>,
    fallback: () => Promise<Result>
  ): Promise<Result> => {
    try {
      return await remote();
    } catch (error) {
      onError?.(toError(error));

      return await fallback();
    }
  };

interface LegacyLaneMigration {
  readonly evaluate: RedisEvaluate;
  readonly groupKey: string;
  readonly migrated: Set<string>;
  readonly now: number;
  readonly prefix: string;
  readonly reservations: readonly {
    readonly key: string;
    readonly windows: readonly RateWindow[];
  }[];
}

const migrateLegacyLanes = async ({
  evaluate,
  groupKey,
  migrated,
  now,
  prefix,
  reservations,
}: LegacyLaneMigration): Promise<void> => {
  await Promise.all(
    reservations.map(async ({ key, windows }) => {
      if (key === groupKey || migrated.has(key)) {
        return;
      }

      const longest = Math.max(0, ...windows.map((window) => window.perMs));

      const reply = await evaluate(
        READ_LEGACY_LANE,
        [legacyLogKey(prefix, key), legacyPauseKey(prefix, key)],
        [String(now), String(longest)]
      );

      const entries =
        Array.isArray(reply) && Array.isArray(reply[0]) ? reply[0] : [];

      const values = entries.map(String);

      const pauseUntil =
        Array.isArray(reply) && Number.isFinite(Number(reply[1]))
          ? Number(reply[1])
          : 0;

      if (values.length > 0 || pauseUntil > now) {
        await evaluate(
          COPY_LEGACY_LANE,
          [logKey(prefix, key, groupKey), pauseKey(prefix, key, groupKey)],
          [
            String(now),
            String(longest),
            String(pauseUntil),
            String(Math.floor(values.length / 2)),
            ...values,
          ]
        );
      }

      migrated.add(key);
    })
  );
};

interface ReserveManyOptions {
  readonly evaluate: RedisEvaluate;
  readonly guarded: RedisGuard;
  readonly local: MemoryRateLimitStore;
  readonly migrated: Set<string>;
  readonly prefix: string;
}

const createReserveMany =
  ({
    evaluate,
    guarded,
    local,
    migrated,
    prefix,
  }: ReserveManyOptions): NonNullable<RateLimitStore["reserveMany"]> =>
  async (groupKey, reservations, now) => {
    for (const { key } of reservations) {
      if (key !== groupKey && !key.startsWith(`${groupKey}#`)) {
        throw new TypeError(
          "rate reservation keys must be the group key or a lane below it"
        );
      }
    }

    return await guarded(
      async () => {
        await migrateLegacyLanes({
          evaluate,
          groupKey,
          migrated,
          now,
          prefix,
          reservations,
        });

        const keys = reservations.flatMap(({ key }) => [
          logKey(prefix, key, groupKey),
          pauseKey(prefix, key, groupKey),
        ]);

        const args = [String(now), String(reservations.length)];

        for (const reservation of reservations) {
          args.push(
            String(reservation.windows.length),
            member(now),
            ...reservation.windows.flatMap((window) => [
              String(window.perMs),
              String(window.requests),
            ])
          );
        }

        return toCount(await evaluate(RESERVE_MANY, keys, args));
      },
      () => local.reserveMany(groupKey, reservations, now)
    );
  };

/**
 * A rate budget kept in Redis, so every process, worker or serverless
 * invocation on one credential draws on the same budget.
 *
 * ```ts
 * createOutbound({
 *   adapter: instantly(),
 *   rateLimitStore: redisRateLimitStore({
 *     evaluate: (script, keys, args) =>
 *       redis.eval(script, keys.length, ...keys, ...args),
 *   }),
 * });
 * ```
 *
 * Request times come from each process's own clock, so keep the machines'
 * clocks in step (NTP does). If Redis cannot be reached the request is
 * counted in this process only and `onError` is told.
 */
export const redisRateLimitStore = (
  options: RedisRateLimitOptions
): RateLimitStore => {
  const { evaluate, onError } = options;
  const prefix = options.prefix ?? DEFAULT_PREFIX;
  const local = new MemoryRateLimitStore();
  const migrated = new Set<string>();
  const guarded = createGuard(onError);

  const reserveMany = createReserveMany({
    evaluate,
    guarded,
    local,
    migrated,
    prefix,
  });

  return {
    pause: (key, until) =>
      guarded(
        async () => {
          await evaluate(
            PAUSE,
            [pauseKey(prefix, key, groupFor(key))],
            [String(until), String(Date.now())]
          );
        },
        () => local.pause(key, until)
      ),
    readFactor: (key) =>
      guarded(
        async () => {
          const reply = await evaluate(
            READ_FACTOR,
            [factorKey(prefix, key)],
            []
          );

          const factor = reply === null ? Number.NaN : Number(reply);

          return factor > 0 && factor <= 1 ? factor : undefined;
        },
        () => Promise.resolve(undefined)
      ),
    reserve: (key, windows, now) =>
      guarded(
        async () =>
          toCount(
            await evaluate(
              RESERVE,
              [logKey(prefix, key), pauseKey(prefix, key)],
              [
                String(now),
                member(now),
                ...windows.flatMap((window) => [
                  String(window.perMs),
                  String(window.requests),
                ]),
              ]
            )
          ),
        () => local.reserve(key, windows, now)
      ),
    reserveMany,
    writeFactor: (key, factor) =>
      guarded(
        async () => {
          await evaluate(
            WRITE_FACTOR,
            [factorKey(prefix, key)],
            [String(factor), String(FACTOR_TTL_MS)]
          );
        },
        () => Promise.resolve()
      ),
    usage: (key, windows, now) =>
      guarded(
        async () => {
          const groupKey = groupFor(key);
          await migrateLegacyLanes({
            evaluate,
            groupKey,
            migrated,
            now,
            prefix,
            reservations: [{ key, windows }],
          });

          const reply = await evaluate(
            USAGE,
            [logKey(prefix, key, groupKey)],
            [String(now), ...windows.map((window) => String(window.perMs))]
          );

          return Array.isArray(reply)
            ? windows.map((_window, index) => toCount(reply[index] ?? 0))
            : windows.map(() => 0);
        },
        () => local.usage(key, windows, now)
      ),
  };
};
