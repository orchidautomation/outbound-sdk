// A campaign or list given by name instead of by ref or id. Every tool, every
// insight and the CLI take a `campaign` the same way: a ref or a vendor id is
// ids are used as given; digit-only campaign ids are checked against exact
// names to catch collisions. Other values are looked up in the whole listing.

import { z } from "zod";

import { foldCampaignName } from "../internal/campaign-name.ts";
import { OutboundError } from "../internal/errors.ts";
import type { ListAll, OutboundApi } from "../internal/outbound/api.ts";
import { parseRef } from "../internal/ref.ts";

const COMBINED = "combined";

const UUID = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/iu;

const DIGITS = /^\d+$/u;

/**
 * The form of a campaign or list id at each vendor, from the vendor's API
 * reference (docs/research/<provider>.md): Instantly ids are UUIDs, and
 * Smartlead, EmailBison and HeyReach ids are numbers. Text of another form
 * would be refused by the vendor, so it is read as a name.
 */
const ID_FORMS: ReadonlyMap<string, RegExp> = new Map([
  ["emailbison", DIGITS],
  ["heyreach", DIGITS],
  ["instantly", UUID],
  ["smartlead", DIGITS],
]);

/**
 * Whether `value` is surely a ref or an id, so it is used with no lookup: a
 * ref, an id in the vendor's documented form, or, on an instance whose id
 * form is not known (a test adapter, your own adapter), any text without a
 * space, as before names were accepted. On a combined instance only a ref
 * is: a bare id names no member, so it is looked up like a name.
 */
export const isIdentifier = (outbound: OutboundApi, value: string): boolean => {
  if (parseRef(value) !== null) {
    return true;
  }

  if (outbound.provider === COMBINED) {
    return false;
  }

  const form = ID_FORMS.get(outbound.provider);

  return form === undefined ? !/\s/u.test(value) : form.test(value);
};

interface Named {
  readonly name: string | null;
  readonly ref: string;
  readonly sourceId: string;
}

/** How many candidates an ambiguous name lists. */
const SHOWN = 10;

const listed = (matches: readonly Named[]): string => {
  const shown = matches
    .slice(0, SHOWN)
    .map((match) => `"${match.name ?? ""}" (${match.ref})`)
    .join(", ");

  return matches.length > SHOWN
    ? `${shown} and ${matches.length - SHOWN} more`
    : shown;
};

/** Whether one of the words of `name` begins with `wanted`, so "ug" finds "UG founders" but not "Mug". */
const wordStarts = (name: string, wanted: string): boolean =>
  name.startsWith(wanted) ||
  name.split(/[^\p{L}\p{N}]+/u).some((word) => word.startsWith(wanted));

/** Says a name matched only part of a record's name, with what it matched. */
export type OnPartial = (line: string) => void;

/**
 * What `value` names among `records`: the record whose id it is, by its ref;
 * else the record whose name it is, ignoring case and outer spaces; else the
 * only one with a word that begins with it; else the only one whose name
 * contains it; else `undefined`. Each kind of match is tried only when the
 * one before found nothing. Two or more that match, such as one id in two
 * tools of a combined instance, are refused with the candidates, never
 * guessed.
 */
const pick = (
  records: readonly Named[],
  value: string,
  what: string,
  onPartial?: OnPartial
): string | undefined => {
  const wanted = foldCampaignName(value.trim());

  const nameOf = (record: Named) =>
    foldCampaignName((record.name ?? "").trim());

  const byId = records.filter((record) => record.sourceId === value);
  const exact = records.filter((record) => nameOf(record) === wanted);

  const words = records.filter((record) => wordStarts(nameOf(record), wanted));

  const whole = [byId, exact].find((found) => found.length > 0);

  const matches =
    whole ??
    (words.length > 0 ? words : undefined) ??
    records.filter((record) => nameOf(record).includes(wanted));

  if (matches.length > 1) {
    throw new OutboundError(
      "Invalid",
      `${matches.length} ${what}s match "${value}": ${listed(matches)}. Give the full name, or the ref, which also skips reading every ${what} to find it`
    );
  }

  const [match] = matches;

  // Another record's numbers must not pass for the one asked about unsaid.
  if (match !== undefined && whole === undefined) {
    const how = words.length > 0 ? "a word of its name" : "part of its name";

    onPartial?.(
      `${what} "${value}" matched "${match.name ?? ""}" (${match.ref}) by ${how}; give the full name or the ref to name it exactly`
    );
  }

  return match?.ref;
};

/** Reads a whole listing. An insight passes its own, which counts the requests. */
export type ReadAll = <Item>(walk: ListAll<Item>) => Promise<Item[]>;

const toArray: ReadAll = (walk) => walk.toArray();

