// Where `outbound install` runs: the environment it reads, the folders it
// writes and the one runner every external command (`claude`, `codex`) goes
// through, so a test can put fake executables on a temporary PATH and HOME.

import { execFile } from "node:child_process";
import { accessSync, constants } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { z } from "zod";

/** What an external command printed, and how it exited. */
export interface Ran {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

/**
 * Runs one command and resolves to what it printed. Never rejects. It runs
 * in the project folder unless given another one.
 */
export type CommandRunner = (
  command: string,
  args: readonly string[],
  cwd?: string
) => Promise<Ran>;

export type Environment = Readonly<Record<string, string | undefined>>;

export interface InstallEnv {
  /** The environment: PATH to find agents, the key names to report, CODEX_HOME. */
  readonly env: Environment;
  readonly home: string;
  /** The project `--project` installs into. */
  readonly cwd: string;
  /** The package's own skills folder. */
  readonly skillsDir: string;
  readonly run: CommandRunner;
  readonly platform: NodeJS.Platform;
}

/** One run of `outbound install`: where, and with which flags. */
export interface InstallContext {
  readonly machine: InstallEnv;
  /** The package version the skills and the server entry are pinned to. */
  readonly version: string;
  readonly dryRun: boolean;
  readonly force: boolean;
  /** Installs into the current project instead of for the user. */
  readonly project: boolean;
}

/** A path as a person reads it: under HOME as `~/…`. */
export const shownPath = (file: string, home: string): string => {
  const relative = path.relative(home, file);

  return relative === "" ||
    relative.startsWith("..") ||
    path.isAbsolute(relative)
    ? file
    : `~/${relative.split(path.sep).join("/")}`;
};

// An agent CLI that never answers would hang the install; none of the calls
// made here takes this long.
const TIMEOUT_MS = 120_000;

const execFileAsync = promisify(execFile);

// What a failed execFile carries: the exit code, when the command ran, and
// what it printed.
const ExecFailure = z.object({
  code: z.number().int().positive().optional().catch(undefined),
  stderr: z.string().optional().catch(undefined),
  stdout: z.string().optional().catch(undefined),
});

/** Runs commands with this environment, as the CLI's own child processes. */
export const commandRunner =
  (env: Environment, cwd: string, platform: NodeJS.Platform): CommandRunner =>
  async (command, args, where = cwd) => {
    try {
      const { stderr, stdout } = await execFileAsync(command, [...args], {
        cwd: where,
        env: { ...env },
        // claude and codex are .cmd files on Windows, which only a shell starts.
        shell: platform === "win32",
        timeout: TIMEOUT_MS,
      });

      return { code: 0, stderr, stdout };
    } catch (error) {
      // A command that never started (ENOENT) has no exit code: 1.
      const failed = ExecFailure.safeParse(error);

      const {
        code = 1,
        stderr = "",
        stdout = "",
      } = failed.success ? failed.data : {};

      return { code, stderr, stdout };
    }
  };

const executable = (file: string): boolean => {
  try {
    accessSync(file, constants.X_OK);

    return true;
  } catch {
    return false;
  }
};

/** Whether a command of this name is on the environment's PATH. */
export const onPath = (
  name: string,
  env: Environment,
  platform: NodeJS.Platform
): boolean => {
  const dirs = (env.PATH ?? env.Path ?? "")
    .split(platform === "win32" ? ";" : ":")
    .filter((dir) => dir !== "");

  const names =
    platform === "win32"
      ? (env.PATHEXT ?? ".EXE;.CMD;.BAT")
          .split(";")
          .map((extension) => `${name}${extension.toLowerCase()}`)
      : [name];

  return dirs.some((dir) =>
    names.some((file) => executable(path.join(dir, file)))
  );
};

// The package folder: two up from this module in the source (src/cli/) and
// from every built file it can land in (dist/cli/, dist/chunks/). The build
// copies the repository's skills there.
const packagedSkills = (): string =>
  fileURLToPath(new URL("../../skills", import.meta.url));

/**
 * What a run may be given instead of this machine's: tests pass a temporary
 * HOME and project, and a PATH holding fake agents.
 */
export interface InstallSettings {
  readonly env?: Environment | undefined;
  readonly home?: string | undefined;
  readonly cwd?: string | undefined;
  readonly skillsDir?: string | undefined;
  readonly platform?: NodeJS.Platform | undefined;
}

/** The machine this process runs on, with any of it replaced. */
export const machineEnv = (given: InstallSettings = {}): InstallEnv => {
  const env = given.env ?? { ...process.env };
  const cwd = given.cwd ?? process.cwd();
  const platform = given.platform ?? process.platform;

  return {
    cwd,
    env,
    home: given.home ?? env.HOME ?? homedir(),
    platform,
    run: commandRunner(env, cwd, platform),
    skillsDir: given.skillsDir ?? packagedSkills(),
  };
};
