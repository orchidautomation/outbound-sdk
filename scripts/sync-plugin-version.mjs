#!/usr/bin/env node

// Keeps the Claude Code plugin at the package's version. The plugin entry in
// .claude-plugin/marketplace.json carries a version, and its MCP server runs
// `npx -y outbound-sdk@<version> mcp`; both must equal
// packages/outbound-sdk/package.json's version, so the skills a person
// installs match the SDK they run. `npm run version-packages` runs this
// after `changeset version`; skills/test/plugin.test.ts fails if they differ.
//
//   node scripts/sync-plugin-version.mjs

import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

export const PLUGIN = "outbound-sdk";
export const SERVER = "outbound";

const PIN = /^outbound-sdk@(?<version>\S+)$/u;

/** The plugin entry's version and the version its server pins, if any. */
export const pluginVersions = (marketplace) => {
  const entry = marketplace?.plugins?.find((plugin) => plugin.name === PLUGIN);
  const args = entry?.mcpServers?.[SERVER]?.args ?? [];

  const pins = args.flatMap((arg) => {
    const version = PIN.exec(arg)?.groups?.version;

    return version === undefined ? [] : [version];
  });

  return { entry: entry?.version, pins };
};

/** What disagrees with the package version, one sentence each. */
export const versionProblems = (marketplace, packageVersion) => {
  const { entry, pins } = pluginVersions(marketplace);
  const problems = [];

  if (entry !== packageVersion) {
    problems.push(
      `the ${PLUGIN} plugin entry is at version ${entry}, the package at ${packageVersion}`
    );
  }

  if (pins.length !== 1) {
    problems.push(
      `the ${SERVER} server should pin outbound-sdk@<version> once, and pins it ${pins.length} times`
    );
  } else if (pins[0] !== packageVersion) {
    problems.push(
      `the ${SERVER} server runs outbound-sdk@${pins[0]}, the package is at ${packageVersion}`
    );
  }

  return problems;
};

/**
 * The marketplace file's text with the entry's version and the server's pin
 * set to the package version. Only those two strings change, so the file
 * keeps its formatting.
 */
export const syncedText = (text, packageVersion) => {
  const { entry, pins } = pluginVersions(JSON.parse(text));

  if (entry === undefined || pins.length !== 1) {
    throw new Error(
      `${PLUGIN} has no version or no single outbound-sdk@<version> pin to update`
    );
  }

  const next = text
    .replace(`"version": "${entry}"`, `"version": "${packageVersion}"`)
    .replace(`"outbound-sdk@${pins[0]}"`, `"outbound-sdk@${packageVersion}"`);

  const left = versionProblems(JSON.parse(next), packageVersion);

  if (left.length > 0) {
    throw new Error(`Could not update the plugin: ${left.join("; ")}`);
  }

  return next;
};

export const syncPluginVersion = (root) => {
  const file = path.join(root, ".claude-plugin", "marketplace.json");

  const { version } = JSON.parse(
    readFileSync(
      path.join(root, "packages", "outbound-sdk", "package.json"),
      "utf-8"
    )
  );

  const text = readFileSync(file, "utf-8");
  const next = syncedText(text, version);

  if (next !== text) {
    writeFileSync(file, next);
  }

  return { changed: next !== text, version };
};

if (process.argv[1] && import.meta.filename === path.resolve(process.argv[1])) {
  const { changed, version } = syncPluginVersion(
    path.resolve(import.meta.dirname, "..")
  );

  console.log(
    changed
      ? `Set the Claude Code plugin to ${version}`
      : `The Claude Code plugin is already at ${version}`
  );
}
