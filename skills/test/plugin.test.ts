// Holds the Claude Code plugin in .claude-plugin/marketplace.json to the
// package it runs:
//
// - the marketplace and its one plugin have the fields Claude Code requires,
//   and the plugin is this skills folder, every skill in it
// - the plugin's version and the version its MCP server runs both equal
//   packages/outbound-sdk/package.json's (`node scripts/sync-plugin-version.mjs`
//   fixes a difference; `npm run version-packages` runs it)
// - the server is `outbound mcp` with the SDK's defaults, so redact stays on
// - each key comes from the user's shell first, then from the plugin's
//   settings, and names a variable the SDK reads
//
// `claude plugin validate --strict .` checks the rest; it needs the claude
// CLI, so it is run by hand and recorded in the pull request.

import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

import {
  PROVIDER_ENV,
  providers,
} from "../../packages/outbound-sdk/src/providers/index.ts";

const ROOT = path.resolve(import.meta.dirname, "../..");

interface Option {
  readonly type?: unknown;
  readonly title?: unknown;
  readonly description?: unknown;
  readonly sensitive?: unknown;
  readonly required?: unknown;
}

interface Server {
  readonly command?: unknown;
  readonly args?: unknown;
  readonly env?: Readonly<Record<string, unknown>>;
}

interface Entry {
  readonly name?: unknown;
  readonly source?: unknown;
  readonly version?: unknown;
  readonly skills?: unknown;
  readonly userConfig?: Readonly<Record<string, Option>>;
  readonly mcpServers?: Readonly<Record<string, Server>>;
}

interface Marketplace {
  readonly name?: unknown;
  readonly owner?: { readonly name?: unknown };
  readonly plugins?: readonly Entry[];
}

const readJson = <T>(file: string): T =>
  JSON.parse(readFileSync(path.join(ROOT, file), "utf-8")) as T;

const marketplace = readJson<Marketplace>(".claude-plugin/marketplace.json");

const { version } = readJson<{ version: string }>(
  "packages/outbound-sdk/package.json"
);

const [plugin] = marketplace.plugins ?? [];
const server = plugin?.mcpServers?.["outbound"];

test("the marketplace and its plugin are named outbound-sdk and have an owner", () => {
  assert.equal(marketplace.name, "outbound-sdk");
  assert.equal(typeof marketplace.owner?.name, "string");
  assert.equal(marketplace.plugins?.length, 1);
  assert.equal(plugin?.name, "outbound-sdk");
});

test("the plugin is the skills folder, with every skill in it", () => {
  assert.equal(plugin?.source, "./skills");
  assert.deepEqual(plugin?.skills, ["./"]);

  const skills = readdirSync(path.join(ROOT, "skills"), {
    withFileTypes: true,
  }).filter((entry) => entry.isDirectory() && entry.name !== "test");

  assert.ok(skills.length > 0);

  for (const skill of skills) {
    assert.ok(
      existsSync(path.join(ROOT, "skills", skill.name, "SKILL.md")),
      `skills/${skill.name} is a skill the plugin loads`
    );
  }

  assert.equal(
    existsSync(path.join(ROOT, "skills", "test", "SKILL.md")),
    false,
    "skills/test has no SKILL.md, so the plugin does not load it"
  );
});

test("the plugin and the server it runs are at the package's version", () => {
  const fix = "run node scripts/sync-plugin-version.mjs";

  assert.equal(plugin?.version, version, `plugin version: ${fix}`);
  assert.deepEqual(
    server?.args,
    ["-y", `outbound-sdk@${version}`, "mcp"],
    `server version: ${fix}`
  );
});

test("the server is outbound mcp with the SDK's defaults, so redact stays on", () => {
  assert.equal(server?.command, "npx");
  assert.deepEqual(Object.keys(plugin?.mcpServers ?? {}), ["outbound"]);
  assert.ok(
    Array.isArray(server?.args) &&
      server.args.every((arg) => !String(arg).includes("redact")),
    "no redact flag: outbound mcp redacts by default"
  );
});

// `${A:-${user_config.b}}`: the shell's A, else the setting b, else "". A
// bare `${A}` is passed on literally when A is unset, and a setting left
// empty expands to "", which would hide a key set in the shell.
const FROM_SHELL_THEN_SETTING =
  /^\$\{(?<variable>[A-Z][A-Z0-9_]*):-\$\{user_config\.(?<option>[a-z][a-z0-9_]*)\}\}$/u;

test("each key comes from the shell, then the plugin's settings, and is one the SDK reads", () => {
  const known = new Set([
    PROVIDER_ENV,
    ...providers.flatMap((provider) =>
      provider.envVars.map((variable) => variable.name)
    ),
  ]);

  const options = plugin?.userConfig ?? {};
  const used = new Set<string>();

  for (const [name, value] of Object.entries(server?.env ?? {})) {
    const match = FROM_SHELL_THEN_SETTING.exec(String(value))?.groups;

    assert.ok(match, `${name} is \${${name}:-\${user_config.<option>}}`);
    assert.equal(match.variable, name, `${name} falls back to itself`);
    assert.ok(known.has(name), `${name} is a variable the SDK reads`);
    assert.ok(
      Object.hasOwn(options, match.option ?? ""),
      `${name}'s setting is declared`
    );
    used.add(match.option ?? "");
  }

  for (const required of providers.flatMap((provider) =>
    provider.envVars.filter((variable) => variable.required)
  )) {
    assert.ok(
      Object.hasOwn(server?.env ?? {}, required.name),
      `${required.name} can be set in the plugin`
    );
  }

  for (const [option, spec] of Object.entries(options)) {
    assert.ok(used.has(option), `${option} reaches the server`);
    assert.equal(spec.type, "string");
    assert.equal(typeof spec.title, "string");
    assert.equal(typeof spec.description, "string");
    assert.notEqual(spec.required, true, `${option} is optional`);
    assert.equal(
      spec.sensitive === true,
      option.endsWith("_api_key"),
      `${option}: API keys, and only keys, are kept in secure storage`
    );
  }
});
