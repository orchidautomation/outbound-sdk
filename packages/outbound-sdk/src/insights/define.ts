// What an insight is. An insight answers one question an operator asks by
// reading through the SDK and doing plain arithmetic on what comes back. It
// calls no model and stores nothing. One definition serves the typed method
// on the instance, the agent tool and the CLI command.

import type { ZodObject, ZodType } from "zod";

import type { Capabilities, CapabilityKey } from "../internal/capabilities.ts";
import type { Evidence, MetricRow } from "../internal/entities.ts";
import { toJson } from "../internal/json.ts";
import type { Json } from "../internal/json.ts";
import type {
  ListAll,
  OutboundApi,
  PageResult,
  ResultMeta,
  StatsResult,
  WithMeta,
} from "../internal/outbound/api.ts";
import { outboundNow } from "../internal/outbound/outbound.ts";
import { refuseTagless } from "../internal/scope/campaigns.ts";
import { SCOPE_INPUTS, scopeOf } from "../internal/scope/rule.ts";
import type {
  CampaignScope,
  CampaignScopeInput,
} from "../internal/scope/rule.ts";
import { dayZones } from "../internal/zone.ts";
import type { DayZones, ZoneRun } from "../internal/zone.ts";
import {
  namesCampaign,
  routedByCampaign,
  withCampaign,
} from "../tools/by-name.ts";
import {
  COMBINED,
  prepare,
  priced,
  refuseUnsupported,
  someMemberServes,
} from "./checks.ts";
import type { Lacks, MaskedOut } from "./checks.ts";
import type { InsightCost } from "./cost.ts";
import { runCap } from "./run-cap.ts";
import type { CapOptions, RunCap } from "./run-cap.ts";
import { scopedOutbound } from "./scoped-reads.ts";
import { capNote, readsOf, stopNote } from "./tracked-reads.ts";
import type { Cap } from "./tracked-reads.ts";

export interface InsightMeta {
  /** `exact` only when every read behind the answer was exact. */
  readonly evidence: Evidence;
  /** Vendor requests the insight made. */
  readonly requests: number;
  /** `false` when the answer covers part of the data: a cap stopped a read early, or a record could not be checked. */
  readonly complete: boolean;
  /**
   * `true` when any read behind the answer was an older answer served
   * because the vendor was down (`ResultMeta.stale`, set by the failover
   * plugin). Each such read's own `meta.fetchedAt` says when it was fetched.
   */
  readonly stale: boolean;
  /**
   * When the oldest data behind the answer was fetched from the vendor, ISO
   * 8601 UTC, set only when a read was served from a cache and so is older
   * than the run. Absent when every read was fresh. A note says the same in
   * words.
   */
  readonly oldestFetchedAt?: string | undefined;
  /** What the reader should know before trusting the numbers. */
  readonly notes: readonly string[];
  readonly provider: string;
  /** When the insight finished computing its answer, ISO 8601 UTC. */
  readonly computedAt: string;
}

export { maskedOutBy, maskingOf } from "./checks.ts";

export type { Lacks, MaskedOut, Masking } from "./checks.ts";

export type { Cap } from "./tracked-reads.ts";

export interface InsightResult<Data> {
  readonly insight: string;
  readonly data: Data;
  readonly meta: InsightMeta;
}

