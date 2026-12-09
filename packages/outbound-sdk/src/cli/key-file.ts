// Where the CLI finds a provider's key: the environment first, then a private
// env file. `--keys-file <path>` names one; without the flag the default file,
// `$XDG_CONFIG_HOME/outbound/env` or `~/.config/outbound/env`, is the file.
// Coding agents often run in shells that never read a profile, so a key
// written here once is seen by every one of them.
//
// A file is read only when a variable is missing from the environment, and
// only if no group or other permission bit is set on it. Nothing here puts a
// key, or the text of a line, into a message: names, paths, line numbers and
// modes only. The file is never copied into `process.env`, so a child
// process (npm, claude, codex) does not inherit it.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { readEnv } from "../internal/env.ts";
import { OutboundError } from "../internal/errors.ts";
import { PROVIDER_ENV, providers } from "../providers/index.ts";

/** Where a value came from: the environment, or a file and its absolute path. */
export type KeyOrigin =
  | { readonly source: "env"; readonly file: null }
  | { readonly source: "keys-file" | "default-file"; readonly file: string };

/** A file the lookup read, with the names in it that it ignored but that look like ours. */
export interface KeyFileReport {
  readonly file: string;
  readonly ignored: readonly string[];
}

export interface KeyLookup {
  /** The value: the environment, then the file. Throws `Invalid` for a file it refuses. */
  readonly read: (name: string) => string | undefined;
  readonly origin: (name: string) => KeyOrigin | undefined;
  /** Where the default file goes, for a message. */
  readonly defaultFile: string;
  /** The file in use (reading it now if it hasn't been), or `undefined` when there is none. */
  readonly inspect: () => KeyFileReport | undefined;
}

/** The names a file may set: the catalog's variables and the provider selector. */
const ALLOWED: ReadonlySet<string> = new Set([
  PROVIDER_ENV,
  ...providers.flatMap((provider) =>
    provider.envVars.map((variable) => variable.name)
  ),
]);

// A name that is none of ours but starts like one is probably a typo.
const LOOKS_LIKE_OURS = new RegExp(
  `^(?:OUTBOUND_|${providers
    .filter((provider) => provider.envVars.length > 0)
    .map((provider) => `${provider.id.toUpperCase()}_`)
    .join("|")})`,
  "u"
);

const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/u;

/** `$XDG_CONFIG_HOME/outbound/env` when that is absolute (the XDG spec ignores a relative one), else `<home>/.config/outbound/env`. */
export const defaultKeyFile = (
  env: Readonly<Record<string, string | undefined>>,
  home: string
): string => {
  const xdg = env["XDG_CONFIG_HOME"];

  const base =
    xdg !== undefined && path.isAbsolute(xdg)
      ? xdg
      : path.join(home, ".config");

  return path.join(base, "outbound", "env");
};

const unquoted = (value: string): string => {
  const first = value.at(0);

  return value.length >= 2 &&
    (first === '"' || first === "'") &&
    value.at(-1) === first
    ? value.slice(1, -1)
    : value;
};

interface Parsed {
  readonly values: ReadonlyMap<string, string>;
  readonly ignored: readonly string[];
}

/**
 * `NAME=VALUE` lines, as a shell would source them (`export`, quotes), with
 * no expansion. A line that sets one of our names but isn't `NAME=VALUE` is
 * refused, because skipping it would hide a key the person thinks is set.
 */
const parseKeyFile = (text: string, file: string): Parsed => {
  const values = new Map<string, string>();
  const ignored = new Set<string>();

  for (const [index, raw] of text.split("\n").entries()) {
    const line = raw.replace(/\r$/u, "").trim();

    if (line === "" || line.startsWith("#")) {
      continue;
    }

    const assignment = line.replace(/^export\s+/u, "");
    const equals = assignment.indexOf("=");
    const name = equals === -1 ? "" : assignment.slice(0, equals).trim();

    if (!NAME.test(name)) {
      const broken = [...ALLOWED].find((known) => assignment.startsWith(known));

      if (broken !== undefined) {
        throw new OutboundError(
          "Invalid",
          `line ${index + 1} of ${file} sets ${broken} but is not NAME=VALUE`
        );
      }

      continue;
    }

    if (!ALLOWED.has(name)) {
      if (LOOKS_LIKE_OURS.test(name)) {
        ignored.add(name);
      }

      continue;
    }

    values.set(name, unquoted(assignment.slice(equals + 1).trim()));
  }

  return { ignored: [...ignored], values };
};

