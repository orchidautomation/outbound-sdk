// Reads docs/metric-glossary.md and reports where it disagrees with the code.

const UNIT = /^(?:people|messages|events|money)(?: \(unverified\))?$/u;
const NOT_REPORTED = "not reported";

export interface GlossaryAdapter {
  /** The `## Heading` of its section. */
  readonly heading: string;
  /** Every source file of the adapter, joined. */
  readonly source: string;
}

const cells = (line: string): string[] =>
  line
    .split("|")
    .slice(1, -1)
    .map((cell) => cell.trim());

/** The table rows under one `## heading`, header and divider dropped. */
const section = (markdown: string, heading: string): string[][] | null => {
  const lines = markdown.split("\n");
  const start = lines.indexOf(`## ${heading}`);

  if (start === -1) {
    return null;
  }

  const end = lines.findIndex(
    (line, index) => index > start && line.startsWith("## ")
  );

  return lines
    .slice(start + 1, end === -1 ? undefined : end)
    .filter((line) => line.startsWith("|"))
    .slice(2)
    .map(cells);
};

const backticked = (cell: string): string[] =>
  [...cell.matchAll(/`(?<name>[^`]+)`/gu)].flatMap((match) =>
    (match.groups?.name ?? "").split(".")
  );

/**
 * One line per problem: a missing section, a count listed twice or not at
 * all, a unit outside the vocabulary, or a vendor field the adapter's source
 * never mentions.
 */
export const checkGlossary = (
  markdown: string,
  counts: readonly string[],
  adapters: readonly GlossaryAdapter[]
): string[] =>
  adapters.flatMap(({ heading, source }) => {
    const rows = section(markdown, heading);

    if (rows === null) {
      return [`${heading}: no section`];
    }

    const problems: string[] = [];
    const listed = rows.map(([field = ""]) => field.replaceAll("`", ""));

    for (const count of counts) {
      const times = listed.filter((field) => field === count).length;

      if (times !== 1) {
        problems.push(`${heading}: \`${count}\` is listed ${times} times`);
      }
    }

    for (const field of listed.filter((name) => !counts.includes(name))) {
      problems.push(`${heading}: \`${field}\` is not a MetricRow count`);
    }

    for (const [field = "", vendor = "", , unit = ""] of rows) {
      const reported = vendor !== NOT_REPORTED;

      if (reported ? !UNIT.test(unit) : unit !== "—") {
        problems.push(`${heading}: ${field} has unit "${unit}"`);
      }

      for (const name of backticked(vendor)) {
        if (!new RegExp(`\\b${name}\\b`, "u").test(source)) {
          problems.push(
            `${heading}: ${field} names \`${name}\`, which the adapter never reads`
          );
        }
      }
    }

    return problems;
  });

export interface DeclaredUnits {
  /** The `## Heading` of the adapter's section. */
  readonly heading: string;
  /** What the adapter declares for each reply count, `null` for one it never fills. */
  readonly units: Readonly<
    Record<string, { readonly unit: string; readonly verified: boolean } | null>
  >;
}

/** The glossary's Unit cell as a declaration: `—` is `null`, `(unverified)` is not verified. */
const declared = (
  unit: string
): { readonly unit: string; readonly verified: boolean } | null =>
  unit === "—"
    ? null
    : {
        unit: unit.replace(" (unverified)", ""),
        verified: !unit.includes("("),
      };

/**
 * One line per reply count whose declaration (`countUnits` on the adapter)
 * differs from the glossary's Unit cell: the unit, whether it is verified, or
 * whether the count is reported at all.
 */
export const checkCountUnits = (
  markdown: string,
  names: readonly string[],
  adapters: readonly DeclaredUnits[]
): string[] =>
  adapters.flatMap(({ heading, units }) => {
    const rows = section(markdown, heading);

    if (rows === null) {
      return [`${heading}: no section`];
    }

    return names.flatMap((name) => {
      const row = rows.find(
        ([field = ""]) => field.replaceAll("`", "") === name
      );

      const want = declared(row?.[3] ?? "—");
      const have = units[name] ?? null;

      return JSON.stringify(want) === JSON.stringify(have)
        ? []
        : [
            `${heading}: ${name} is declared ${have === null ? "not reported" : `${have.unit}${have.verified ? "" : " (unverified)"}`}, the glossary says ${row?.[3] ?? "nothing"}`,
          ];
    });
  });
