import assert from "node:assert/strict";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { after as afterAll, test } from "node:test";
import { fileURLToPath } from "node:url";

import { run } from "../src/cli/index.ts";
import type { InstallSettings } from "../src/cli/index.ts";
import { fakeAgents, REPO_SKILLS, snapshot } from "./helpers/fake-agents.ts";
import type { Fakes } from "./helpers/fake-agents.ts";

const { version } = JSON.parse(
  readFileSync(
    fileURLToPath(new URL("../package.json", import.meta.url)),
    "utf-8"
  )
) as { version: string };

const SERVER = `-- npx -y outbound-sdk@${version} mcp`;

const SKILLS = readdirSync(REPO_SKILLS).filter(
  (name) =>
    name.startsWith("outbound-sdk") &&
    existsSync(path.join(REPO_SKILLS, name, "SKILL.md"))
);

const made: Fakes[] = [];

afterAll(() => {
  for (const fakes of made.splice(0)) {
    fakes.remove();
  }
});

const agents = (...names: ("claude" | "codex")[]): Fakes => {
  const fakes = fakeAgents(names);
  made.push(fakes);

  return fakes;
};

interface Step {
  status: string;
  what: string;
  detail: string;
}

interface Report {
  agents: { agent: string; route: string; steps: Step[]; notes: string[] }[];
  keys: string[];
  missing: string[];
}

const install = async (argv: readonly string[], settings: InstallSettings) => {
  const out: string[] = [];
  const err: string[] = [];

  const code = await run(["install", ...argv], {
    install: settings,
    stderr: (text) => {
      err.push(text);
    },
    stdout: (text) => {
      out.push(text);
    },
  });

  const text = out.join("\n");
  const json = argv.includes("--json");

  return {
    code,
    err: err.join("\n"),
    out: text,
    report: json ? (JSON.parse(text) as Report) : undefined,
  };
};

const statuses = (report: Report | undefined) =>
  report?.agents.flatMap((agent) =>
    agent.steps.map((step) => `${agent.agent} ${step.what}: ${step.status}`)
  ) ?? [];

/** Every file under a skill folder, relative to it, the marker left out. */
const filesOf = (dir: string) =>
  readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter(
      (entry) => entry.isFile() && entry.name !== ".outbound-sdk-install.json"
    )
    .map((entry) => path.relative(dir, path.join(entry.parentPath, entry.name)))
    .toSorted();

test("with Claude Code on the PATH, install adds the marketplace, then installs the plugin, and copies no skill", async () => {
  const fakes = agents("claude");
  const result = await install(["--json"], fakes.machine());

  assert.equal(result.code, 0, result.err);

  const claudeCalls = fakes
    .calls()
    .filter((call) => /marketplace add|plugin install/u.test(call));

  assert.deepEqual(claudeCalls, [
    "claude plugin marketplace add orchidautomation/outbound-sdk",
    "claude plugin install outbound-sdk@outbound-sdk",
  ]);
  assert.equal(existsSync(path.join(fakes.home, ".claude", "skills")), false);
  assert.ok(!fakes.calls().some((call) => call.startsWith("claude mcp add")));
  assert.equal(result.report?.agents[0]?.route, "plugin");
});