/** The errno code (`ENOENT`, `EACCES`) of an error from `node:fs`. */
const codeOf = (error: Error): string | undefined =>
  // SAFETY: every error `node:fs` throws is a system error with an optional string `code`.
  (error as NodeJS.ErrnoException).code;

const refuse = (file: string, why: string): OutboundError =>
  new OutboundError("Invalid", `cannot read ${file}: ${why}`);

/**
 * Opens the file once and checks that same descriptor, so the file can't be
 * swapped between the check and the read. `undefined` when it doesn't exist.
 */
const readPrivate = (file: string): string | undefined => {
  let descriptor: number;

  try {
    descriptor = fs.openSync(file, "r");
  } catch (error) {
    const code = error instanceof Error ? codeOf(error) : undefined;

    if (code === "ENOENT" || code === "ENOTDIR") {
      return undefined;
    }

    throw refuse(file, code ?? "it could not be opened");
  }

  try {
    const stat = fs.fstatSync(descriptor);

    if (!stat.isFile()) {
      throw refuse(file, "it is not a regular file");
    }

    // Windows reports synthetic mode bits, so the check means nothing there.
    if (process.platform !== "win32" && stat.mode % 0o100 !== 0) {
      const mode = (stat.mode % 0o1000).toString(8).padStart(3, "0");

      throw new OutboundError(
        "Invalid",
        `${file} can be read by other users (mode ${mode}). Run: chmod 600 ${file}`
      );
    }

    return fs.readFileSync(descriptor, "utf-8");
  } catch (error) {
    if (OutboundError.is(error)) {
      throw error;
    }

    throw refuse(
      file,
      (error instanceof Error ? codeOf(error) : undefined) ?? "read failed"
    );
  } finally {
    fs.closeSync(descriptor);
  }
};

interface Loaded extends Parsed {
  readonly file: string;
  readonly source: "keys-file" | "default-file";
}

/**
 * The lookup for one run. `--keys-file`, when given, is opened and checked now,
 * so a bad path fails even when the environment has every key, and it
 * replaces the default file. Without it, the default file is read the first
 * time a variable is missing from the environment.
 */
export const keyLookup = (keysFile: string | undefined): KeyLookup => {
  const defaultFile = defaultKeyFile(process.env, os.homedir());
  let loaded: Loaded | null | undefined;

  const load = (): Loaded | null => {
    if (loaded !== undefined) {
      return loaded;
    }

    const explicit =
      keysFile === undefined ? undefined : path.resolve(keysFile);

    const file = explicit ?? defaultFile;
    const text = readPrivate(file);

    if (text === undefined) {
      if (explicit !== undefined) {
        throw new OutboundError(
          "Invalid",
          `--keys-file ${explicit} does not exist`
        );
      }

      loaded = null;
    } else {
      loaded = {
        ...parseKeyFile(text, file),
        file,
        source: explicit === undefined ? "default-file" : "keys-file",
      };
    }

    return loaded;
  };

  if (keysFile !== undefined) {
    load();
  }

  const originOf = (
    name: string
  ): { readonly value: string; readonly origin: KeyOrigin } | undefined => {
    const fromEnv = readEnv(name);

    if (fromEnv !== undefined) {
      return { origin: { file: null, source: "env" }, value: fromEnv };
    }

    const file = ALLOWED.has(name) ? load() : null;
    const value = file?.values.get(name)?.trim();

    return file === null || value === undefined || value === ""
      ? undefined
      : { origin: { file: file.file, source: file.source }, value };
  };

  return {
    defaultFile,
    inspect: () => {
      const file = load();

      return file === null
        ? undefined
        : { file: file.file, ignored: file.ignored };
    },
    origin: (name) => originOf(name)?.origin,
    read: (name) => originOf(name)?.value,
  };
};