/** What an insight reads through. Every helper records the read's cost and evidence. */
export interface InsightContext extends DayZones {
  readonly outbound: OutboundApi;
  /** The time the insight runs at, in milliseconds. Fixed in tests. */
  readonly now: number;
  /** Records a page's cost and returns its items. An unfinished page marks the answer incomplete. */
  readonly page: <Item>(page: PageResult<Item>) => readonly Item[];
  /**
   * Walks a listing to its end or its `max`, records the cost and returns the
   * records. When `max` cut it short the answer is marked incomplete; `cap`
   * names what was capped and the input that raises it, for the note. A
   * string such as `50 campaigns` is still accepted, for insights written
   * before the input could be named.
   */
  readonly all: <Item>(
    walk: ListAll<Item>,
    cap?: Cap | string
  ) => Promise<Item[]>;
  /** Records one lookup's cost and returns the record. */
  readonly one: <Item>(item: WithMeta<Item>) => Item;
  /** Records a stats read's cost and returns its rows. */
  readonly rows: (stats: StatsResult) => readonly MetricRow[];
  /**
   * Reads each item, a few side by side, and returns the results in order.
   * Unless the insight sets `partialOnCap: false`, an item whose read a request cap
   * stopped is left out, and the answer is marked incomplete with a note
   * such as `Read 18 of 24 campaigns`; `what` names the items in the plural.
   * Any other failure, and every failure elsewhere, is thrown.
   */
  readonly each: <Item, Result>(
    items: readonly Item[],
    read: (item: Item) => Promise<Result>,
    what: string
  ) => Promise<Result[]>;
  /** Adds a note to the answer. The same note is kept once. */
  readonly note: (text: string) => void;
  /** Marks the answer as covering part of the data, with the reason as a note. */
  readonly partial: (reason: string) => void;
  /**
   * Says how many campaigns the insight found, once its campaign listing is
   * read. A run whose least cost for that many is over its cap stops there.
   */
  readonly campaignsFound: (count: number) => void;
  /**
   * The campaign scope the input asks for, or `null` for the whole
   * workspace. `outbound` already reads only what it covers.
   */
  readonly scope: CampaignScope | null;
}

export interface RunOptions extends CapOptions {
  /** Replaces the clock. Meant for tests. */
  readonly now?: number | undefined;
}

/** What every insight has in common, whatever its input and its answer. */
export interface InsightEntry {
  /** The method name on `outbound.insights`, camelCase. */
  readonly key: string;
  /** The tool and CLI name, snake_case. */
  readonly name: string;
  /** Self-contained: a model needs no system prompt to use it. Says what it costs. */
  readonly description: string;
  /** A `z.object()`. Every field has a description and, where it can, a default. */
  readonly inputSchema: ZodObject;
  /** Capabilities the adapter must have. Checked before any request. */
  readonly needs: readonly CapabilityKey[];
  /** What to ask next, for an agent. */
  readonly next: string;
  /** Why the insight cannot answer while the redact plugin masks what it matches on. */
  readonly maskedOut?: MaskedOut | undefined;
  /** What the adapter does not report that the insight needs, beyond a capability. */
  readonly lacks?: Lacks | undefined;
  /** What a run costs, for the default cap and the check before the first request. */
  readonly cost?: InsightCost<never> | undefined;
  /** The input that makes the insight cheaper when lowered, named in cap messages. */
  readonly scales?: string | undefined;
  /** Checks the input and the capabilities, then runs the insight. */
  readonly execute: (
    outbound: OutboundApi,
    input?: Json,
    options?: RunOptions
  ) => Promise<InsightResult<Json>>;
}

/**
 * `Input` is what `run` receives, with every default applied. `Given` is what
 * a caller writes, where a field with a default may be left out.
 */
export interface InsightSpec<Key extends string, Input, Data, Given = Input> {
  readonly key: Key;
  readonly name: string;
  readonly description: string;
  readonly inputSchema: ZodObject & ZodType<Input, Given>;
  readonly needs: readonly CapabilityKey[];
  /**
   * Capabilities this input needs on top of `needs`, when what is read
   * depends on the input, and on what the adapter can do where the
   * insight has more than one way to read it. Checked before any request,
   * like `needs`.
   */
  readonly needsFor?:
    | ((input: Input, capabilities: Capabilities) => readonly CapabilityKey[])
    | undefined;
  readonly next: string;
  /**
   * What makes the insight unable to answer under the redact plugin, for an
   * insight that matches records by a field redact can mask. Checked before
   * any request, and an insight it refuses is not offered as a tool.
   */
  readonly maskedOut?: MaskedOut | undefined;
  /**
   * What the adapter does not report that the insight needs beyond a
   * capability, such as a field its records never fill. Checked before any
   * request, and an insight it refuses is not offered as a tool.
   */
  readonly lacks?: Lacks | undefined;
  /**
   * What a run costs in vendor requests, written once with `price`. It is
   * worked out at the least and the most every read can cost: the most sets
   * the default cap, and a run whose least is over its cap is refused before
   * the first request. Without it the insight has no default cap.
   */
  readonly cost?: InsightCost<Input> | undefined;
  /** The input that makes a run cheaper when lowered, such as `max_campaigns`. */
  readonly scales?: (keyof Input & string) | undefined;
  /**
   * `false` for an insight whose answer means nothing over part of the
   * data. By default a request cap that stops `context.all` or
   * `context.each` part way keeps what they read, and the answer comes back
   * with `complete: false` and a note naming the cap, instead of throwing
   * away the requests already spent; with `false` the run fails with
   * `RateLimited` instead.
   */
  readonly partialOnCap?: boolean | undefined;
  readonly run: (context: InsightContext, input: Input) => Promise<Data>;
}

