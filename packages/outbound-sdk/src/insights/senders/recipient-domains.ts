// Leads grouped by who receives their email: the grouping behind
// bounces_by_recipient_domain, kept apart so a later insight can group the
// same leads by another key, such as the mail gateway behind a domain.

import type { Lead } from "../../internal/entities.ts";
import { domainOf } from "../people/read.ts";

/** What a lead's bounce status says once the vendor's own limits are applied. */
export type BounceStatus = "bounced" | "clean" | "unknown";

/** The domain after the last `@` of the lead's address, lowercased. `null` without an email address. */
export const recipientDomain = (lead: Lead): string | null =>
  domainOf(lead.email)?.toLowerCase() ?? null;

export interface Grouped {
  /** Leads by key, in the order the keys first appear. */
  readonly groups: ReadonlyMap<string, readonly Lead[]>;
  /** Leads `keyOf` gave no key, such as a LinkedIn lead with no email address. */
  readonly ungrouped: readonly Lead[];
}

/** Groups leads by `keyOf`; a lead it gives no key goes to `ungrouped`. */
export const groupLeads = (
  leads: readonly Lead[],
  keyOf: (lead: Lead) => string | null
): Grouped => {
  const groups = new Map<string, Lead[]>();
  const ungrouped: Lead[] = [];

  for (const lead of leads) {
    const key = keyOf(lead);

    if (key === null) {
      ungrouped.push(lead);
    } else {
      const group = groups.get(key);

      if (group === undefined) {
        groups.set(key, [lead]);
      } else {
        group.push(lead);
      }
    }
  }

  return { groups, ungrouped };
};
