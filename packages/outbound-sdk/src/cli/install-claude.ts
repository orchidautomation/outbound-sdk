// Claude Code: the `outbound-sdk@outbound-sdk` plugin through the `claude`
// CLI, which brings the skills and the MCP server. When the plugin cannot be
// installed, the skill folders are copied and the server is added with
// `claude mcp add` instead; never both, or every skill would be listed twice.

import { existsSync, readFileSync, realpathSync } from "node:fs";
import path from "node:path";

import { z } from "zod";

import { shownPath } from "./install-env.ts";
import type { InstallContext } from "./install-env.ts";
import {
  AGENT_NAMES,
  isOurServer,
  PACKAGE,
  sameArgs,
  SERVER_NAME,
  serverArgs,
} from "./install-report.ts";
import type { AgentReport, Step } from "./install-report.ts";
import {
  installedHere,
  installSkills,
  packagedSkills,
} from "./install-skills.ts";

const MARKETPLACE = PACKAGE;
const MARKETPLACE_SOURCE = "orchidautomation/outbound-sdk";
const PLUGIN = `${PACKAGE}@${MARKETPLACE}`;

// A project-scope install is listed in every folder, with the project it
// belongs to as `projectPath`.
const Plugins = z.array(
  z.object({
    id: z.string(),
    projectPath: z.string().optional(),
    scope: z.string().optional(),
  })
);

const samePath = (a: string, b: string): boolean => {
  try {
    return realpathSync(a) === realpathSync(b);
  } catch {
    return path.resolve(a) === path.resolve(b);
  }
};

const Marketplaces = z.array(
  z.object({
    name: z.string(),
    path: z.string().optional(),
    repo: z.string().optional(),
    source: z.string().optional(),
    url: z.string().optional(),
  })
);

const Servers = z.object({
  mcpServers: z
    .record(
      z.string(),
      z.object({
        args: z.array(z.coerce.string()).optional(),
        command: z.coerce.string().optional(),
      })
    )
    .optional(),
});

const parsed = <T>(schema: z.ZodType<T>, text: string): T | undefined => {
  try {
    return schema.parse(JSON.parse(text));
  } catch {
    return undefined;
  }
};

const scopeOf = (context: InstallContext) =>
  context.project ? "project" : "user";

const skillsTarget = (context: InstallContext): string =>
  context.project
    ? path.join(context.machine.cwd, ".claude", "skills")
    : path.join(context.machine.home, ".claude", "skills");

/** The first line a failed command printed, to say why. */
const said = (stdout: string, stderr: string): string =>
  `${stderr}\n${stdout}`
    .split("\n")
    .map((line) => line.trim())
    .find((line) => line !== "") ?? "no output";

interface PluginResult {
  readonly ok: boolean;
  readonly steps: readonly Step[];
  readonly reason?: string;
}

const claude = (context: InstallContext, args: readonly string[]) =>
  context.machine.run("claude", args);

const pluginInstalled = async (context: InstallContext): Promise<boolean> => {
  const listed = await claude(context, ["plugin", "list", "--json"]);

  return (parsed(Plugins, listed.stdout) ?? []).some(
    (plugin) =>
      plugin.id === PLUGIN &&
      (plugin.scope ?? "user") === scopeOf(context) &&
      (!context.project ||
        samePath(plugin.projectPath ?? "", context.machine.cwd))
  );
};

/** Adds the marketplace unless one of that name is there already. */
const marketplaceStep = async (
  context: InstallContext,
  scopeArgs: readonly string[]
): Promise<Step> => {
  const listed = await claude(context, [
    "plugin",
    "marketplace",
    "list",
    "--json",
  ]);

  const found = (parsed(Marketplaces, listed.stdout) ?? []).find(
    (market) => market.name === MARKETPLACE
  );

  const what = `marketplace ${MARKETPLACE}`;

  if (found?.repo === MARKETPLACE_SOURCE) {
    return {
      detail: `${MARKETPLACE_SOURCE} is already added`,
      status: "current",
      what,
    };
  }

  if (found !== undefined) {
    const from =
      found.path ?? found.repo ?? found.url ?? found.source ?? "another source";

    return {
      detail: `one is already added from ${from}; it was left as it is, and the plugin is installed from it`,
      status: "kept",
      what,
    };
  }

  const args = [
    "plugin",
    "marketplace",
    "add",
    MARKETPLACE_SOURCE,
    ...scopeArgs,
  ];

  if (context.dryRun) {
    return { detail: `run claude ${args.join(" ")}`, status: "planned", what };
  }

  const ran = await claude(context, args);

  return ran.code === 0
    ? { detail: `added ${MARKETPLACE_SOURCE}`, status: "done", what }
    : { detail: said(ran.stdout, ran.stderr), status: "failed", what };
};

