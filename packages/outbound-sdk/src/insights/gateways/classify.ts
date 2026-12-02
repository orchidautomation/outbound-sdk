// Which mail gateway sits in front of each recipient domain, and how often
// leads behind each one bounce. This is the one part of the SDK that asks
// something other than a vendor: it looks up MX records, through a resolver
// the caller supplies. Nothing here runs unless the caller calls it.

import { z } from "zod";

import { memoryCacheStore } from "../../internal/cache-store.ts";
import type { CacheEntry, CacheStore } from "../../internal/cache-store.ts";
import { plural } from "../../internal/numbers.ts";
import { stableId } from "../../internal/sha256.ts";
import { DEFAULT_MIN_LEADS } from "../senders/bounces-by-recipient-domain.ts";
import type {
  RecipientBounces,
  RecipientDomain,
} from "../senders/bounces-by-recipient-domain.ts";
import { rate, wilson } from "../stats.ts";
import { MAIL_GATEWAY_RULES } from "./rules.ts";
import type { MailGatewayRule } from "./rules.ts";

/** One MX record, in the shape Node's `dns.promises.resolveMx` returns. */
export interface MxRecord {
  readonly exchange: string;
  /** The preference value. The lowest is tried first. */
  readonly priority: number;
}

/**
 * Looks up the MX records of a domain. Return `[]` only when DNS answered
 * that the domain has none; throw when the lookup failed.
 */
export type ResolveMx = (domain: string) => Promise<readonly MxRecord[]>;

export interface MailGatewayOptions {
  readonly resolveMx: ResolveMx;
  /** Where MX records are kept between runs. Defaults to this process's memory. */
  readonly store?: CacheStore | undefined;
  /** How long a domain's MX records are reused, in seconds. Defaults to 24 hours; 0 turns reuse off. */
  readonly ttl?: number | undefined;
  /** Replaces the built-in rules. Spread `MAIL_GATEWAY_RULES` after your own to extend them. */
  readonly rules?: readonly MailGatewayRule[] | undefined;
  /** The clock, for tests. */
  readonly now?: (() => number) | undefined;
}

export interface GatewayDomain extends RecipientDomain {
  /** A rule's `gateway`, or `other` (no rule matched), `no_mx` or `unknown` (the lookup failed). */
  readonly gateway: string;
  /** Every MX host the resolver returned, most preferred first. */
  readonly mxHosts: readonly string[];
  /** Why the gateway is `unknown`. */
  readonly note?: string | undefined;
}

export interface GatewayRollup {
  readonly gateway: string;
  readonly domains: number;
  /** Leads with a known bounce status. The rate is divided by this. */
  readonly leads: number;
  readonly bounced: number;
  readonly rate: number | null;
  /** The 95% Wilson interval of `rate`. */
  readonly low: number | null;
  readonly high: number | null;
}

export interface MailGatewayReport {
  /**
   * One row per gateway, worst first. Gateways with at least `minLeads` leads
   * come first, ordered by `low`, then `rate`, then `leads`; smaller ones
   * follow in the same order; those with no rate are last.
   */
  readonly gateways: readonly GatewayRollup[];
  /** Every domain of the report that was given, in its order: judged domains, then those with too few leads. */
  readonly domains: readonly GatewayDomain[];
  readonly notes: readonly string[];
}

export interface MailGateways {
  /** Looks up each recipient domain of a `bouncesByRecipientDomain` answer and rolls the results up per gateway. */
  readonly classify: (
    report: Pick<RecipientBounces, "domains" | "tooFew"> & {
      readonly minLeads?: number | undefined;
    }
  ) => Promise<MailGatewayReport>;
}

const DAY_SECONDS = 86_400;
const AT_ONCE = 10;
const STORED_DOMAINS = 20_000;

/** A host as the rules compare it: lowercase, without the root's trailing dot. */
const bare = (host: string): string => host.toLowerCase().replace(/\.$/u, "");

const gatewayOf = (
  records: readonly MxRecord[],
  rules: readonly MailGatewayRule[]
): string => {
  // An empty host is a "null MX" (RFC 7505): the domain accepts no mail.
  const real = records.filter((record) => bare(record.exchange) !== "");

  if (real.length === 0) {
    return "no_mx";
  }

  // Only the most preferred hosts receive mail in the normal case, so a
  // backup host does not name the gateway.
  const best = Math.min(...real.map((record) => record.priority));

  const hosts = real.flatMap((record) =>
    record.priority === best ? [bare(record.exchange)] : []
  );

  const matched = rules.find((rule) =>
    rule.suffixes.some((suffix) =>
      hosts.some((host) => host === suffix || host.endsWith(`.${suffix}`))
    )
  );

  return matched?.gateway ?? "other";
};

// The store holds operation answers, so the records travel as one note: a
// store that keeps an answer faithfully keeps them.
/** What a lookup gave: the records, or why the resolver failed. A store failure throws. */
type Looked =
  | { readonly records: readonly MxRecord[] }
  | { readonly failure: string };

