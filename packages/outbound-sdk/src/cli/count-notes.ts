// The notes that say what a reply figure counts. A stats row's `replied` is
// people on one tool and messages on another, and a lead's `replied` is the
// vendor's own flag, so a bare number does not say which to report.

import { describeCountUnits } from "../internal/count-units.ts";
import type { Lead } from "../internal/entities.ts";
import { plural } from "../internal/numbers.ts";
import type {
  ListAll,
  OutboundApi,
  StatsResult,
} from "../internal/outbound/api.ts";
import { Answer } from "./envelope.ts";
import { listingOf } from "./listing.ts";
import type { ListingInput } from "./listing.ts";

/**
 * The stats result with one sentence per provider in its rows added to
 * `meta.notes`, and the same sentences written to stderr. No row changes.
 * Without rows there is nothing to label, so no note.
 */
export const withCountNotes = (
  outbound: Pick<OutboundApi, "countUnits">,
  result: StatsResult,
  note: (text: string) => void
): StatsResult => {
  const providers = [...new Set(result.rows.map((row) => row.provider))];

  const notes = providers.map((provider) =>
    describeCountUnits(provider, outbound.countUnits[provider])
  );

  for (const sentence of notes) {
    note(sentence);
  }

  return notes.length === 0
    ? result
    : {
        ...result,
        meta: { ...result.meta, notes: [...result.meta.notes, ...notes] },
      };
};

export interface RepliedLeads {
  readonly observe: (lead: Lead) => void;
  /** The note, written to stderr and returned for the answer; none when no lead replied. */
  readonly note: () => string[];
}

/**
 * Counts the leads of a listing as they arrive, held or streamed, and says
 * once what `replied` means when at least one of them has `replied: true`.
 */
export const repliedLeads = (write: (text: string) => void): RepliedLeads => {
  let listed = 0;
  let replied = 0;

  return {
    note: () => {
      const sentence = repliedLeadsNote(replied, listed);

      if (sentence === undefined) {
        return [];
      }

      write(sentence);

      return [sentence];
    },
    observe: (lead) => {
      listed += 1;

      if (lead.replied === true) {
        replied += 1;
      }
    },
  };
};

/**
 * What `replied` means on a lead, said once for a listing that holds at least
 * one lead with `replied: true`. `undefined` when none has.
 */
export const repliedLeadsNote = (
  replied: number,
  listed: number
): string | undefined =>
  replied === 0
    ? undefined
    : `${replied} of ${plural(listed, "lead")} ${replied === 1 ? "has" : "have"} replied: true. replied is the vendor's own flag on the lead, not counted from reply messages; \`outbound replies\` lists the reply messages the tool's inbox holds, which can cover fewer leads (automatic replies, emails the tool no longer lists, replies matched to no lead).`;

/**
 * A listing of leads, with the note saying what `replied` means when a listed
 * lead has `replied: true`. Counted as the leads arrive, so `--jsonl` still
 * streams; the note goes to stderr and into the answer's notes.
 */
export const listedLeads = async (
  walk: ListAll<Lead>,
  input: ListingInput,
  stop: string | undefined
): Promise<Answer> => {
  const replied = repliedLeads(input.note);

  const answer = await listingOf(
    walk,
    input,
    { one: "lead" },
    { stop },
    replied.observe
  );

  // After the walk's own notes, in the order they reached stderr.
  const notes = replied.note();

  return new Answer(
    answer.value,
    { ...answer.coverage, notes: [...answer.coverage.notes, ...notes] },
    answer.list,
    answer.walked,
    answer.text
  );
};