const installPlugin = async (
  context: InstallContext
): Promise<PluginResult> => {
  const what = `plugin ${PLUGIN}`;

  if (await pluginInstalled(context)) {
    return {
      ok: true,
      steps: [{ detail: "already installed", status: "current", what }],
    };
  }

  const scopeArgs = context.project ? ["--scope", "project"] : [];
  const market = await marketplaceStep(context, scopeArgs);

  if (market.status === "failed") {
    return { ok: false, reason: market.detail, steps: [market] };
  }

  const args = ["plugin", "install", PLUGIN, ...scopeArgs];

  if (context.dryRun) {
    return {
      ok: true,
      steps: [
        market,
        { detail: `run claude ${args.join(" ")}`, status: "planned", what },
      ],
    };
  }

  const ran = await claude(context, args);

  if (ran.code !== 0) {
    const reason = said(ran.stdout, ran.stderr);

    return {
      ok: false,
      reason,
      steps: [market, { detail: reason, status: "failed", what }],
    };
  }

  return {
    ok: true,
    steps: [
      market,
      { detail: `installed (${scopeOf(context)} scope)`, status: "done", what },
    ],
  };
};

/** The `outbound` server already in the scope's config, if any. */
const configuredServer = (context: InstallContext) => {
  const file = context.project
    ? path.join(context.machine.cwd, ".mcp.json")
    : path.join(context.machine.home, ".claude.json");

  const text = existsSync(file) ? readFileSync(file, "utf-8") : "{}";

  return parsed(Servers, text)?.mcpServers?.[SERVER_NAME];
};

/** Adds the MCP server with `claude mcp add`, replacing an older version's entry. */
const serverStep = async (context: InstallContext): Promise<Step> => {
  const scope = scopeOf(context);
  const args = serverArgs(context.version);

  const add = [
    "mcp",
    "add",
    "--scope",
    scope,
    SERVER_NAME,
    "--",
    "npx",
    ...args,
  ];

  const what = `MCP server ${SERVER_NAME}`;
  const existing = configuredServer(context);
  const existingArgs = existing?.args ?? [];

  if (existing?.command === "npx" && sameArgs(existingArgs, args)) {
    return {
      detail: `already runs npx ${args.join(" ")}`,
      status: "current",
      what,
    };
  }

  if (existing !== undefined && !isOurServer(existing.command, existingArgs)) {
    return {
      detail: `a server named ${SERVER_NAME} that runs something else is already configured (${scope} scope), so it was left alone; remove it with claude mcp remove ${SERVER_NAME} -s ${scope} and run again`,
      status: "kept",
      what,
    };
  }

  if (context.dryRun) {
    return {
      detail: `${existing === undefined ? "" : `remove the older entry, then `}run claude ${add.join(" ")}`,
      status: "planned",
      what,
    };
  }

  const removed =
    existing === undefined
      ? { code: 0, stderr: "", stdout: "" }
      : await claude(context, ["mcp", "remove", SERVER_NAME, "-s", scope]);

  const ran = removed.code === 0 ? await claude(context, add) : removed;

  return ran.code === 0
    ? {
        detail: `added (${scope} scope): npx ${args.join(" ")}`,
        status: "done",
        what,
      }
    : { detail: said(ran.stdout, ran.stderr), status: "failed", what };
};

const copied = async (
  context: InstallContext,
  steps: readonly Step[],
  notes: readonly string[]
): Promise<AgentReport> => {
  const target = skillsTarget(context);

  const skills = installSkills({
    ...context,
    shown: shownPath(target, context.machine.home),
    skillsDir: context.machine.skillsDir,
    target,
  });

  return {
    agent: "claude",
    name: AGENT_NAMES.claude,
    notes,
    route: "skills",
    steps: [...steps, ...skills, await serverStep(context)],
  };
};

/** Sets up Claude Code: the plugin, or the skill folders and the server. */
export const installClaude = async (
  context: InstallContext
): Promise<AgentReport> => {
  const target = skillsTarget(context);
  const shown = shownPath(target, context.machine.home);

  const earlierCopy = packagedSkills(context.machine.skillsDir).some((skill) =>
    installedHere(path.join(target, skill))
  );

  if (earlierCopy) {
    return await copied(
      context,
      [],
      [
        `An earlier run copied the skills to ${shown}, so this run keeps that copy current instead of installing the plugin, which would list every skill twice. To move to the plugin, delete those outbound-sdk* folders, run claude mcp remove ${SERVER_NAME} -s ${scopeOf(context)}, and run install again.`,
      ]
    );
  }

  const plugin = await installPlugin(context);

  if (plugin.ok) {
    const notes = context.dryRun
      ? [
          `If the plugin cannot be installed, install copies the skills to ${shown} and adds the MCP server with claude mcp add instead.`,
        ]
      : [];

    return {
      agent: "claude",
      name: AGENT_NAMES.claude,
      notes,
      route: "plugin",
      steps: plugin.steps,
    };
  }

  // The reason is in the note; the steps keep only what was changed.
  const kept = plugin.steps.filter((step) => step.status !== "failed");

  return await copied(context, kept, [
    `The plugin could not be installed (${plugin.reason ?? "unknown"}), so the skills were copied to ${shown} and the server added with claude mcp add instead.`,
  ]);
};