export interface InsightDefinition<
  Key extends string = string,
  Input = never,
  Data = Json,
  Given = Input,
> extends InsightEntry {
  readonly key: Key;
  readonly inputSchema: ZodObject & ZodType<Input, Given>;
  readonly run: (context: InsightContext, input: Input) => Promise<Data>;
  readonly cost?: InsightCost<Input> | undefined;
  /** Never set. It carries the caller's input type to `outbound.insights`. */
  readonly given?: Given;
}

const RANK: Readonly<Record<Evidence, number>> = {
  derived: 2,
  exact: 0,
  sampled: 1,
};

interface Tracker {
  /** All but the calendar, which is set once the run's input and reads are known. */
  readonly context: Omit<InsightContext, keyof DayZones>;
  readonly meta: () => Omit<InsightMeta, "computedAt" | "provider">;
  /** Marks the answer as derived. */
  readonly derived: () => void;
  /** `true` once a read a request cap stopped was kept out of the answer. */
  readonly absorbed: () => boolean;
  /** `context.all` that never keeps a listing a cap cut short, for a lookup that must see every record. */
  readonly strictAll: InsightContext["all"];
}

const ageNote = (oldest: number, now: number): string => {
  const minutes = Math.max(1, Math.round((now - oldest) / 60_000));

  let age = `${Math.round(minutes / 1440)} days`;

  if (minutes < 60) {
    age = `${minutes} ${minutes === 1 ? "minute" : "minutes"}`;
  } else if (minutes < 2880) {
    age = `${Math.round(minutes / 60)} hours`;
  }

  return `Some of the data behind this answer was served from a cache or store, not read from the vendor. The oldest was fetched ${age} ago, at ${new Date(oldest).toISOString()}.`;
};

/**
 * The earlier of `oldest` and when this read was fetched, when it came from a
 * cache or a store: it made no request and was fetched before the run began.
 * A read that asked the vendor is fresh.
 */
const olderOf = (
  oldest: number | undefined,
  meta: ResultMeta,
  now: number
): number | undefined => {
  const fetched = Date.parse(meta.fetchedAt);

  if (meta.requests !== 0 || fetched >= now) {
    return oldest;
  }

  return oldest === undefined ? fetched : Math.min(oldest, fetched);
};

type ReadMeta = Omit<
  InsightMeta,
  "computedAt" | "oldestFetchedAt" | "provider"
>;

/** Only an answer that used older reads carries an age. */
const withAge = (
  meta: ReadMeta,
  oldest: number | undefined,
  now: number
): Omit<InsightMeta, "computedAt" | "provider"> =>
  oldest === undefined
    ? meta
    : {
        ...meta,
        notes: [...meta.notes, ageNote(oldest, now)],
        oldestFetchedAt: new Date(oldest).toISOString(),
      };

