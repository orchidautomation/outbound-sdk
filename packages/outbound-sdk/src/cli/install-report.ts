// What `outbound install` did, as JSON and as text: one line per step, the
// vendor keys it found by name, and the steps for an agent it cannot set up.
// A key's value is never read here, only whether its variable is set.

import { providers } from "../providers/index.ts";
import type { Environment } from "./install-env.ts";

/**
 * - `done`: changed now.
 * - `current`: already as it should be; nothing written.
 * - `planned`: `--dry-run`; what a real run would do.
 * - `kept`: someone else's, or changed by hand; left alone.
 * - `failed`: tried and did not work.
 */
export type StepStatus = "current" | "done" | "failed" | "kept" | "planned";

export interface Step {
  readonly status: StepStatus;
  /** What the step is about: a skill folder, the MCP server, the plugin. */
  readonly what: string;
  /** What was or would be done, or why it was not. */
  readonly detail: string;
}

export type AgentId = "claude" | "codex";

export interface AgentReport {
  readonly agent: AgentId;
  readonly name: string;
  /** How the agent got the skills: the Claude Code plugin, or copied folders. */
  readonly route: "plugin" | "skills";
  readonly steps: readonly Step[];
  readonly notes: readonly string[];
}

export interface InstallReport {
  readonly version: string;
  readonly dryRun: boolean;
  readonly scope: "project" | "user";
  readonly agents: readonly AgentReport[];
  /** The agents asked for, or looked for, that are not on the PATH. */
  readonly missing: readonly AgentId[];
  /** The vendor key variables that are set. Names only. */
  readonly keys: readonly string[];
  readonly next: readonly string[];
  /** How to add the skills and server to any other agent. */
  readonly manual: readonly string[];
}

export const AGENT_NAMES: Readonly<Record<AgentId, string>> = {
  claude: "Claude Code",
  codex: "Codex",
};

export const PACKAGE = "outbound-sdk";

/** The MCP server's name in every agent's config. */
export const SERVER_NAME = "outbound";

/** The server command, pinned to the version that installed the skills. */
export const serverArgs = (version: string): readonly string[] => [
  "-y",
  `${PACKAGE}@${version}`,
  "mcp",
];

/** Every variable the server reads: each provider's, then the SDK's own. */
export const SERVER_ENV_VARS: readonly string[] = [
  ...providers.flatMap((provider) => provider.envVars.map((env) => env.name)),
  "OUTBOUND_SDK_PROVIDER",
  "OUTBOUND_LEAD_FIELDS",
  "OUTBOUND_REDACT_KEY",
];

/** The vendor key variables that are set, by name. */
export const keysSet = (env: Environment): readonly string[] =>
  providers
    .flatMap((provider) => provider.envVars)
    .filter((variable) => variable.required)
    .map((variable) => variable.name)
    .filter((name) => (env[name] ?? "") !== "");

/** Whether a server entry runs this package's MCP server, at any version. */
export const isOurServer = (
  command: string | undefined,
  args: readonly string[]
): boolean =>
  command === "npx" &&
  args.includes("mcp") &&
  args.some((arg) => arg === PACKAGE || arg.startsWith(`${PACKAGE}@`));

export const sameArgs = (
  args: readonly string[],
  expected: readonly string[]
): boolean =>
  args.length === expected.length &&
  args.every((arg, index) => arg === expected[index]);

export const manualSteps = (
  version: string,
  skillsDir: string
): readonly string[] => [
  `Copy each folder in ${skillsDir} into your agent's skills folder, for example .agents/skills or ~/.claude/skills.`,
  `Add an MCP server named ${SERVER_NAME} that runs: npx ${serverArgs(version).join(" ")}`,
  `  ${JSON.stringify({ mcpServers: { [SERVER_NAME]: { args: serverArgs(version), command: "npx" } } })}`,
  "Give that server your vendor key through its environment, for example INSTANTLY_API_KEY.",
];

const LABELS: Readonly<Record<StepStatus, string>> = {
  current: "current",
  done: "done",
  failed: "FAILED",
  kept: "kept",
  planned: "would",
};

const stepLine = (step: Step): string =>
  `  ${LABELS[step.status].padEnd(8)}${step.what}: ${step.detail}`;

const agentLines = (agent: AgentReport): string[] => [
  "",
  `${agent.name} (${agent.route === "plugin" ? "plugin" : "skill folders and MCP server"})`,
  ...agent.steps.map(stepLine),
  ...agent.notes.map((note) => `  note: ${note}`),
];

const keyLine = (keys: readonly string[]): string =>
  keys.length === 0
    ? "Keys: no vendor key is set. To try the demo data first, set OUTBOUND_SDK_PROVIDER=memory where your agent starts; for real data, set a key such as INSTANTLY_API_KEY."
    : `Keys: ${keys.join(", ")} ${keys.length === 1 ? "is" : "are"} set. The server reads ${keys.length === 1 ? "it" : "them"} from the environment your agent starts in.`;

/** Numbers each step; an indented line goes on with the step before it. */
const numbered = (lines: readonly string[]): readonly string[] => {
  let step = 0;

  return lines.map((line) => {
    if (line.startsWith(" ")) {
      return `   ${line}`;
    }

    step += 1;

    return `  ${step}. ${line}`;
  });
};

/** The report as text, for a person. */
export const reportText = (report: InstallReport): string => {
  const head = `${PACKAGE} ${report.version}: ${report.dryRun ? "what install would do (--dry-run, nothing written)" : "setting up your coding agents"}. It writes only your agents' local skill folders and MCP config, never anything at a vendor.`;

  const missing = report.missing.map(
    (agent) => `${AGENT_NAMES[agent]} was not found on the PATH.`
  );

  const manual =
    report.agents.length === 0
      ? ["", "No coding agent was set up. To set one up by hand:"]
      : ["", "For any other agent:"];

  return [
    head,
    ...(missing.length > 0 ? ["", ...missing] : []),
    ...report.agents.flatMap(agentLines),
    ...manual,
    ...numbered(report.manual),
    "",
    keyLine(report.keys),
    ...report.next.map((line) => `Next: ${line}`),
  ].join("\n");
};
