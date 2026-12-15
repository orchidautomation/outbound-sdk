// A listing as a command prints it: its records, and whether `--limit`
// stopped the walk while more exist. People read that on stderr; the envelope
// has it in `meta.complete`, `meta.cursor` and `meta.notes`: on stdout, or with
// `--jsonl` as the last line on stderr.
// With `--jsonl` each record is written as one line as its page arrives,
// so a walk of any size never sits in memory.

import type { Reply } from "../internal/entities.ts";
import { OutboundError } from "../internal/errors.ts";
import { toJson } from "../internal/json.ts";
import type { Json } from "../internal/json.ts";
import { plural } from "../internal/numbers.ts";
import type { ListAll } from "../internal/outbound/api.ts";
import {
  countReplies,
  describeReplyCounts,
  repliesByPerson,
  repliesOfFirstPeople,
} from "../internal/reply-people.ts";
import { Answer } from "./envelope.ts";
import type { Coverage, Walked } from "./envelope.ts";

export interface ListingInput {
  readonly note: (text: string) => void;
  readonly flags: Readonly<Record<string, string | boolean | undefined>>;
  /** Writes one record to stdout as a JSON line. */
  readonly emit?: ((record: Json) => void) | undefined;
}

/**
 * The failure, carrying where the walk can resume and what it had read.
 * `cursor` follows what reached stdout: past the streamed records, or where
 * the walk began when its records were held back and never printed.
 */
const resumable = (
  error: OutboundError,
  walk: ListAll<unknown>,
  items: readonly unknown[],
  cursor: string | undefined
): OutboundError =>
  new OutboundError(error.code, error.message, {
    aborted: error.aborted,
    cause: error,
    limit: error.limit,
    partial: {
      cursor,
      items,
      requests: walk.meta?.requests ?? 0,
    },
    permanent: error.permanent,
    provider: error.provider,
    retryAfterMs: error.retryAfterMs,
    status: error.status,
    timedOut: error.timedOut,
  });

interface Names {
  readonly one: string;
  readonly many?: string | undefined;
  /** The field a caller dedupes on when records repeat. Defaults to `ref`. */
  readonly key?: string | undefined;
}

interface Stopped {
  /** What stopped the walk, after "Stopped at 4 items". */
  readonly stop?: string | undefined;
  /** The same, from how many records were read: for caps that differ by count. */
  readonly stopFor?: ((records: number) => string) | undefined;
}

/** The two notes of a walk that stopped while more exist: where, and how to resume. */
const stoppedNotes = (
  names: Names,
  options: Stopped,
  where: { readonly records: number; readonly repeats: number },
  cursor: string | undefined
): string[] => {
  const { records, repeats } = where;

  const resume =
    cursor === undefined
      ? "To resume, run it again without --cursor"
      : `To resume, pass --cursor ${cursor}`;

  const stop =
    options.stopFor?.(records) ??
    options.stop ??
    "; more exist. Pass --limit to read more.";

  return [
    `Stopped at ${plural(records, names.one, names.many)}${stop}`,
    repeats === 0
      ? `${resume}.`
      : `${resume}; the first ${plural(repeats, "record")} it reads ${repeats === 1 ? "was" : "were"} printed already, so dedupe on ${names.key ?? "ref"}.`,
  ];
};

/**
 * Every record of a walk, or with `stream` each one written as it arrives.
 * When `--limit` stopped it while more exist, a note on stderr says so and
 * where to resume. `one` and `many` name a record; `stop` says what
 * stopped the walk and what to do.
 */
const listed = async <Item>(
  walk: ListAll<Item>,
  input: ListingInput,
  names: Names,
  options: Stopped & {
    readonly stream: boolean;
    /** Sees every record as it arrives, streamed or held. */
    readonly observe?: ((item: Item) => void) | undefined;
  }
): Promise<{
  readonly items: Item[];
  readonly coverage: Coverage;
  readonly walked: Walked;
}> => {
  const emit = options.stream ? input.emit : undefined;
  const items: Item[] = [];
  let records = 0;
  // Records handed out from the page the cursor has not moved past yet:
  // resuming from the cursor reads them again.
  let pending = 0;
  let { cursor } = walk;
  const started = cursor;

  try {
    for await (const item of walk) {
      if (walk.cursor !== cursor) {
        ({ cursor } = walk);
        pending = 0;
      }

      records += 1;
      pending += 1;
      options.observe?.(item);

      if (emit === undefined) {
        items.push(item);
      } else {
        emit(toJson(item));
      }
    }
  } catch (error) {
    throw OutboundError.is(error)
      ? resumable(
          error,
          walk,
          items,
          emit === undefined ? started : walk.cursor
        )
      : error;
  }

  const left = walk.meta?.notes ?? [];
  const streamed = emit !== undefined;

  if (!walk.truncated) {
    return {
      coverage: { complete: walk.meta?.complete ?? true, notes: [...left] },
      items,
      walked: { records, streamed },
    };
  }

  const repeats = walk.cursor === cursor ? pending : 0;

  const notes = stoppedNotes(names, options, { records, repeats }, walk.cursor);

  for (const note of notes) {
    input.note(note);
  }

  return {
    coverage: { complete: false, notes: [...left, ...notes] },
    items,
    walked: {
      cursor: walk.cursor,
      records,
      repeats,
      streamed,
      truncated: true,
    },
  };
};