/**
 * `value` as given when it is surely an id; else what the listing says it
 * names. Nothing found is refused here only where the vendor would refuse it
 * too, text that cannot be its id; elsewhere it is passed on as an id, as
 * before names were accepted.
 */
const resolve = async (
  outbound: OutboundApi,
  value: string,
  what: string,
  records: () => Promise<Named[]>,
  onPartial?: OnPartial
): Promise<string> => {
  const numericCampaign =
    what === "campaign" &&
    ID_FORMS.get(outbound.provider) === DIGITS &&
    DIGITS.test(value);

  if (isIdentifier(outbound, value) && !numericCampaign) {
    return value;
  }

  const all = await records();

  if (numericCampaign) {
    const idMatch = all.find((record) => record.sourceId === value);

    const exactNames = all.filter(
      (record) =>
        foldCampaignName((record.name ?? "").trim()) === foldCampaignName(value)
    );

    const conflictingNames = exactNames.filter(
      (record) => record.ref !== idMatch?.ref
    );

    if (idMatch !== undefined && conflictingNames.length > 0) {
      throw new OutboundError(
        "Invalid",
        `Campaign "${value}" matches both campaign id ${idMatch.ref} and name ${listed(conflictingNames)}. Give the campaign's ref to disambiguate`
      );
    }

    if (idMatch !== undefined) {
      return value;
    }

    if (exactNames.length > 1) {
      throw new OutboundError(
        "Invalid",
        `${exactNames.length} campaign names match "${value}": ${listed(exactNames)}. Give the ref`
      );
    }

    const [exactName] = exactNames;

    if (exactName !== undefined) {
      return exactName.ref;
    }

    // A vendor may expose an id through get-by-id without listing it, so keep
    // id-shaped inputs when the campaign listing has no exact name match.
    return value;
  }

  const found = pick(all, value, what, onPartial);

  if (found !== undefined) {
    return found;
  }

  if (ID_FORMS.has(outbound.provider) || outbound.provider === COMBINED) {
    throw new OutboundError(
      "NotFound",
      `No ${what} has the id or name "${value}". Give its ref or id, or list the ${what}s to find it`
    );
  }

  return value;
};

/** A campaign's ref or id as given, or the ref of the campaign it names. */
export const resolveCampaign = (
  outbound: OutboundApi,
  value: string,
  read: ReadAll = toArray,
  onPartial?: OnPartial
): Promise<string> =>
  resolve(
    outbound,
    value,
    "campaign",
    () => read(outbound.campaigns.listAll()),
    onPartial
  );

/** A lead list's ref or id as given, or the ref of the list it names. */
export const resolveList = (
  outbound: OutboundApi,
  value: string,
  onPartial?: OnPartial
): Promise<string> =>
  resolve(
    outbound,
    value,
    "list",
    () => toArray(outbound.lists.listAll()),
    onPartial
  );

// The one field read from any tool's or insight's input.
const withCampaignField = z.looseObject({ campaign: z.string() });

/** Whether the input's `campaign` is a name, which costs a campaign listing to look up. */
export const namesCampaign = <Input>(
  outbound: OutboundApi,
  input: Input
): boolean => {
  const parsed = withCampaignField.safeParse(input);

  return parsed.success && !isIdentifier(outbound, parsed.data.campaign);
};

/**
 * Where a read of this input goes: on a combined instance whose `campaign`
 * is a ref, the member that ref names, so what that member supports applies
 * rather than what every member does. Anything else stays on `outbound`; a
 * ref of no member is refused later, by the read it reaches.
 */
export const routedByCampaign = <Input>(
  outbound: OutboundApi,
  input: Input
): OutboundApi => {
  const parsed = withCampaignField.safeParse(input);
  const parts = parsed.success ? parseRef(parsed.data.campaign) : null;

  if (outbound.provider !== COMBINED || parts === null) {
    return outbound;
  }

  try {
    return outbound.workspace(`${parts.provider}:${parts.workspaceId}`);
  } catch (error) {
    if (OutboundError.is(error) && error.code === "NotFound") {
      return outbound;
    }

    throw error;
  }
};

/** The input with its `campaign`, when it is text, resolved to a ref or id. */
export const withCampaign = async <Input>(
  outbound: OutboundApi,
  input: Input,
  read: ReadAll = toArray,
  onPartial?: OnPartial
): Promise<Input> => {
  const parsed = withCampaignField.safeParse(input);

  if (!parsed.success) {
    return input;
  }

  const given = parsed.data.campaign;
  const campaign = await resolveCampaign(outbound, given, read, onPartial);

  // SAFETY: only `campaign` changes, from one string to another.
  return campaign === given ? input : ({ ...parsed.data, campaign } as Input);
};
