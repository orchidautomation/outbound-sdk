// The skills the npm package must carry. The build copies them in, and
// smoke-dist.mjs checks the tarball `npm pack` would publish against the
// repository's skills/ folder, so a skill left out fails the build.

import { existsSync, readdirSync } from "node:fs";
import path from "node:path";

/** The skill folders under a skills/ folder: each one holding a SKILL.md. */
export const skillNames = (skillsDir) =>
  readdirSync(skillsDir, { withFileTypes: true })
    .filter(
      (entry) =>
        entry.isDirectory() &&
        existsSync(path.join(skillsDir, entry.name, "SKILL.md"))
    )
    .map((entry) => entry.name)
    .toSorted();

/**
 * What is wrong with the packed file list, one line each: a skill whose
 * SKILL.md is not in it, or a file of skills/test, which is not a skill.
 */
export const packedSkillProblems = (packedPaths, names) => {
  const packed = new Set(packedPaths);

  return [
    ...names
      .filter((name) => !packed.has(`skills/${name}/SKILL.md`))
      .map((name) => `skills/${name}/SKILL.md is not in the package`),
    ...packedPaths
      .filter((file) => file.startsWith("skills/test/"))
      .map(
        (file) => `${file} is in the package, but skills/test is not a skill`
      ),
  ];
};