const streams = (input: ListingInput): boolean => input.flags.jsonl === true;

export const listing = <Item>(
  walk: ListAll<Item>,
  input: ListingInput,
  one: string,
  many?: string,
  stop?: string
): Promise<Answer> => listingOf(walk, input, { many, one }, { stop });

/** A listing with the full say: what to call a record, how to dedupe, and what stopped it. */
export const listingOf = async <Item>(
  walk: ListAll<Item>,
  input: ListingInput,
  names: Names,
  stopped: Stopped,
  observe?: (item: Item) => void
): Promise<Answer> => {
  const { coverage, items, walked } = await listed(walk, input, names, {
    ...stopped,
    observe,
    stream: streams(input),
  });

  return new Answer(toJson(items), coverage, true, walked);
};

/** The answer with more notes on it. */
export const withNotes = (answer: Answer, notes: readonly string[]): Answer =>
  notes.length === 0
    ? answer
    : new Answer(
        answer.value,
        { ...answer.coverage, notes: [...notes, ...answer.coverage.notes] },
        answer.list,
        answer.walked,
        answer.text
      );

/** The most records a listing reads for a time window when no --limit is given. */
export const WINDOW_LIMIT = 2000;

/** What stops a `--since` walk that read up to WINDOW_LIMIT. */
export const WINDOW_STOP =
  ", the most a --since window reads without --limit; more exist. Pass --limit to read more, or a later --since.";

const listedByPerson = async (
  walk: ListAll<Reply>,
  input: ListingInput,
  peopleLimit: number,
  windowed: boolean
): Promise<Answer> => {
  const start = walk.cursor;
  const replies: Reply[] = [];
  let records = 0;

  const trackReplies = async function* trackReplies(): AsyncGenerator<Reply> {
    for await (const reply of walk) {
      records += 1;
      replies.push(reply);
      yield reply;
    }
  };

  let grouped: {
    readonly replies: Reply[];
    readonly morePeople: boolean;
  };

  try {
    grouped = await repliesOfFirstPeople(trackReplies(), peopleLimit);
  } catch (error) {
    if (OutboundError.is(error)) {
      throw resumable(error, walk, repliesByPerson(replies), start);
    }

    throw error;
  }

  const counted = `${describeReplyCounts(countReplies(grouped.replies))}.`;
  let stopped: string | undefined;

  if (grouped.morePeople) {
    stopped = windowed
      ? `Stopped at ${plural(peopleLimit, "person")}, the most a --since window reads without --limit; more people replied. Pass --limit to read more, or a later --since.`
      : `Stopped at ${plural(peopleLimit, "person")} (limit); more people replied.`;
  }

  const notes = [
    ...(walk.meta?.notes ?? []),
    ...(stopped === undefined ? [] : [stopped]),
    counted,
  ];

  const complete =
    !grouped.morePeople && !walk.truncated && (walk.meta?.complete ?? true);

  if (stopped !== undefined) {
    input.note(stopped);
  }

  input.note(counted);

  const walked: Walked = complete ? { records } : { records, truncated: true };

  return new Answer(
    toJson(repliesByPerson(grouped.replies)),
    { complete, notes },
    true,
    walked
  );
};

/**
 * Replies, one record per message or, `byPerson`, one row per person. A note
 * says how many people sent them, since each record is a message. A
 * `windowed` walk read up to WINDOW_LIMIT, and its stop note says so. Rows
 * per person need every reply first, so they are never streamed.
 */
export const listedReplies = async (
  walk: ListAll<Reply>,
  input: ListingInput,
  byPerson: boolean,
  windowed = false,
  peopleLimit?: number
): Promise<Answer> => {
  if (byPerson && peopleLimit !== undefined) {
    return listedByPerson(walk, input, peopleLimit, windowed);
  }

  const { coverage, items, walked } = await listed(
    walk,
    input,
    { many: "replies", one: "reply" },
    {
      stop: windowed ? WINDOW_STOP : undefined,
      stream: streams(input) && !byPerson,
    }
  );

  if (walked.streamed === true) {
    return new Answer([], coverage, true, walked);
  }

  const counted = `${describeReplyCounts(countReplies(items))}.`;
  input.note(counted);

  return new Answer(
    toJson(byPerson ? repliesByPerson(items) : items),
    { ...coverage, notes: [...coverage.notes, counted] },
    true,
    walked
  );
};