const track = (cap: RunCap, now: number, partialOnCap: boolean): Tracker => {
  const { outbound } = cap;
  const notes: string[] = [];
  let requests = 0;
  let evidence: Evidence = "exact";
  let complete = true;
  let stale = false;
  let absorbed = false;
  let oldest: number | undefined;

  // What stopped the read when a request cap did and the read may keep what it got.
  const keptWhen =
    (allowed: boolean) =>
    (cause: unknown): string | undefined => {
      const reached = allowed ? cap.capReached(cause) : undefined;

      absorbed ||= reached !== undefined;

      return reached;
    };

  const note = (text: string): void => {
    if (!notes.includes(text)) {
      notes.push(text);
    }
  };

  const seen = (meta: ResultMeta | undefined): void => {
    if (meta === undefined) {
      return;
    }

    requests += meta.requests;
    stale ||= meta.stale;
    oldest = olderOf(oldest, meta, now);

    evidence = RANK[meta.evidence] > RANK[evidence] ? meta.evidence : evidence;

    for (const text of meta.notes) {
      note(text);
    }
  };

  const partial = (reason: string): void => {
    complete = false;
    note(reason);
  };

  // Where each per-record cap's one note sits in `notes`, and how many stops it counts.
  const perStops = new Map<string, { readonly at: number; times: number }>();

  const stopped = (listed: Cap | string | undefined): void => {
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- `listed` is a public argument that is either the old free-text form or a `Cap`
    if (typeof listed !== "object" || listed.per === undefined) {
      partial(stopNote(listed));

      return;
    }

    complete = false;

    const key = JSON.stringify([
      listed.max,
      listed.what,
      listed.input,
      listed.per,
    ]);

    const stop = perStops.get(key) ?? { at: notes.push("") - 1, times: 0 };
    stop.times += 1;
    perStops.set(key, stop);
    notes[stop.at] = capNote(listed, stop.times);
  };

  return {
    absorbed: () => absorbed,
    derived: () => {
      evidence = RANK.derived > RANK[evidence] ? "derived" : evidence;
    },
    strictAll: readsOf({ kept: keptWhen(false), partial, seen, stopped }).all,
    context: {
      ...readsOf({ kept: keptWhen(partialOnCap), partial, seen, stopped }),
      campaignsFound: cap.campaignsFound,
      scope: null,
      note,
      now,
      one: (item) => {
        seen(item.meta);

        return item;
      },
      outbound,
      page: (page) => {
        seen(page.meta);

        if (!page.complete) {
          partial("Only the first page of a listing was read.");
        }

        return page.items;
      },
      partial,
      rows: (stats) => {
        seen(stats.meta);

        return stats.rows;
      },
    },
    // A read that failed, or that a cap stopped part way, recorded no cost,
    // so the run's own count of what it sent is the total.
    meta: () =>
      withAge(
        {
          complete,
          evidence,
          notes: [...notes],
          requests: Math.max(requests, cap.used()),
          stale,
        },
        oldest,
        now
      ),
  };
};

/** The run's calendar, over the reads and notes its answer is tracked by. */
const zonesOf = (
  run: Pick<ZoneRun, "input" | "now" | "reading" | "root" | "scope"> & {
    readonly target: OutboundApi;
  },
  tracker: Tracker
): DayZones => {
  const { target, ...rest } = run;

  return dayZones({
    ...rest,
    campaign: async (id) => tracker.context.one(await target.campaigns.get(id)),
    derived: tracker.derived,
    note: tracker.context.note,
    partial: tracker.context.partial,
  });
};

/** What the run reads through: under a campaign scope, only its campaigns. */
const readingOf = (
  insight: string,
  scope: CampaignScope | null,
  tracker: Tracker,
  now: number
): OutboundApi =>
  scope === null
    ? tracker.context.outbound
    : scopedOutbound(tracker.context.outbound, scope, {
        all: tracker.strictAll,
        insight,
        note: tracker.context.note,
        now,
        one: tracker.context.one,
      });

