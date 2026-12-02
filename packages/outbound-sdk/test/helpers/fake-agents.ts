// Fake `claude` and `codex` executables for `outbound install` tests. Each
// records its arguments to a log outside HOME and keeps the little state the
// real CLI keeps (plugins, marketplaces, MCP servers) under HOME, so a second
// run sees what the first one did. Behaviour is switched with FAKE_* variables.

import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import type { InstallSettings } from "../../src/cli/index.ts";

type Environment = Readonly<Record<string, string | undefined>>;

/** The repository's skills, which the build copies into the package. */
export const REPO_SKILLS = fileURLToPath(
  new URL("../../../../skills", import.meta.url)
);

// Shared by both fakes: the log, and reading and writing JSON state.
const COMMON = String.raw`
const fs = require("node:fs");
const path = require("node:path");
const args = process.argv.slice(2);
fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify({ bin: path.basename(process.argv[1]), args }) + "\n");
const home = process.env.HOME;
const readJson = (file, fallback) => fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf-8")) : fallback;
const writeJson = (file, value) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(value, null, 2)); };
const is = (...words) => words.every((word, index) => args[index] === word);
const scopeOf = () => { const at = args.findIndex((arg) => arg === "--scope" || arg === "-s"); return at === -1 ? "user" : args[at + 1]; };
const fail = (envName, message) => { const code = Number(process.env[envName] ?? 0); if (code !== 0) { process.stderr.write(message + "\n"); process.exit(code); } };
`;

const CLAUDE = String.raw`
const plugins = path.join(home, ".claude", "fake-plugins.json");
const markets = path.join(home, ".claude", "fake-markets.json");
const mcpFile = () => scopeOf() === "project" ? path.join(process.cwd(), ".mcp.json") : path.join(home, ".claude.json");
if (is("plugin", "list", "--json")) { process.stdout.write(JSON.stringify(readJson(plugins, []))); }
else if (is("plugin", "marketplace", "list", "--json")) { process.stdout.write(JSON.stringify(readJson(markets, []))); }
else if (is("plugin", "marketplace", "add")) {
  fail("FAKE_CLAUDE_ADD_EXIT", "Failed to add marketplace: not found");
  writeJson(markets, [...readJson(markets, []), { name: "outbound-sdk", source: "github", repo: args[3] }]);
}
else if (is("plugin", "install")) {
  fail("FAKE_CLAUDE_INSTALL_EXIT", "Plugin \"outbound-sdk\" not found in marketplace \"outbound-sdk\".");
  writeJson(plugins, [...readJson(plugins, []), { id: args[2], scope: scopeOf(), ...(scopeOf() === "project" ? { projectPath: process.cwd() } : {}) }]);
}
else if (is("mcp", "add")) {
  const name = args[args.indexOf("--") - 1];
  const [command, ...rest] = args.slice(args.indexOf("--") + 1);
  const config = readJson(mcpFile(), {});
  if (config.mcpServers?.[name]) { process.stderr.write("MCP server " + name + " already exists\n"); process.exit(1); }
  writeJson(mcpFile(), { ...config, mcpServers: { ...config.mcpServers, [name]: { type: "stdio", command, args: rest, env: {} } } });
}
else if (is("mcp", "remove")) {
  const config = readJson(mcpFile(), {});
  delete config.mcpServers[args[2]];
  writeJson(mcpFile(), config);
}
else { process.stderr.write("fake claude: unexpected " + args.join(" ") + "\n"); process.exit(2); }
`;

