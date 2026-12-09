// The command line: parsed, checked against the command it names, and the
// help it prints.

import { parseArgs } from "node:util";

import { OutboundError } from "../internal/errors.ts";
import { checkFlags, checkPositionals } from "./argument-checks.ts";
import { COMMANDS } from "./commands.ts";
import type { CommandSpec } from "./commands.ts";
import { OPTIONS } from "./options.ts";
import { didYouMean } from "./suggest.ts";
import { STANDALONE } from "./update.ts";

const GLOBAL_HELP = [
  "Options:",
  "  --provider <id>          the adapter to use, or all for every provider whose key is set (default: OUTBOUND_SDK_PROVIDER)",
  "  --compact                print JSON on one line",
  "  --fail-on-findings       exit 4 when an answer contains findings",
  "  --raw                    keep each record's raw vendor payload (left out by default)",
  "  --env-file <file>        read provider keys from this private env file (mode 600) when the environment lacks them, instead of the default file",
  "  --config <file>          load plugins and adapter(s) from a file exported with defineConfig()",
  "  --redact                 mask personal fields (on by default for mcp)",
  "  --no-redact              do not mask personal fields, even for mcp",
  "  --cache <seconds>        reuse an answer for this long, within this process (for mcp; use a config-file store to persist)",
  "  --max-requests <n>       the most vendor requests one command, or one MCP tool call, may make",
  "",
  "DATE is a day, YYYY-MM-DD, or an ISO 8601 date and time such as 2026-11-10T09:00:00Z; --from and --to count the UTC day it falls on.",
  "Each adapter reads its own key from the environment, for example INSTANTLY_API_KEY, else from ~/.config/outbound/env (or $XDG_CONFIG_HOME/outbound/env).",
  "OUTBOUND_REDACT_KEY, a secret of at least 32 characters, gives redact the same tokens in every run.",
];

/** Every command with its options, then the options every command takes. */
const helpText = (): string =>
  [
    "outbound: read-only access to outbound sending tools",
    "",
    "Set up your coding agents with the skills and the MCP server:",
    "    npm i -g outbound-sdk && outbound install   # the CLI and the skills",
    "    npx -y outbound-sdk install                 # or the same, with no global CLI",
    "",
    "Usage: outbound <command> [options]",
    "",
    "  providers",
    "  doctor [--card]          which vendor keys are set and whether each works: one read per key; never prints a key",
    ...[...COMMANDS.values()].map((command) => `  ${command.help}`),
    "  mcp [--tools a,b,...] [--time-budget <seconds>]",
    "                           start a local MCP server on stdio (redact is on); --tools offers only the tools named;",
    "                           --time-budget is how long one tool call may take before it answers with what it read (default: 50)",
    "  install [--agent claude|codex] [--project] [--dry-run] [--force] [--json]",
    "                           set up the skills and the MCP server in every coding agent on the PATH: the plugin in Claude Code,",
    "                           skill folders and codex mcp add in Codex; writes only local agent config, never anything at a vendor",
    "  version                  print the installed version (also --version, -v)",
    "  update                   check npm for a newer version and say how to get it",
    "",
    ...GLOBAL_HELP,
  ].join("\n");

/** One command's options, then the options every command takes. */
const commandHelp = (command: CommandSpec): string =>
  [`Usage: outbound ${command.help}`, "", ...GLOBAL_HELP].join("\n");

const STRING_OPTIONS: ReadonlySet<string> = new Set(
  Object.entries(OPTIONS).flatMap(([name, option]) =>
    option.type === "string" ? [`--${name}`] : []
  )
);

/**
 * `--limit -5` as `--limit=-5`, so a negative number is checked as the
 * option's value and refused with the option's own message. parseArgs would
 * otherwise refuse it as an ambiguous option, in words of its own.
 */
const joinNegatives = (argv: readonly string[]): string[] => {
  const joined: string[] = [];

  for (const arg of argv) {
    const option = joined.at(-1);

    if (
      option !== undefined &&
      STRING_OPTIONS.has(option) &&
      /^-\d/u.test(arg)
    ) {
      joined[joined.length - 1] = `${option}=${arg}`;
    } else {
      joined.push(arg);
    }
  }

  return joined;
};

const PARSE_ERROR = /^ERR_PARSE_ARGS_/u;

const isParseError = (error: unknown): error is Error & { code: string } =>
  error instanceof Error &&
  "code" in error &&
  typeof error.code === "string" &&
  PARSE_ERROR.test(error.code);

// What parseArgs still refuses, such as an option given no value, as one line
// of the CLI's own `Invalid`.
const parseStrict = (argv: readonly string[]) => {
  try {
    return parseArgs({
      allowPositionals: true,
      args: [...argv],
      options: OPTIONS,
    });
  } catch (error) {
    if (!isParseError(error)) {
      throw error;
    }

    const [line = error.message] = error.message.split("\n");

    throw new OutboundError("Invalid", line, { cause: error });
  }
};

export interface Parsed {
  readonly name: string | undefined;
  readonly rest: readonly string[];
  readonly values: ReturnType<typeof parseStrict>["values"];
  /** The help to print instead of running anything. */
  readonly help: string | undefined;
}

const helpFor = (name: string | undefined, asked: boolean) => {
  const command = name === undefined ? undefined : COMMANDS.get(name);

  if (name === undefined || name === "help" || (asked && !command)) {
    return helpText();
  }

  return asked && command ? commandHelp(command) : undefined;
};

/**
 * The arguments, checked against the command they name: a flag it does not
 * take is refused with the command's name, never ignored.
 */
export const parse = (given: readonly string[]): Parsed => {
  const argv = joinNegatives(given);

  const loose = parseArgs({
    allowPositionals: true,
    args: [...argv],
    options: OPTIONS,
    strict: false,
    tokens: true,
  });

  const [name] = loose.positionals;
  const command = name === undefined ? undefined : COMMANDS.get(name);
  const named = name !== undefined && name !== "help";

  if (named && !command && !STANDALONE.has(name)) {
    throw new OutboundError(
      "Invalid",
      `Unknown command "${name}".${didYouMean(name, [...COMMANDS.keys(), ...STANDALONE.keys(), "help", "providers"])} Run "outbound help"`
    );
  }

  if (named) {
    checkFlags(
      name,
      command?.flags ?? STANDALONE.get(name) ?? [],
      loose.tokens.flatMap((token) =>
        token.kind === "option" ? [token.name] : []
      )
    );
  }

  const { positionals, values } = parseStrict(argv);

  if (named && values.help !== true) {
    checkPositionals(name, command?.positionals ?? 0, positionals.slice(1));
  }

  return {
    help: helpFor(name, values.help === true),
    name,
    rest: positionals.slice(1),
    values,
  };
};