const execute = async <Key extends string, Input, Data, Given>(
  outbound: OutboundApi,
  spec: InsightSpec<Key, Input, Data, Given>,
  input: Json | undefined,
  options: RunOptions = {}
): Promise<InsightResult<Data>> => {
  // A campaign ref on a combined instance runs the insight on the member it
  // names, so that member's capabilities apply, not what every member shares.
  const target = routedByCampaign(outbound, input);
  const checked = prepare(target, spec, input);
  // A name says which member it is only once it is looked up.
  const later = namesCampaign(target, checked) && target.provider === COMBINED;

  // A name is looked up only when at least one tool can serve the insight,
  // which takes no request to know.
  if (!later || !(await someMemberServes(target, spec, checked))) {
    refuseUnsupported(target, spec, checked);
  }

  // SAFETY: every insight's schema carries the scope's fields, added by defineInsight.
  const scope = scopeOf(checked as never, spec.name);

  await refuseTagless(target, spec.name, scope);

  const cap = runCap(
    target,
    priced(target, spec, checked, scope),
    checked,
    options
  );

  const now = options.now ?? outboundNow(outbound);
  const tracker = track(cap, now, spec.partialOnCap !== false);

  const reading = readingOf(spec.name, scope, tracker, now);

  // A campaign given by name is looked up first, counted like any other read.
  // A name found among part of the campaigns could be another's, so the
  // lookup fails at a cap even where the insight keeps a partial answer.
  const data = await withCampaign(reading, checked, (walk) =>
    tracker.strictAll(walk)
  )
    .then((resolved) => {
      const member = routedByCampaign(reading, resolved);

      if (later) {
        refuseUnsupported(member, spec, resolved);
      }

      const zones = zonesOf(
        { input: resolved, now, reading, root: outbound, scope, target },
        tracker
      );

      return spec.run(
        { ...tracker.context, ...zones, outbound: member, scope },
        resolved
      );
    })
    .catch(cap.failed);

  const short = cap.shortNote();

  // A read the cap stopped and the answer left out already has its note.
  if (short !== undefined && !tracker.absorbed()) {
    tracker.context.partial(short);
  }

  return {
    data,
    insight: spec.name,
    meta: {
      ...tracker.meta(),
      // When the answer was finished, not when the run started.
      computedAt: new Date(options.now ?? outboundNow(outbound)).toISOString(),
      provider: outbound.provider,
    },
  };
};

/**
 * What a caller writes: the insight's own input and the campaign scope. An
 * empty `z.object({})` takes a `Record<string, never>`, which would refuse
 * the scope's keys, so only the scope is added to it.
 */
export type WithScope<Given> = (string extends keyof Given ? unknown : Given) &
  CampaignScopeInput;

/**
 * Defines an insight. The key, the input type and the data type are kept as
 * written, so `outbound.insights` is typed from the definitions. What a
 * caller writes also takes the campaign scope, which every insight accepts.
 */
export const defineInsight = <const Key extends string, Input, Data, Given>(
  given: InsightSpec<Key, Input, Data, Given>
): InsightDefinition<Key, Input, Data, WithScope<Given>> => {
  const spec: InsightSpec<Key, Input, Data, WithScope<Given>> = {
    ...given,
    // SAFETY: the scope's fields are optional, so every input the insight's own schema takes is still taken, and its parsed values keep their types.
    // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- zod's extend gives a new object type that does not overlap the declared Input generic, which the scope's optional fields leave unchanged
    inputSchema: given.inputSchema.extend(
      SCOPE_INPUTS
    ) as unknown as InsightSpec<
      Key,
      Input,
      Data,
      WithScope<Given>
    >["inputSchema"],
  };

  return {
    ...spec,
    execute: async (outbound, input, options) => {
      const result = await execute(outbound, spec, input, options);

      return { ...result, data: toJson(result.data) };
    },
  };
};

/** Checks the input and the capabilities, then runs one insight, keeping its typed answer. */
export const runInsight = <Key extends string, Input, Data, Given>(
  outbound: OutboundApi,
  definition: InsightDefinition<Key, Input, Data, Given>,
  input: Given,
  options: RunOptions = {}
): Promise<InsightResult<Data>> =>
  // SAFETY: an insight's input is a plain object of JSON values, and it is parsed before use.
  execute(outbound, definition, input as Json, options);
