#!/usr/bin/env node

// Prepares a fresh checkout for work: the pinned Node, then the locked
// dependencies. agent.yaml `quality.setup` runs it, and factory briefs call it
// explicitly; no hook runs it.
//
//   node scripts/setup.mjs          check Node, run `npm ci`, check again
//   node scripts/setup.mjs --check  change nothing; exit 1 if setup is needed
//
// The site (site/) has its own lockfile and is installed only for site work:
// `npm --prefix site ci`.

import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

/** Why the running Node does not match the pin, or null when it does. */
export const nodeProblem = (pinned, running) => {
  const want = pinned.trim().replace(/^v/u, "");

  return want === running
    ? null
    : `Node ${running} is running, but .node-version pins ${want}. Switch Node (for example \`fnm use\` or \`nvm use\`) and run this again.`;
};

/** Why the installed dependencies do not match the lockfile, or null. */
export const dependencyProblem = (root, list = spawnSync) => {
  if (!existsSync(path.join(root, "node_modules"))) {
    return "node_modules is missing. Run `npm run setup`.";
  }

  // `npm ls` exits non-zero when a locked dependency is missing or invalid.
  const result = list("npm", ["ls", "--all", "--silent"], {
    cwd: root,
    encoding: "utf-8",
    shell: false,
    stdio: ["ignore", "ignore", "pipe"],
  });

  return result.status === 0
    ? null
    : "node_modules does not match package-lock.json. Run `npm run setup`.";
};

export const problems = (root, running = process.versions.node) => {
  const pin = readFileSync(path.join(root, ".node-version"), "utf-8");
  const node = nodeProblem(pin, running);

  // With the wrong Node, the installed tree says nothing useful yet.
  return node ? [node] : [dependencyProblem(root)].filter(Boolean);
};

if (process.argv[1] && import.meta.filename === path.resolve(process.argv[1])) {
  const root = execFileSync("git", ["rev-parse", "--show-toplevel"], {
    encoding: "utf-8",
  }).trim();

  const check = process.argv.includes("--check");
  let found = problems(root);

  if (!check && found.length > 0 && !found[0].startsWith("Node ")) {
    execFileSync("npm", ["ci"], { cwd: root, stdio: "inherit" });
    found = problems(root);
  }

  for (const problem of found) {
    console.error(`setup: ${problem}`);
  }

  if (found.length > 0) {
    process.exit(1);
  }

  console.log(
    `setup: ready (Node ${process.versions.node}, locked dependencies installed)`
  );
}