test("when the plugin cannot be installed, the skills are copied to ~/.claude/skills and the server added with claude mcp add", async () => {
  const fakes = agents("claude");

  const result = await install(
    [],
    fakes.machine({ FAKE_CLAUDE_INSTALL_EXIT: "1" })
  );

  assert.equal(result.code, 0, result.err);

  for (const skill of SKILLS) {
    assert.ok(
      existsSync(path.join(fakes.home, ".claude", "skills", skill, "SKILL.md")),
      skill
    );
  }

  assert.ok(
    fakes.calls().includes(`claude mcp add --scope user outbound ${SERVER}`)
  );
  assert.match(
    result.out,
    /The plugin could not be installed \(Plugin "outbound-sdk" not found/u
  );
});

test("when the marketplace cannot be added, install falls back to the skill folders without trying the plugin", async () => {
  const fakes = agents("claude");

  const result = await install(
    ["--json"],
    fakes.machine({ FAKE_CLAUDE_ADD_EXIT: "1" })
  );

  assert.equal(result.code, 0, result.err);
  assert.ok(
    !fakes.calls().some((call) => call.startsWith("claude plugin install"))
  );
  assert.equal(result.report?.agents[0]?.route, "skills");
  assert.ok(
    existsSync(
      path.join(fakes.home, ".claude", "skills", "outbound-sdk", "SKILL.md")
    )
  );
});

test("with Codex on the PATH, every skill is copied to ~/.agents/skills byte for byte, and the server forwards the keys by name", async () => {
  const fakes = agents("codex");
  const result = await install([], fakes.machine());

  assert.equal(result.code, 0, result.err);

  for (const skill of SKILLS) {
    const from = path.join(REPO_SKILLS, skill);
    const to = path.join(fakes.home, ".agents", "skills", skill);

    assert.deepEqual(filesOf(to), filesOf(from), skill);

    for (const file of filesOf(from)) {
      assert.deepEqual(
        readFileSync(path.join(to, file)),
        readFileSync(path.join(from, file)),
        `${skill}/${file}`
      );
    }
  }

  assert.ok(fakes.calls().includes(`codex mcp add outbound ${SERVER}`));

  const config = readFileSync(
    path.join(fakes.home, ".codex", "config.toml"),
    "utf-8"
  );

  assert.match(
    config,
    /^env_vars = \[.*"INSTANTLY_API_KEY".*"OUTBOUND_SDK_PROVIDER".*\]$/mu
  );
});

test("a second run writes nothing and reports every item current", async () => {
  const fakes = agents("claude", "codex");
  const first = await install([], fakes.machine());
  assert.equal(first.code, 0, first.err);

  const before = snapshot(fakes.root);
  const second = await install(["--json"], fakes.machine());

  assert.equal(second.code, 0, second.err);
  const after = snapshot(fakes.root);
  after.delete("calls.jsonl");
  before.delete("calls.jsonl");
  assert.deepEqual(after, before);
  assert.deepEqual(
    statuses(second.report).filter((line) => !line.endsWith(": current")),
    []
  );
  assert.ok(statuses(second.report).length > SKILLS.length);
});

test("a second run after the fallback keeps the copied skills current and does not install the plugin too", async () => {
  const fakes = agents("claude");
  await install([], fakes.machine({ FAKE_CLAUDE_INSTALL_EXIT: "1" }));
  const calls = fakes.calls().length;

  const again = await install(["--json"], fakes.machine());

  assert.equal(again.code, 0, again.err);
  assert.ok(
    !fakes
      .calls()
      .slice(calls)
      .some((call) => call.startsWith("claude plugin"))
  );
  assert.deepEqual(
    statuses(again.report).filter((line) => !line.endsWith(": current")),
    []
  );
  assert.match(
    again.report?.agents[0]?.notes[0] ?? "",
    /An earlier run copied the skills/u
  );
});

test("--dry-run leaves HOME and the project unchanged and lists every change it would make", async () => {
  const fakes = agents("claude", "codex");
  const before = snapshot(fakes.root);
  const result = await install(["--dry-run", "--json"], fakes.machine());

  assert.equal(result.code, 0, result.err);
  const after = snapshot(fakes.root);
  after.delete("calls.jsonl");
  assert.deepEqual(after, before);
  assert.ok(
    !fakes.calls().some((call) => / add | install /u.test(` ${call} `))
  );

  const planned = statuses(result.report).filter((line) =>
    line.endsWith(": planned")
  );

  assert.deepEqual(planned, [
    "claude marketplace outbound-sdk: planned",
    "claude plugin outbound-sdk@outbound-sdk: planned",
    ...SKILLS.toSorted().map((skill) => `codex skill ${skill}: planned`),
    "codex MCP server outbound: planned",
  ]);

  const text = await install(["--dry-run"], fakes.machine());
  assert.match(text.out, /--dry-run, nothing written/u);
  assert.match(
    text.out,
    /would\s+skill outbound-sdk-triage: copy to ~\/\.agents\/skills\/outbound-sdk-triage/u
  );
  assert.match(text.out, /Next: run outbound install without --dry-run/u);
});

test("a skill folder changed by hand is left alone and reported; the run exits 0 and says how to replace it", async () => {
  const fakes = agents("codex");
  await install([], fakes.machine());

  const edited = path.join(
    fakes.home,
    ".agents",
    "skills",
    "outbound-sdk-triage",
    "SKILL.md"
  );

  writeFileSync(edited, "my own notes\n");

  const result = await install([], fakes.machine());
  assert.equal(result.code, 0, result.err);
  assert.equal(readFileSync(edited, "utf-8"), "my own notes\n");
  assert.match(
    result.out,
    /kept\s+skill outbound-sdk-triage: .*changed by hand.*--force/u
  );

  const forced = await install(["--force"], fakes.machine());
  assert.equal(forced.code, 0, forced.err);
  assert.deepEqual(
    readFileSync(edited),
    readFileSync(path.join(REPO_SKILLS, "outbound-sdk-triage", "SKILL.md"))
  );
});

test("a skill folder this command wrote, from an older version, is replaced", async () => {
  const fakes = agents("codex");
  const old = path.join(fakes.root, "old-skills");
  mkdirSync(path.join(old, "outbound-sdk"), { recursive: true });
  writeFileSync(
    path.join(old, "outbound-sdk", "SKILL.md"),
    "---\nname: outbound-sdk\n---\nold\n"
  );
  await install([], fakes.machine({}, { skillsDir: old }));

  const result = await install(["--json"], fakes.machine());

  assert.equal(result.code, 0, result.err);
  assert.ok(statuses(result.report).includes("codex skill outbound-sdk: done"));
  assert.deepEqual(
    readFileSync(
      path.join(fakes.home, ".agents", "skills", "outbound-sdk", "SKILL.md")
    ),
    readFileSync(path.join(REPO_SKILLS, "outbound-sdk", "SKILL.md"))
  );
});

test("with no agent on the PATH, install exits 1 and prints the steps to do it by hand", async () => {
  const fakes = agents();
  const result = await install([], fakes.machine());

  assert.equal(result.code, 1);
  assert.match(result.out, /Claude Code was not found on the PATH/u);
  assert.match(
    result.out,
    /No coding agent was set up\. To set one up by hand:/u
  );
  assert.match(
    result.out,
    /2\. Add an MCP server named outbound that runs: npx -y outbound-sdk@/u
  );
  assert.match(
    result.out,
    /"mcpServers":\{"outbound":\{"args":\["-y","outbound-sdk@/u
  );
  assert.match(result.out, /3\. Give that server your vendor key/u);
});

test("--agent picks one agent, and exits 1 when that one is not on the PATH", async () => {
  const fakes = agents("codex");

  const codex = await install(
    ["--agent", "codex", "--dry-run", "--json"],
    fakes.machine()
  );

  assert.equal(codex.code, 0, codex.err);
  assert.deepEqual(
    codex.report?.agents.map((agent) => agent.agent),
    ["codex"]
  );

  const claude = await install(
    ["--agent", "claude", "--json"],
    fakes.machine()
  );

  assert.equal(claude.code, 1);
  assert.deepEqual(claude.report?.missing, ["claude"]);

  const wrong = await install(["--agent", "cursor"], fakes.machine());
  assert.equal(wrong.code, 1);
  assert.equal(wrong.out, "");
  assert.match(
    wrong.err,
    /Invalid: --agent takes claude or codex, not "cursor"/u
  );
});

test("a key in the environment is named; its value appears in no output and no file written", async () => {
  const secret = "sk-live-not-a-real-key-9f8e7d6c5b4a";
  const fakes = agents("claude", "codex");

  const settings = fakes.machine({
    FAKE_CLAUDE_INSTALL_EXIT: "1",
    INSTANTLY_API_KEY: secret,
  });

  const text = await install([], settings);
  const json = await install(["--json", "--force"], settings);

  assert.equal(text.code, 0, text.err);
  assert.match(text.out, /Keys: INSTANTLY_API_KEY is set\./u);
  assert.deepEqual(json.report?.keys, ["INSTANTLY_API_KEY"]);

  for (const output of [text.out, text.err, json.out, json.err]) {
    assert.ok(!output.includes(secret));
  }

  for (const [file, content] of snapshot(fakes.root)) {
    assert.ok(!content.includes(secret), file);
  }
});

test("with no key set, install gives the demo line", async () => {
  const fakes = agents("codex");
  const result = await install(["--dry-run"], fakes.machine());

  assert.match(
    result.out,
    /no vendor key is set\. To try the demo data first, set OUTBOUND_SDK_PROVIDER=memory/u
  );
});

test("--project installs into the project: the plugin at project scope for Claude Code, .agents/skills and .codex/config.toml for Codex", async () => {
  const fakes = agents("claude", "codex");
  const homeBefore = snapshot(fakes.home);
  const result = await install(["--project"], fakes.machine());

  assert.equal(result.code, 0, result.err);
  assert.ok(
    fakes
      .calls()
      .includes(
        "claude plugin marketplace add orchidautomation/outbound-sdk --scope project"
      )
  );
  assert.ok(
    fakes
      .calls()
      .includes(
        "claude plugin install outbound-sdk@outbound-sdk --scope project"
      )
  );
  assert.ok(
    existsSync(
      path.join(fakes.cwd, ".agents", "skills", "outbound-sdk", "SKILL.md")
    )
  );
  assert.ok(!fakes.calls().some((call) => call.startsWith("codex mcp add")));
  assert.match(
    readFileSync(path.join(fakes.cwd, ".codex", "config.toml"), "utf-8"),
    /\[mcp_servers\.outbound\]\ncommand = "npx"/u
  );
  assert.match(result.out, /only once you trust the project/u);

  // Only the fake claude's own state changed under HOME, never a skill or Codex.
  const changed = [...snapshot(fakes.home).keys()].filter(
    (file) => !homeBefore.has(file)
  );

  assert.ok(
    changed.every((file) => file.startsWith(".claude")),
    changed.join(", ")
  );

  const again = await install(["--project", "--json"], fakes.machine());
  assert.deepEqual(
    statuses(again.report).filter((line) => !line.endsWith(": current")),
    []
  );
});

test("--project with the plugin unavailable writes the project's .mcp.json through claude mcp add --scope project", async () => {
  const fakes = agents("claude");

  const result = await install(
    ["--project"],
    fakes.machine({ FAKE_CLAUDE_INSTALL_EXIT: "1" })
  );

  assert.equal(result.code, 0, result.err);
  assert.ok(
    fakes.calls().includes(`claude mcp add --scope project outbound ${SERVER}`)
  );
  assert.ok(
    existsSync(
      path.join(
        fakes.cwd,
        ".claude",
        "skills",
        "outbound-sdk-triage",
        "SKILL.md"
      )
    )
  );
  assert.ok(existsSync(path.join(fakes.cwd, ".mcp.json")));
});

test("a Codex project config with other tables keeps them, and someone else's outbound table is left alone", async () => {
  const fakes = agents("codex");
  const file = path.join(fakes.cwd, ".codex", "config.toml");
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(
    file,
    'model = "o3"\n\n[mcp_servers.other]\ncommand = "other"\n'
  );

  await install(["--project"], fakes.machine());
  const written = readFileSync(file, "utf-8");
  assert.match(
    written,
    /^model = "o3"\n\n\[mcp_servers\.other\]\ncommand = "other"\n\n\[mcp_servers\.outbound\]\n/u
  );

  writeFileSync(
    file,
    '[mcp_servers.outbound]\ncommand = "node"\nargs = ["my-server.js"]\n'
  );
  const theirs = await install(["--project", "--json"], fakes.machine());
  assert.equal(theirs.code, 0, theirs.err);
  assert.ok(
    statuses(theirs.report).includes("codex MCP server outbound: kept")
  );
  assert.equal(
    readFileSync(file, "utf-8"),
    '[mcp_servers.outbound]\ncommand = "node"\nargs = ["my-server.js"]\n'
  );
});

test("a Codex project table from an older version is replaced, keeping its sub-tables", async () => {
  const fakes = agents("codex");
  const file = path.join(fakes.cwd, ".codex", "config.toml");
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(
    file,
    '[mcp_servers.outbound]\ncommand = "npx"\nargs = ["-y", "outbound-sdk@0.1.0", "mcp"]\n\n[mcp_servers.outbound.tools.campaigns]\napproval_mode = "auto"\n'
  );

  const dry = await install(
    ["--project", "--dry-run", "--json"],
    fakes.machine()
  );

  assert.ok(
    statuses(dry.report).includes("codex MCP server outbound: planned")
  );

  await install(["--project"], fakes.machine());
  const written = readFileSync(file, "utf-8");
  assert.match(
    written,
    new RegExp(
      `args = \\["-y", "outbound-sdk@${version.replaceAll(".", "\\.")}", "mcp"\\]`,
      "u"
    )
  );
  assert.match(
    written,
    /\n\n\[mcp_servers\.outbound\.tools\.campaigns\]\napproval_mode = "auto"\n$/u
  );
});

test("someone else's outbound server is left alone in Claude Code and in Codex", async () => {
  const fakes = agents("claude", "codex");
  writeFileSync(
    path.join(fakes.home, ".claude.json"),
    JSON.stringify({
      mcpServers: { outbound: { args: ["their.js"], command: "node" } },
    })
  );
  mkdirSync(path.join(fakes.home, ".codex"));
  writeFileSync(
    path.join(fakes.home, ".codex", "config.toml"),
    '[mcp_servers.outbound]\ncommand = "node"\nargs = ["their.js"]\n'
  );

  const result = await install(
    ["--json"],
    fakes.machine({ FAKE_CLAUDE_INSTALL_EXIT: "1" })
  );

  assert.equal(result.code, 0, result.err);
  assert.ok(
    statuses(result.report).includes("claude MCP server outbound: kept")
  );
  assert.ok(
    statuses(result.report).includes("codex MCP server outbound: kept")
  );
  assert.ok(!fakes.calls().some((call) => call.includes("mcp add")));
});

test("an older version's servers are replaced: claude mcp remove then add, and codex mcp add again", async () => {
  const fakes = agents("claude", "codex");
  const old = ["-y", "outbound-sdk@0.1.0", "mcp"];
  // An earlier run that fell back to the skill folders, from an older version.
  await install([], fakes.machine({ FAKE_CLAUDE_INSTALL_EXIT: "1" }));
  writeFileSync(
    path.join(fakes.home, ".claude.json"),
    JSON.stringify({ mcpServers: { outbound: { args: old, command: "npx" } } })
  );
  writeFileSync(
    path.join(fakes.home, ".codex", "config.toml"),
    `[mcp_servers.outbound]\ncommand = "npx"\nargs = ${JSON.stringify(old)}\n`
  );
  const calls = fakes.calls().length;

  const dry = await install(["--dry-run"], fakes.machine());
  assert.match(
    dry.out,
    /would\s+MCP server outbound: remove the older entry, then run claude mcp add --scope user outbound/u
  );

  const result = await install(["--json"], fakes.machine());

  assert.equal(result.code, 0, result.err);
  const since = new Set(fakes.calls().slice(calls));
  assert.ok(since.has("claude mcp remove outbound -s user"));
  assert.ok(since.has(`claude mcp add --scope user outbound ${SERVER}`));
  assert.ok(since.has(`codex mcp add outbound ${SERVER}`));
});

test("an outbound-sdk marketplace from another source is left as it is, and the plugin is installed from it", async () => {
  const fakes = agents("claude");
  mkdirSync(path.join(fakes.home, ".claude"));
  writeFileSync(
    path.join(fakes.home, ".claude", "fake-markets.json"),
    JSON.stringify([
      { name: "outbound-sdk", path: "/src/outbound-sdk", source: "directory" },
    ])
  );

  const result = await install([], fakes.machine());

  assert.equal(result.code, 0, result.err);
  assert.ok(!fakes.calls().some((call) => call.includes("marketplace add")));
  assert.ok(
    fakes.calls().includes("claude plugin install outbound-sdk@outbound-sdk")
  );
  assert.match(
    result.out,
    /kept\s+marketplace outbound-sdk: one is already added from \/src\/outbound-sdk/u
  );
});

test("a failed codex mcp add, or one whose forwarded variables Codex does not read back, exits 1", async () => {
  const fakes = agents("codex");

  const failed = await install(
    ["--json"],
    fakes.machine({ FAKE_CODEX_ADD_EXIT: "1" })
  );

  assert.equal(failed.code, 1);
  assert.ok(
    statuses(failed.report).includes("codex MCP server outbound: failed")
  );
  assert.match(failed.out, /Error: could not write config/u);

  const dropped = await install(
    [],
    fakes.machine({ FAKE_CODEX_DROP_ENV_VARS: "1" })
  );

  assert.equal(dropped.code, 1);
  assert.match(
    dropped.out,
    /FAILED\s+MCP server outbound: codex mcp add ran, but .* add env_vars = \["INSTANTLY_API_KEY"/u
  );
});

test("CODEX_HOME is where the forwarded variables are written", async () => {
  const fakes = agents("codex");
  const codexHome = path.join(fakes.root, "codex-home");

  const result = await install([], fakes.machine({ CODEX_HOME: codexHome }));

  assert.equal(result.code, 0, result.err);
  assert.match(
    readFileSync(path.join(codexHome, "config.toml"), "utf-8"),
    /env_vars = /u
  );
});

test("a package without its skills folder says how to get one", async () => {
  const fakes = agents("codex");

  const result = await install(
    [],
    fakes.machine({}, { skillsDir: path.join(fakes.root, "nowhere") })
  );

  assert.equal(result.code, 1);
  assert.match(
    result.err,
    /NotFound: This copy of outbound-sdk has no skills folder/u
  );
});

test("install --help prints the usage with install and its flags, and runs nothing", async () => {
  const fakes = agents("codex");
  const result = await install(["--help"], fakes.machine());

  assert.equal(result.code, 0);
  assert.match(
    result.out,
    /install \[--agent claude\|codex\] \[--project\] \[--dry-run\] \[--force\] \[--json\]/u
  );
  assert.match(result.out, /never anything at a vendor/u);
  assert.deepEqual(fakes.calls(), []);
});

test("install refuses a flag it does not take", async () => {
  const fakes = agents("codex");
  const result = await install(["--limit", "3"], fakes.machine());

  assert.equal(result.code, 1);
  assert.match(result.err, /--limit/u);
});

test("on Windows an agent is found by its PATHEXT name on a ;-separated PATH", async () => {
  const fakes = agents();
  writeFileSync(path.join(fakes.bin, "codex.cmd"), "");
  chmodSync(path.join(fakes.bin, "codex.cmd"), 0o755);

  const result = await install(["--dry-run", "--json"], {
    ...fakes.machine(),
    env: {
      HOME: fakes.home,
      PATH: `C:\\nowhere;${fakes.bin}`,
      PATHEXT: ".EXE;.CMD",
    },
    platform: "win32",
  });

  assert.deepEqual(
    result.report?.agents.map((agent) => agent.agent),
    ["codex"]
  );
  assert.deepEqual(result.report?.missing, ["claude"]);
});

test("a project's Codex entry in the current folder does not stand in for the user's: the user install still adds it", async () => {
  const fakes = agents("codex");
  mkdirSync(path.join(fakes.cwd, ".codex"));
  writeFileSync(
    path.join(fakes.cwd, ".codex", "config.toml"),
    `[mcp_servers.outbound]\ncommand = "npx"\nargs = ["-y", "outbound-sdk@${version}", "mcp"]\nenv_vars = ["INSTANTLY_API_KEY"]\n`
  );

  const result = await install(["--json"], fakes.machine());

  assert.equal(result.code, 0, result.err);
  assert.ok(
    statuses(result.report).includes("codex MCP server outbound: done")
  );
  assert.match(
    readFileSync(path.join(fakes.home, ".codex", "config.toml"), "utf-8"),
    /\[mcp_servers\.outbound\]/u
  );
});

test("the plugin installed for another project does not count as installed in this one", async () => {
  const fakes = agents("claude");
  await install(["--project"], fakes.machine());
  const other = path.join(fakes.root, "other-project");
  mkdirSync(other);
  const calls = fakes.calls().length;

  const result = await install(["--project", "--json"], {
    ...fakes.machine(),
    cwd: other,
  });

  assert.equal(result.code, 0, result.err);
  assert.ok(
    fakes
      .calls()
      .slice(calls)
      .includes(
        "claude plugin install outbound-sdk@outbound-sdk --scope project"
      )
  );
  assert.ok(
    statuses(result.report).includes(
      "claude plugin outbound-sdk@outbound-sdk: done"
    )
  );
});
