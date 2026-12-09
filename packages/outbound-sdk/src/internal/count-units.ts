// What each reply count of an adapter counts. `MetricRow` gives every vendor
// one meaning (`replied` is people, `repliedTotal` is messages), but a vendor
// field is what it is: HeyReach's `replied` is messages, Smartlead's too. An
// adapter declares the unit of each count it fills, next to its `fields`, and
// the CLI turns the declaration into one sentence so a user knows which
// number to report. `docs/metric-glossary.md` holds the same facts in its
// Unit column; a test keeps the two equal.

/** What one count counts, and whether the vendor says so. */
export interface CountUnit {
  /** `people` are distinct leads; `messages` are replies, each one counted. */
  readonly unit: "people" | "messages";
  /** `false` when the vendor does not document the unit. */
  readonly verified: boolean;
}

/** The reply counts of a `MetricRow`; `null` for one the adapter never fills. */
export interface CountUnits {
  readonly replied: CountUnit | null;
  readonly repliedTotal: CountUnit | null;
  readonly repliedAuto: CountUnit | null;
  readonly repliedAutoTotal: CountUnit | null;
  /** Leads the vendor marked interested, not reply messages. */
  readonly positive: CountUnit | null;
  /**
   * Whether automatic replies are counted in `replied`: `excluded`,
   * `included`, `excludedInRange` (out-of-office left out only when the read
   * has a date range), or `null` when the vendor does not say.
   */
  readonly automaticInReplied:
    | "excluded"
    | "excludedInRange"
    | "included"
    | null;
}

type CountName = Exclude<keyof CountUnits, "automaticInReplied">;

export const COUNT_NAMES: readonly CountName[] = [
  "replied",
  "repliedAuto",
  "repliedTotal",
  "repliedAutoTotal",
  "positive",
];

const AUTOMATIC: Record<
  NonNullable<CountUnits["automaticInReplied"]>,
  string
> = {
  excluded: "automatic replies left out",
  excludedInRange:
    "automatic (out-of-office) replies left out only when the read has a date range",
  included: "automatic replies included",
};

const caveat = ({ verified }: CountUnit, provider: string): string =>
  verified ? "" : ` (${provider} does not document it)`;

const unitOf = (count: CountUnit, provider: string): string =>
  `${count.unit}${caveat(count, provider)}`;

const joined = (names: readonly string[]): string =>
  names.length < 3
    ? names.join(" and ")
    : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;

/**
 * One sentence saying what each reply count of `provider` counts, for a
 * reader choosing which number to report. A provider that declares nothing is
 * said to, never described by the schema's single meaning.
 */
export const describeCountUnits = (
  provider: string,
  units: CountUnits | null | undefined
): string => {
  if (units === null || units === undefined) {
    return `${provider} does not declare what its reply counts count.`;
  }

  const clauses: string[] = [];

  if (units.replied !== null) {
    const automatic =
      units.automaticInReplied === null
        ? `${provider} does not say whether automatic replies are in it`
        : AUTOMATIC[units.automaticInReplied];

    clauses.push(
      `replied is ${unitOf(units.replied, provider)}${units.replied.unit === "people" ? ", each counted once" : ""}, ${automatic}`
    );
  }

  // The remaining counts, grouped by what they count, in the declared order.
  const groups = new Map<string, string[]>();

  for (const name of COUNT_NAMES.filter(
    (candidate) => candidate !== "replied" && candidate !== "positive"
  )) {
    const unit = units[name];

    if (unit !== null) {
      const key = unitOf(unit, provider);
      groups.set(key, [...(groups.get(key) ?? []), name]);
    }
  }

  for (const [unit, names] of groups) {
    clauses.push(
      `${joined(names)} ${names.length === 1 ? "is" : "are"} ${unit}`
    );
  }

  if (units.positive !== null) {
    clauses.push(
      `positive is ${units.positive.unit} the tool marked interested, not reply messages${caveat(units.positive, provider)}`
    );
  }

  return clauses.length === 0
    ? `${provider} reports no reply counts.`
    : `Reply counts on ${provider}: ${clauses.join("; ")}.`;
};
