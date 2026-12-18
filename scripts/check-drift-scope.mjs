#!/usr/bin/env node

// The nightly vendor-drift agent may only touch one vendor's mapping,
// capabilities, webhooks, fixtures and research note. This check backs up
// that instruction mechanically: given a vendor and the changed files, it
// fails when any file is outside that vendor's scope.
//
//   node scripts/check-drift-scope.mjs <vendor> < changed-files.txt

import path from "node:path";

const adapterFiles = /^(?:map(?:-[\w-]+)?|capabilities|webhooks)\.ts$/u;

export const allowedForVendor = (vendor, file) => {
  const source = `packages/outbound-sdk/src/${vendor}/`;

  return (
    (file.startsWith(source) && adapterFiles.test(file.slice(source.length))) ||
    file.startsWith(`fixtures/${vendor}/`) ||
    file.startsWith(`packages/outbound-sdk/test/${vendor}/`) ||
    file === `docs/research/${vendor}.md` ||
    /^\.changeset\/[\w-]+\.md$/u.test(file)
  );
};

export const outOfScope = (vendor, files, { allowChangeset = true } = {}) =>
  /^[a-z][a-z0-9-]*$/u.test(vendor)
    ? files.filter(
        (file) =>
          !allowedForVendor(vendor, file) ||
          (!allowChangeset && file.startsWith(".changeset/"))
      )
    : [`"${vendor}" is not a vendor name`];

export const parseFileList = (input) =>
  input.includes("\0")
    ? input.split("\0").filter(Boolean)
    : input.split("\n").filter(Boolean);

export const parseNumstatPaths = (input) => {
  const records = input.split("\0");
  const files = [];

  for (let index = 0; index < records.length; index += 1) {
    const record = records[index] ?? "";

    if (record === "") {
      continue;
    }

    const firstTab = record.indexOf("\t");
    const secondTab = record.indexOf("\t", firstTab + 1);

    if (firstTab === -1 || secondTab === -1) {
      throw new Error("Malformed git numstat path list");
    }

    const file = record.slice(secondTab + 1);

    if (file !== "") {
      files.push(file);
      continue;
    }

    const from = records[index + 1];
    const to = records[index + 2];

    if (from === undefined || from === "" || to === undefined || to === "") {
      throw new Error("Malformed git numstat rename entry");
    }

    files.push(from, to);
    index += 2;
  }

  return files;
};

if (process.argv[1] && import.meta.filename === path.resolve(process.argv[1])) {
  const [vendor = "", ...options] = process.argv.slice(2);
  const chunks = [];

  for await (const chunk of process.stdin) {
    chunks.push(chunk);
  }

  const input = Buffer.concat(chunks).toString("utf-8");

  const files = options.includes("--numstat")
    ? parseNumstatPaths(input)
    : parseFileList(input);

  const problems = outOfScope(vendor, files, {
    allowChangeset: !options.includes("--agent-patch"),
  });

  for (const file of problems) {
    console.error(`FAIL ${file}: outside the ${vendor} drift scope`);
  }

  console.log(
    `Drift scope: ${problems.length} file(s) out of scope of ${files.length} changed`
  );
  process.exitCode = problems.length > 0 ? 1 : 0;
}
