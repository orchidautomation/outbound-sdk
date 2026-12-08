// `outbound native [name]`: the catalog, or one of the vendor's own reads,
// refused in the CLI's words when the name is unknown, since the SDK's own
// error names its API. With `--all` a cursor-paged read is walked to its last
// page, or to a cap, and printed as a listing.

import { OutboundError } from "../internal/errors.ts";
import { isJsonObject, toJson } from "../internal/json.ts";
import type { JsonObject } from "../internal/json.ts";
import type { OutboundApi } from "../internal/outbound/api.ts";
import type { Printed } from "./envelope.ts";
import { count, parseInput, text } from "./inputs.ts";
import type { CommandInput } from "./inputs.ts";
import { listingOf } from "./listing.ts";
import { didYouMean } from "./suggest.ts";

// Options that only mean something while walking.
const WALK_FLAGS = ["cursor", "jsonl", "max-pages", "max-records"] as const;

/** A cap flag as a count, or `undefined` when it was not given. */
const cap = (input: CommandInput, name: string): number | undefined =>
  text(input, name) === undefined ? undefined : count(input, name, 1);

const knownName = (outbound: OutboundApi, name: string): void => {
  const known = Object.keys(outbound.native.catalog);

  // An adapter with no native reads is still refused by the SDK, as Unsupported.
  if (outbound.capabilities.native && !known.includes(name)) {
    throw new OutboundError(
      "Invalid",
      `${outbound.provider} has no native read "${name}".${didYouMean(name, known)} Run "outbound native" to list them`
    );
  }
};

const refuseStrayFlags = (input: CommandInput, walking: boolean): void => {
  if (walking) {
    return;
  }

  const stray = WALK_FLAGS.find((flag) => input.flags[flag] !== undefined);

  if (stray !== undefined) {
    throw new OutboundError("Invalid", `--${stray} needs --all`);
  }
};

const walked = (
  outbound: OutboundApi,
  name: string,
  params: JsonObject,
  input: CommandInput
): Promise<Printed> => {
  const max = cap(input, "max-records");
  const pages = cap(input, "max-pages");

  const stopFor = (records: number): string =>
    max !== undefined && records >= max
      ? `, the --max-records ${max} cap; more exist.`
      : `, the --max-pages ${pages} cap; more exist.`;

  return listingOf(
    outbound.native.readAll(name, params, {
      cursor: text(input, "cursor"),
      max,
      pages,
    }),
    input,
    { key: "id", many: "items", one: "item" },
    { stopFor }
  );
};

/** The catalog with no name; with one, that read: once, or with `--all` every page. */
export const nativeCommand = async (
  outbound: OutboundApi,
  input: CommandInput
): Promise<Printed> => {
  const [name] = input.positionals;
  const all = input.flags.all === true;

  if (name === undefined) {
    if (all) {
      throw new OutboundError("Invalid", "--all needs the name of a read");
    }

    return toJson(outbound.native.catalog);
  }

  refuseStrayFlags(input, all);
  knownName(outbound, name);
  const given = parseInput(text(input, "input"));

  if (!isJsonObject(given)) {
    throw new OutboundError("Invalid", "--input must be a JSON object");
  }

  return all
    ? walked(outbound, name, given, input)
    : toJson(await outbound.native.read(name, given));
};
