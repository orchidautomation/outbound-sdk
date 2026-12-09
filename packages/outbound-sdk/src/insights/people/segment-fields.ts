// How segment_signals reads the segments in a campaign's leads: which custom
// fields can be grouped by and which cannot, and the value, list and domain
// a lead falls under.

import type { Lead } from "../../internal/entities.ts";
import { recipientDomain } from "../senders/recipient-domains.ts";

export interface SkippedField {
  readonly key: string;
  /**
   * `non_scalar`: the vendor holds an object or an array for it on some lead.
   * `sparse`: too few leads have a value. `too_many_values`: nearly every
   * lead has a value of its own, as free text, names and ids do.
   */
  readonly reason: "non_scalar" | "sparse" | "too_many_values";
  readonly leadsWithValue: number;
  /** Leads with a value over leads read. `null` when no lead was read. */
  readonly coverage: number | null;
  /** Different values among the leads that have one. `null` for `non_scalar`. */
  readonly distinctValues: number | null;
}

export interface Usable {
  readonly key: string;
  readonly leadsWithValue: number;
  readonly coverage: number;
  /** Leads by value, the value in lowercase. */
  readonly byValue: ReadonlyMap<string, readonly Lead[]>;
  /** The spelling each value is most often written with. */
  readonly spelling: ReadonlyMap<string, string>;
  /** Leads with no value for it. */
  readonly without: number;
}

export interface FieldRules {
  readonly minCoverage: number;
  readonly maxValues: number;
}

/** A value with its spaces trimmed, or `null` when it is blank. */
const valueOf = (lead: Lead, key: string): string | null => {
  const value = lead.custom[key]?.trim() ?? "";

  return value === "" ? null : value;
};

const mostCommon = (spellings: readonly string[]): string => {
  const counts = new Map<string, number>();

  for (const spelling of spellings) {
    counts.set(spelling, (counts.get(spelling) ?? 0) + 1);
  }

  return (
    [...counts].toSorted(
      ([left, more], [right, fewer]) =>
        fewer - more || left.localeCompare(right)
    )[0]?.[0] ?? ""
  );
};

export interface Analysis {
  readonly usable: readonly Usable[];
  readonly skipped: readonly SkippedField[];
}

const analyse = (
  key: string,
  leads: readonly Lead[],
  rules: FieldRules
): Usable | SkippedField => {
  const nonScalar = leads.filter((lead) =>
    (lead.customNonScalar ?? []).includes(key)
  ).length;

  if (nonScalar > 0) {
    return {
      coverage: leads.length === 0 ? null : nonScalar / leads.length,
      distinctValues: null,
      key,
      leadsWithValue: nonScalar,
      reason: "non_scalar",
    };
  }

  const spellings = new Map<string, string[]>();
  const byValue = new Map<string, Lead[]>();

  for (const lead of leads) {
    const value = valueOf(lead, key);

    if (value !== null) {
      const folded = value.toLowerCase();
      spellings.set(folded, [...(spellings.get(folded) ?? []), value]);
      byValue.set(folded, [...(byValue.get(folded) ?? []), lead]);
    }
  }

  const withValue = [...byValue.values()].reduce(
    (sum, group) => sum + group.length,
    0
  );

  const coverage = leads.length === 0 ? 0 : withValue / leads.length;

  if (coverage < rules.minCoverage) {
    return {
      coverage,
      distinctValues: byValue.size,
      key,
      leadsWithValue: withValue,
      reason: "sparse",
    };
  }

  if (byValue.size > rules.maxValues) {
    return {
      coverage,
      distinctValues: byValue.size,
      key,
      leadsWithValue: withValue,
      reason: "too_many_values",
    };
  }

  return {
    byValue,
    coverage,
    key,
    leadsWithValue: withValue,
    spelling: new Map(
      [...spellings].map(([folded, own]) => [folded, mostCommon(own)])
    ),
    without: leads.length - withValue,
  };
};

/** Every custom field the leads carry, sorted into those to group by and those skipped with a reason. */
export const analyseFields = (
  leads: readonly Lead[],
  rules: FieldRules
): Analysis => {
  const keys = [
    ...new Set(
      leads.flatMap((lead) => [
        ...Object.keys(lead.custom),
        ...(lead.customNonScalar ?? []),
      ])
    ),
  ].toSorted();

  const usable: Usable[] = [];
  const skipped: SkippedField[] = [];

  for (const key of keys) {
    const found = analyse(key, leads, rules);

    if ("reason" in found) {
      skipped.push(found);
    } else {
      usable.push(found);
    }
  }

  return {
    skipped,
    usable: usable.toSorted(
      (left, right) =>
        right.coverage - left.coverage || left.key.localeCompare(right.key)
    ),
  };
};

/**
 * The host of a website, lowercased, without a scheme, `www.`, port or path.
 * `null` for a blank value or one that is no host name.
 */
export const websiteDomain = (website: string | null): string | null => {
  const text = website?.trim() ?? "";

  if (text === "") {
    return null;
  }

  const candidate = /^[a-z][a-z\d+.-]*:\/\//iu.test(text)
    ? text
    : `https://${text}`;

  if (!URL.canParse(candidate)) {
    return null;
  }

  const host = new URL(candidate).hostname.toLowerCase().replace(/^www\./u, "");

  return host.includes(".") ? host : null;
};

/** Which of a lead's fields the redact plugin leaves readable, for the domain. */
export interface DomainSources {
  readonly website: boolean;
  readonly email: boolean;
}

/** The lead's company domain: its website's host, else the domain of its email address. */
export const domainOf = (lead: Lead, sources: DomainSources): string | null =>
  (sources.website ? websiteDomain(lead.website) : null) ??
  (sources.email ? recipientDomain(lead) : null);
