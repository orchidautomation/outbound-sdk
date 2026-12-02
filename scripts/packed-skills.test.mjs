import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";

import { packedSkillProblems, skillNames } from "./packed-skills.mjs";

const root = mkdtempSync(path.join(tmpdir(), "packed-skills-"));

after(() => {
  rmSync(root, { force: true, recursive: true });
});

test("a skill is a folder with a SKILL.md; the test folder and README are not", () => {
  for (const name of ["outbound-sdk", "outbound-sdk-triage"]) {
    mkdirSync(path.join(root, name));
    writeFileSync(path.join(root, name, "SKILL.md"), "---\n---\n");
  }

  mkdirSync(path.join(root, "test"));
  writeFileSync(path.join(root, "test", "skills.test.ts"), "");
  writeFileSync(path.join(root, "README.md"), "");

  assert.deepEqual(skillNames(root), ["outbound-sdk", "outbound-sdk-triage"]);
});

test("a tarball with every skill and no skills/test passes", () => {
  assert.deepEqual(
    packedSkillProblems(
      [
        "package.json",
        "skills/outbound-sdk/SKILL.md",
        "skills/outbound-sdk-triage/SKILL.md",
        "skills/outbound-sdk-triage/references/x.md",
      ],
      ["outbound-sdk", "outbound-sdk-triage"]
    ),
    []
  );
});

test("a tarball missing a skill fails, naming it", () => {
  assert.deepEqual(
    packedSkillProblems(
      ["package.json", "skills/outbound-sdk/SKILL.md"],
      ["outbound-sdk", "outbound-sdk-triage"]
    ),
    ["skills/outbound-sdk-triage/SKILL.md is not in the package"]
  );
});

test("a tarball holding skills/test fails", () => {
  assert.deepEqual(
    packedSkillProblems(
      ["skills/outbound-sdk/SKILL.md", "skills/test/skills.test.ts"],
      ["outbound-sdk"]
    ),
    [
      "skills/test/skills.test.ts is in the package, but skills/test is not a skill",
    ]
  );
});
