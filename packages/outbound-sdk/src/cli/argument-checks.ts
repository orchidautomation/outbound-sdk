// The checks a command line must pass before its command runs: an option or
// a positional argument the command does not take is refused, never ignored.

import { replyCategorySchema } from "../internal/entities.ts";
import { OutboundError } from "../internal/errors.ts";
import { didYouMean } from "./suggest.ts";

/** The options every command takes. */
export const GLOBAL_FLAGS = [
  "cache",
  "compact",
  "config",
  "keys-file",
  "fail-on-findings",
  "help",
  "max-requests",
  "no-redact",
  "provider",
  "raw",
  "redact",
];

/** Refuses an option the command does not take, instead of ignoring it. */
export const checkFlags = (
  name: string,
  flags: readonly string[],
  given: readonly string[]
): void => {
  const stray = given.find(
    (flag) => !GLOBAL_FLAGS.includes(flag) && !flags.includes(flag)
  );

  if (stray !== undefined) {
    const hint =
      stray === "env-file" || stray === "env-file-if-exists"
        ? ` The key file flag is --keys-file; Node reads --${stray} itself, before outbound runs, so outbound never takes it.`
        : didYouMean(stray, [...flags, ...GLOBAL_FLAGS], "--");

    throw new OutboundError(
      "Invalid",
      `--${stray} is not an option of ${name}${hint === "" ? "" : `.${hint}`}`
    );
  }
};

const noArgumentHint = (name: string, first: string): string => {
  switch (name) {
    case "leads":
    case "webhooks": {
      return ` Did you mean --campaign ${first}?`;
    }

    case "replies": {
      return replyCategorySchema.safeParse(first).success
        ? ` Did you mean --category ${first}?`
        : ` Did you mean --campaign ${first}?`;
    }

    case "stats": {
      return ' For one campaign\'s numbers run "campaign <id> --stats"; --scope campaign gives a row per campaign.';
    }

    default: {
      return "";
    }
  }
};

/**
 * Refuses a positional argument the command does not take. Ignoring it would
 * answer a different question, such as the whole workspace's numbers for
 * `stats <campaign>`, and still call the answer exact.
 */
export const checkPositionals = (
  name: string,
  most: number,
  given: readonly string[]
): void => {
  const [first = ""] = given;

  if (given.length <= most) {
    return;
  }

  throw new OutboundError(
    "Invalid",
    most === 0
      ? `${name} takes no argument, but was given "${first}".${noArgumentHint(name, first)}`
      : `${name} takes one argument, not ${given.length}: ${given.map((each) => `"${each}"`).join(", ")}`
  );
};
