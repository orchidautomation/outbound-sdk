// Copies the package's skill folders into an agent's skills folder. A folder
// this command wrote carries a marker with the hash of what it wrote, so a
// later run can tell a folder it may replace from one a person changed, which
// it leaves alone unless `--force`.

import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

import { z } from "zod";

import type { Step } from "./install-report.ts";

/** The file this command writes into each skill folder it installs. */
export const MARKER = ".outbound-sdk-install.json";

const Marker = z.object({ hash: z.string(), version: z.string() });

const PREFIX = "outbound-sdk";

/** The skill folders the package ships: `outbound-sdk*`, each with a SKILL.md. */
export const packagedSkills = (skillsDir: string): readonly string[] =>
  readdirSync(skillsDir, { withFileTypes: true })
    .filter(
      (entry) =>
        entry.isDirectory() &&
        entry.name.startsWith(PREFIX) &&
        existsSync(path.join(skillsDir, entry.name, "SKILL.md"))
    )
    .map((entry) => entry.name)
    .toSorted();

/** Every file under a folder, relative to it, the marker left out. */
const filesUnder = (dir: string): readonly string[] =>
  readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) =>
      path
        .relative(dir, path.join(entry.parentPath, entry.name))
        .split(path.sep)
        .join("/")
    )
    .filter((file) => file !== MARKER)
    .toSorted();

/** One hash over a folder's file names and contents, the marker left out. */
export const folderHash = (dir: string): string => {
  const hash = createHash("sha256");

  for (const file of filesUnder(dir)) {
    hash.update(`${file}\0`);
    hash.update(readFileSync(path.join(dir, file)));
    hash.update("\0");
  }

  return hash.digest("hex");
};

const markerHash = (dir: string): string | undefined => {
  try {
    return Marker.parse(
      JSON.parse(readFileSync(path.join(dir, MARKER), "utf-8"))
    ).hash;
  } catch {
    return undefined;
  }
};

/** Whether this command installed the folder, by its marker. */
export const installedHere = (dir: string): boolean =>
  markerHash(dir) !== undefined;

type Action = "add" | "current" | "kept" | "update";

interface SkillPlan {
  readonly skill: string;
  readonly from: string;
  readonly to: string;
  readonly action: Action;
}

const actionFor = (from: string, to: string, force: boolean): Action => {
  if (!existsSync(to)) {
    return "add";
  }

  const now = folderHash(to);

  if (now === folderHash(from)) {
    return "current";
  }

  // Unchanged since this command wrote it, so a newer copy may replace it.
  return markerHash(to) === now || force ? "update" : "kept";
};

const plan = (
  skillsDir: string,
  target: string,
  force: boolean
): readonly SkillPlan[] =>
  packagedSkills(skillsDir).map((skill) => {
    const from = path.join(skillsDir, skill);
    const to = path.join(target, skill);

    return { action: actionFor(from, to, force), from, skill, to };
  });

const copy = (item: SkillPlan, version: string): void => {
  rmSync(item.to, { force: true, recursive: true });
  mkdirSync(path.dirname(item.to), { recursive: true });
  cpSync(item.from, item.to, { recursive: true });
  writeFileSync(
    path.join(item.to, MARKER),
    `${JSON.stringify({ hash: folderHash(item.from), version }, null, 2)}\n`
  );
};

export interface SkillsOptions {
  readonly skillsDir: string;
  readonly target: string;
  /** How the target is shown: `~/.agents/skills`. */
  readonly shown: string;
  readonly version: string;
  readonly dryRun: boolean;
  readonly force: boolean;
}

const stepFor = (
  item: SkillPlan,
  options: SkillsOptions
): Pick<Step, "detail" | "status"> => {
  const where = `${options.shown}/${item.skill}`;

  if (item.action === "current") {
    return { detail: `${where} is already current`, status: "current" };
  }

  if (item.action === "kept") {
    return {
      detail: `${where} was changed by hand, so it was left alone; run again with --force to replace it`,
      status: "kept",
    };
  }

  const verb = item.action === "add" ? "copy to" : "replace";

  if (options.dryRun) {
    return { detail: `${verb} ${where}`, status: "planned" };
  }

  return {
    detail: `${item.action === "add" ? "copied to" : "replaced"} ${where}`,
    status: "done",
  };
};

/** Installs every packaged skill folder into the target, or says what it would do. */
export const installSkills = (options: SkillsOptions): readonly Step[] =>
  plan(options.skillsDir, options.target, options.force).map((item) => {
    if (
      !options.dryRun &&
      (item.action === "add" || item.action === "update")
    ) {
      copy(item, options.version);
    }

    return { what: `skill ${item.skill}`, ...stepFor(item, options) };
  });