const STORED_RECORDS = z.array(
  z.object({ exchange: z.string(), priority: z.number() })
);

/**
 * The records an entry holds, or `null` when it holds anything else. The store
 * may be shared, so what comes back is checked and a bad entry is a miss.
 */
const storedRecords = (entry: CacheEntry): readonly MxRecord[] | null => {
  try {
    const note = String(entry.output?.notes?.[0]);

    return STORED_RECORDS.safeParse(JSON.parse(note)).data ?? null;
  } catch {
    return null;
  }
};

const lookup = (options: MailGatewayOptions, store: CacheStore) => {
  const now = options.now ?? (() => Date.now());
  const ttlMs = (options.ttl ?? DAY_SECONDS) * 1000;

  return async (domain: string): Promise<Looked> => {
    const key = `outbound:mx:${stableId(domain)}`;
    const hit = ttlMs > 0 ? await store.get(key) : undefined;

    if (hit !== undefined && now() - hit.storedAt < ttlMs) {
      const kept = storedRecords(hit);

      if (kept !== null) {
        return { records: kept };
      }
    }

    let records: readonly MxRecord[];

    try {
      records = await options.resolveMx(domain);
    } catch (error) {
      return {
        failure: error instanceof Error ? error.message : String(error),
      };
    }

    if (ttlMs > 0) {
      await store.set(
        key,
        {
          output: {
            evidence: "exact",
            items: [],
            notes: [JSON.stringify(records)],
          },
          storedAt: now(),
        },
        ttlMs
      );
    }

    return { records };
  };
};

const classifyDomain = async (
  row: RecipientDomain,
  resolve: (domain: string) => Promise<Looked>,
  rules: readonly MailGatewayRule[]
): Promise<GatewayDomain> => {
  const looked = await resolve(row.domain);

  if ("failure" in looked) {
    return {
      ...row,
      gateway: "unknown",
      mxHosts: [],
      note: `The MX lookup for ${row.domain} failed: ${looked.failure}`,
    };
  }

  return {
    ...row,
    gateway: gatewayOf(looked.records, rules),
    mxHosts: looked.records
      .toSorted((left, right) => left.priority - right.priority)
      .map((record) => record.exchange),
  };
};

/** 0: enough leads to judge. 1: too few. 2: no rate at all. */
const standing = (row: GatewayRollup, minLeads: number): number => {
  if (row.rate === null) {
    return 2;
  }

  return row.leads >= minLeads ? 0 : 1;
};

const rollUp = (
  domains: readonly GatewayDomain[],
  minLeads: number
): GatewayRollup[] => {
  const behind = new Map<string, GatewayDomain[]>();

  for (const row of domains) {
    behind.set(row.gateway, [...(behind.get(row.gateway) ?? []), row]);
  }

  return [...behind]
    .map(([gateway, rows]) => {
      const leads = rows.reduce((sum, row) => sum + row.leads, 0);
      const bounced = rows.reduce((sum, row) => sum + row.bounced, 0);
      const interval = wilson(bounced, leads);

      return {
        bounced,
        domains: rows.length,
        gateway,
        high: interval?.high ?? null,
        leads,
        low: interval?.low ?? null,
        rate: rate(bounced, leads),
      };
    })
    .toSorted(
      (left, right) =>
        standing(left, minLeads) - standing(right, minLeads) ||
        (right.low ?? -1) - (left.low ?? -1) ||
        (right.rate ?? -1) - (left.rate ?? -1) ||
        right.leads - left.leads ||
        left.gateway.localeCompare(right.gateway)
    );
};

/**
 * Classifies recipient domains by mail gateway. Calling `classify` makes DNS
 * requests through `resolveMx`, one per domain not already in the store.
 */
export const mailGateways = (options: MailGatewayOptions): MailGateways => {
  const resolve = lookup(
    options,
    options.store ?? memoryCacheStore(STORED_DOMAINS)
  );

  const rules = options.rules ?? MAIL_GATEWAY_RULES;

  return {
    classify: async (report) => {
      const rows = [...report.domains, ...report.tooFew];
      const domains: GatewayDomain[] = [];

      for (let start = 0; start < rows.length; start += AT_ONCE) {
        // oxlint-disable-next-line no-await-in-loop -- batches keep the number of lookups in flight bounded
        const batch = await Promise.all(
          rows
            .slice(start, start + AT_ONCE)
            .map((row) => classifyDomain(row, resolve, rules))
        );

        domains.push(...batch);
      }

      const failed = domains.filter((row) => row.gateway === "unknown").length;

      return {
        domains,
        gateways: rollUp(domains, report.minLeads ?? DEFAULT_MIN_LEADS),
        notes:
          failed === 0
            ? []
            : [
                `${plural(failed, "domain")} could not be looked up and ${failed === 1 ? "is" : "are"} counted as unknown, not as having no MX records.`,
              ],
      };
    },
  };
};
