// The one table `outbound install` owns in a Codex config.toml,
// `[mcp_servers.outbound]`, read and written as lines. Nothing else in the
// file is touched: a sub-table such as `[mcp_servers.outbound.tools.x]`, a
// comment or another server stays as it was.

import { SERVER_ENV_VARS, SERVER_NAME, serverArgs } from "./install-report.ts";

export const TABLE = `[mcp_servers.${SERVER_NAME}]`;

const isHeader = (line: string): boolean => /^\s*\[/u.test(line);

/** The table's lines, header first, up to the next header; undefined without one. */
const tableRange = (
  lines: readonly string[]
): { start: number; end: number } | undefined => {
  const start = lines.findIndex((line) => line.trim() === TABLE);

  if (start === -1) {
    return undefined;
  }

  const next = lines.findIndex(
    (line, index) => index > start && isHeader(line)
  );

  return { end: next === -1 ? lines.length : next, start };
};

const tomlString = (text: string): string => JSON.stringify(text);

const tomlList = (items: readonly string[]): string =>
  `[${items.map(tomlString).join(", ")}]`;

/**
 * The table as this version writes it. `env_vars` names the variables Codex
 * forwards to the server from its own environment; no value is written.
 */
export const serverTable = (version: string): readonly string[] => [
  TABLE,
  `command = ${tomlString("npx")}`,
  `args = ${tomlList(serverArgs(version))}`,
  `env_vars = ${tomlList(SERVER_ENV_VARS)}`,
];

/** The table's own lines (no header, no blank lines), or undefined without the table. */
export const tableBody = (text: string): readonly string[] | undefined => {
  const lines = text.split("\n");
  const range = tableRange(lines);

  return range === undefined
    ? undefined
    : lines
        .slice(range.start + 1, range.end)
        .map((line) => line.trim())
        .filter((line) => line !== "" && !line.startsWith("#"));
};

/** Whether the table runs this package's server, at any version. */
export const isOurTable = (body: readonly string[]): boolean =>
  body.includes(`command = ${tomlString("npx")}`) &&
  body.some((line) => /^args\s*=.*"outbound-sdk(?:@[^"]*)?"/u.test(line));

/** The text with the table replaced by this version's, or added at the end. */
export const withServerTable = (text: string, version: string): string => {
  const lines = text === "" ? [] : text.split("\n");
  const range = tableRange(lines);
  const table = serverTable(version);

  if (range === undefined) {
    const body = lines.join("\n").trimEnd();

    return `${body === "" ? "" : `${body}\n\n`}${table.join("\n")}\n`;
  }

  // Keep a blank line before the next table, as it was.
  const tail = lines.slice(range.end);
  const gap = tail.length > 0 ? [""] : [];

  return [...lines.slice(0, range.start), ...table, ...gap, ...tail]
    .join("\n")
    .replace(/\n*$/u, "\n");
};
