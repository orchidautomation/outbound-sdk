import { defineConfig } from "oxfmt";
import ultracite from "ultracite/oxfmt";

export default defineConfig({
  ...ultracite,
  ignorePatterns: [
    "fixtures/**",
    "**/CHANGELOG.md",
    "package-lock.json",
    // A verbatim copy of orchid-setup's agent.yaml reader; see oxlint.config.ts.
    "scripts/agent-yaml.mjs",
  ],
});