// Reads the [mcp_servers.<name>] table the way codex mcp get reports it. The
// lists outbound install writes are valid JSON, which keeps this short.
const CODEX = String.raw`
const config = path.join(process.env.CODEX_HOME ?? path.join(home, ".codex"), "config.toml");
const text = () => fs.existsSync(config) ? fs.readFileSync(config, "utf-8") : "";
// Codex merges a trusted project's .codex/config.toml over the user's.
const project = path.join(process.cwd(), ".codex", "config.toml");
const merged = () => (fs.existsSync(project) && path.resolve(project) !== path.resolve(config) ? fs.readFileSync(project, "utf-8") + "\n" : "") + text();
const table = (name) => {
  const lines = merged().split("\n");
  const start = lines.findIndex((line) => line.trim() === "[mcp_servers." + name + "]");
  if (start === -1) return undefined;
  const values = {};
  for (const line of lines.slice(start + 1)) {
    if (line.trim().startsWith("[")) break;
    const match = /^(\w+)\s*=\s*(.*)$/.exec(line.trim());
    if (match) values[match[1]] = JSON.parse(match[2]);
  }
  return values;
};
if (is("mcp", "get")) {
  const found = table(args[2]);
  if (!found) { process.stderr.write("Error: No MCP server named '" + args[2] + "' found.\n"); process.exit(1); }
  const envVars = process.env.FAKE_CODEX_DROP_ENV_VARS ? [] : (found.env_vars ?? []);
  process.stdout.write(JSON.stringify({ name: args[2], enabled: true, transport: { type: "stdio", command: found.command, args: found.args ?? [], env: null, env_vars: envVars, cwd: null } }));
}
else if (is("mcp", "add")) {
  fail("FAKE_CODEX_ADD_EXIT", "Error: could not write config");
  const name = args[2];
  const [command, ...rest] = args.slice(args.indexOf("--") + 1);
  const lines = text().split("\n");
  const start = lines.findIndex((line) => line.trim() === "[mcp_servers." + name + "]");
  let kept = lines;
  if (start !== -1) {
    const after = lines.findIndex((line, index) => index > start && line.trim().startsWith("["));
    kept = [...lines.slice(0, start), ...(after === -1 ? [] : lines.slice(after))];
  }
  const body = kept.join("\n").trim();
  fs.mkdirSync(path.dirname(config), { recursive: true });
  fs.writeFileSync(config, (body === "" ? "" : body + "\n\n") + "[mcp_servers." + name + "]\ncommand = " + JSON.stringify(command) + "\nargs = " + JSON.stringify(rest).replaceAll(",", ", ") + "\n");
  process.stdout.write("Added global MCP server '" + name + "'.\n");
}
else { process.stderr.write("fake codex: unexpected " + args.join(" ") + "\n"); process.exit(2); }
`;

export interface Fakes {
  readonly root: string;
  readonly home: string;
  readonly cwd: string;
  readonly bin: string;
  readonly log: string;
  /** The machine `outbound install` sees, with these extra variables. */
  readonly machine: (
    extra?: Environment,
    options?: { readonly skillsDir?: string }
  ) => InstallSettings;
  /** Every call the fakes received, as `claude plugin install ...`. */
  readonly calls: () => readonly string[];
  readonly remove: () => void;
}

/** A temporary HOME and project, and a PATH holding only the agents named. */
export const fakeAgents = (agents: readonly ("claude" | "codex")[]): Fakes => {
  const root = mkdtempSync(path.join(tmpdir(), "outbound-install-"));
  const home = path.join(root, "home");
  const cwd = path.join(root, "project");
  const bin = path.join(root, "bin");
  const log = path.join(root, "calls.jsonl");

  for (const dir of [home, cwd, bin]) {
    mkdirSync(dir, { recursive: true });
  }

  for (const agent of agents) {
    const file = path.join(bin, agent);
    writeFileSync(
      file,
      `#!${process.execPath}\n${COMMON}\n${agent === "claude" ? CLAUDE : CODEX}`
    );
    chmodSync(file, 0o755);
  }

  const machine = (
    extra: Environment = {},
    options: { readonly skillsDir?: string } = {}
  ): InstallSettings => ({
    cwd,
    env: { FAKE_LOG: log, HOME: home, PATH: bin, ...extra },
    home,
    platform: "linux",
    skillsDir: options.skillsDir ?? REPO_SKILLS,
  });

  const calls = () =>
    existsSync(log)
      ? readFileSync(log, "utf-8")
          .trim()
          .split("\n")
          .map((line) => {
            const call = JSON.parse(line) as { bin: string; args: string[] };

            return [call.bin, ...call.args].join(" ");
          })
      : [];

  return {
    bin,
    calls,
    cwd,
    home,
    log,
    machine,
    remove: () => {
      rmSync(root, { force: true, recursive: true });
    },
    root,
  };
};

/** Every file under a folder, with its contents and modification time. */
export const snapshot = (dir: string): Map<string, string> => {
  const files = new Map<string, string>();

  if (!existsSync(dir)) {
    return files;
  }

  for (const entry of readdirSync(dir, {
    recursive: true,
    withFileTypes: true,
  })) {
    const file = path.join(entry.parentPath, entry.name);

    files.set(
      path.relative(dir, file),
      entry.isFile()
        ? `${statSync(file).mtimeMs} ${readFileSync(file, "utf-8")}`
        : "dir"
    );
  }

  return files;
};
