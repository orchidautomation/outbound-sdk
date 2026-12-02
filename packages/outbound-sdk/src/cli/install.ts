// `outbound install`: sets up outbound-sdk in every coding agent on the PATH.
// Claude Code gets the plugin (or, failing that, the skill folders and the
// MCP server), Codex the skill folders and the MCP server, and any other
// agent the steps to do it by hand. It writes only the agents' local config
// and skill folders: nothing at a vendor. It never takes a key, and names the
// key variables it finds without reading their values.

import { existsSync } from "node:fs";

import { OutboundError } from "../internal/errors.ts";
import { installClaude } from "./install-claude.ts";
import { installCodex } from "./install-codex.ts";
import { onPath, shownPath } from "./install-env.ts";
import type { InstallContext, InstallEnv } from "./install-env.ts";
import { keysSet, manualSteps, reportText } from "./install-report.ts";
import type { AgentId, AgentReport, InstallReport } from "./install-report.ts";
import { packageVersion } from "./version.ts";

/** The flags `outbound install` takes. */
export const INSTALL_FLAGS: readonly string[] = [
  "agent",
  "dry-run",
  "force",
  "json",
  "project",
];

export interface InstallFlags {
  readonly agent?: string | undefined;
  readonly "dry-run"?: boolean | undefined;
  readonly force?: boolean | undefined;
  readonly json?: boolean | undefined;
  readonly project?: boolean | undefined;
}

const AGENTS: readonly AgentId[] = ["claude", "codex"];

const isAgent = (value: string): value is AgentId =>
  AGENTS.some((agent) => agent === value);

const agentsWanted = (agent: string | undefined): readonly AgentId[] => {
  if (agent === undefined) {
    return AGENTS;
  }

  if (!isAgent(agent)) {
    throw new OutboundError(
      "Invalid",
      `--agent takes claude or codex, not "${agent}". Without --agent, install sets up every agent it finds.`
    );
  }

  return [agent];
};

const SETUP: Readonly<
  Record<AgentId, (context: InstallContext) => Promise<AgentReport>>
> = {
  claude: installClaude,
  codex: installCodex,
};

const nextSteps = (
  agents: readonly AgentReport[],
  dryRun: boolean
): readonly string[] => {
  if (dryRun) {
    return agents.length === 0
      ? []
      : ["run outbound install without --dry-run to make these changes."];
  }

  const changed = agents.filter((agent) =>
    agent.steps.some((step) => step.status === "done")
  );

  return changed.length === 0
    ? []
    : [
        `start a new ${changed.map((agent) => agent.name).join(" or ")} session, so it loads the skills and the server.`,
      ];
};

/** Runs `outbound install` and returns the exit code. */
export const runInstall = async (
  flags: InstallFlags,
  write: (text: string) => void,
  machine: InstallEnv
): Promise<number> => {
  const wanted = agentsWanted(flags.agent);

  if (!existsSync(machine.skillsDir)) {
    throw new OutboundError(
      "NotFound",
      `This copy of outbound-sdk has no skills folder at ${machine.skillsDir}. Run it from npm (npx -y outbound-sdk install), or build the package first (npm run build).`
    );
  }

  const context: InstallContext = {
    dryRun: flags["dry-run"] === true,
    force: flags.force === true,
    machine,
    project: flags.project === true,
    version: packageVersion(),
  };

  const found = wanted.filter((agent) =>
    onPath(agent, machine.env, machine.platform)
  );

  const agents: AgentReport[] = [];

  // One agent at a time: their CLIs may share files, such as a lock on HOME.
  for (const agent of found) {
    // oxlint-disable-next-line no-await-in-loop -- one agent after another, on purpose
    agents.push(await SETUP[agent](context));
  }

  const report: InstallReport = {
    agents,
    dryRun: context.dryRun,
    keys: keysSet(machine.env),
    manual: manualSteps(
      context.version,
      shownPath(machine.skillsDir, machine.home)
    ),
    missing: wanted.filter((agent) => !found.includes(agent)),
    next: nextSteps(agents, context.dryRun),
    scope: context.project ? "project" : "user",
    version: context.version,
  };

  write(
    flags.json === true ? JSON.stringify(report, null, 2) : reportText(report)
  );

  const failed = agents.some((agent) =>
    agent.steps.some((step) => step.status === "failed")
  );

  const askedFor = flags.agent !== undefined && report.missing.length > 0;

  return failed || agents.length === 0 || askedFor ? 1 : 0;
};
