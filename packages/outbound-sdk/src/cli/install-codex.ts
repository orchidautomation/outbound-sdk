// Codex: the skill folders under `.agents/skills`, and the MCP server added
// with `codex mcp add`. Codex merges a trusted project's .codex/config.toml
// into what `codex mcp get` shows, so the user's server is read and added
// from HOME, where no project's entry can stand in for it. Codex starts a server with only a few variables of its
// own environment, so the table also gets `env_vars`: the names of the
// variables to forward, never a value. `codex mcp add` cannot write that
// field, so it is added to the table `codex mcp add` wrote, and read back.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { z } from "zod";

import { shownPath } from "./install-env.ts";
import type { InstallContext } from "./install-env.ts";
import {
  AGENT_NAMES,
  isOurServer,
  sameArgs,
  SERVER_ENV_VARS,
  SERVER_NAME,
  serverArgs,
} from "./install-report.ts";
import type { AgentReport, Step } from "./install-report.ts";
import { installSkills } from "./install-skills.ts";
import {
  isOurTable,
  serverTable,
  tableBody,
  withServerTable,
} from "./install-toml.ts";

// An env_vars entry is a name, or { name, source } for a remote executor.
const EnvVar = z.union([
  z.string(),
  z.object({ name: z.string() }).transform((entry) => entry.name),
]);

const Server = z.object({
  transport: z.object({
    args: z.array(z.coerce.string()).nullish(),
    command: z.coerce.string().optional(),
    env_vars: z.array(EnvVar).nullish(),
  }),
});

type Transport = z.infer<typeof Server>["transport"];

const WHAT = `MCP server ${SERVER_NAME}`;

const readText = (file: string): string =>
  existsSync(file) ? readFileSync(file, "utf-8") : "";

const forwardsAll = (transport: Transport): boolean => {
  const names = new Set(transport.env_vars);

  return SERVER_ENV_VARS.every((name) => names.has(name));
};

const configured = async (
  context: InstallContext
): Promise<Transport | undefined> => {
  const ran = await context.machine.run(
    "codex",
    ["mcp", "get", SERVER_NAME, "--json"],
    context.machine.home
  );

  try {
    return ran.code === 0
      ? Server.parse(JSON.parse(ran.stdout)).transport
      : undefined;
  } catch {
    return undefined;
  }
};

const codexConfig = (context: InstallContext): string =>
  path.join(
    context.machine.env.CODEX_HOME ?? path.join(context.machine.home, ".codex"),
    "config.toml"
  );

const said = (stdout: string, stderr: string): string =>
  `${stderr}\n${stdout}`
    .split("\n")
    .map((line) => line.trim())
    .find((line) => line !== "" && !line.startsWith("WARNING")) ?? "no output";

/** `codex mcp add`, then the forwarded variable names, then a read back. */
const addServer = async (context: InstallContext): Promise<Step> => {
  const args = serverArgs(context.version);

  const added = await context.machine.run(
    "codex",
    ["mcp", "add", SERVER_NAME, "--", "npx", ...args],
    context.machine.home
  );

  if (added.code !== 0) {
    return {
      detail: said(added.stdout, added.stderr),
      status: "failed",
      what: WHAT,
    };
  }

  const file = codexConfig(context);
  writeFileSync(file, withServerTable(readText(file), context.version));

  const after = await configured(context);

  return after !== undefined &&
    sameArgs(after.args ?? [], args) &&
    forwardsAll(after)
    ? {
        detail: `added: npx ${args.join(" ")}, forwarding ${SERVER_ENV_VARS.length} variable names from the environment`,
        status: "done",
        what: WHAT,
      }
    : {
        detail: `codex mcp add ran, but codex mcp get ${SERVER_NAME} does not show the forwarded variables; add env_vars = [${SERVER_ENV_VARS.map((name) => `"${name}"`).join(", ")}] to [mcp_servers.${SERVER_NAME}] in ${shownPath(file, context.machine.home)}`,
        status: "failed",
        what: WHAT,
      };
};

const userServer = async (context: InstallContext): Promise<Step> => {
  const args = serverArgs(context.version);
  const existing = await configured(context);
  const existingArgs = existing?.args ?? [];

  if (
    existing?.command === "npx" &&
    sameArgs(existingArgs, args) &&
    forwardsAll(existing)
  ) {
    return {
      detail: `already runs npx ${args.join(" ")}`,
      status: "current",
      what: WHAT,
    };
  }

  if (existing !== undefined && !isOurServer(existing.command, existingArgs)) {
    return {
      detail: `a server named ${SERVER_NAME} that runs something else is already configured, so it was left alone; remove it with codex mcp remove ${SERVER_NAME} and run again`,
      status: "kept",
      what: WHAT,
    };
  }

  if (context.dryRun) {
    return {
      detail: `run codex mcp add ${SERVER_NAME} -- npx ${args.join(" ")}, then forward the key variables by name (env_vars) in ${shownPath(codexConfig(context), context.machine.home)}`,
      status: "planned",
      what: WHAT,
    };
  }

  return await addServer(context);
};

/** A project's server goes in its own `.codex/config.toml`, which `codex mcp add` cannot write. */
const projectServer = (context: InstallContext): Step => {
  const file = path.join(context.machine.cwd, ".codex", "config.toml");
  const text = readText(file);
  const body = tableBody(text);
  const wanted = serverTable(context.version).slice(1);
  const where = shownPath(file, context.machine.home);

  if (body !== undefined && sameArgs(body, wanted)) {
    return { detail: `${where} already has it`, status: "current", what: WHAT };
  }

  if (body !== undefined && !isOurTable(body)) {
    return {
      detail: `${where} already has a server named ${SERVER_NAME} that runs something else, so it was left alone`,
      status: "kept",
      what: WHAT,
    };
  }

  if (context.dryRun) {
    return {
      detail: `write [mcp_servers.${SERVER_NAME}] in ${where}`,
      status: "planned",
      what: WHAT,
    };
  }

  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, withServerTable(text, context.version));

  return {
    detail: `wrote [mcp_servers.${SERVER_NAME}] in ${where}`,
    status: "done",
    what: WHAT,
  };
};

/** Sets up Codex: the skill folders and the MCP server. */
export const installCodex = async (
  context: InstallContext
): Promise<AgentReport> => {
  const base = context.project ? context.machine.cwd : context.machine.home;
  const target = path.join(base, ".agents", "skills");

  const skills = installSkills({
    ...context,
    shown: shownPath(target, context.machine.home),
    skillsDir: context.machine.skillsDir,
    target,
  });

  const server = context.project
    ? projectServer(context)
    : await userServer(context);

  return {
    agent: "codex",
    name: AGENT_NAMES.codex,
    notes: context.project
      ? [
          "Codex reads a project's .codex/config.toml only once you trust the project.",
        ]
      : [],
    route: "skills",
    steps: [...skills, server],
  };
};
