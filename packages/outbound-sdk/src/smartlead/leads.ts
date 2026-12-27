// Leads. Smartlead lists them per campaign only, so a listing without a
// campaign walks the campaigns one after the other.

import type { AdapterContext, LeadQuery, Page } from "../internal/adapter.ts";
import type { Lead } from "../internal/entities.ts";
import { OutboundError } from "../internal/errors.ts";
import {
  count,
  field,
  isJsonArray,
  isJsonObject,
  objects,
  text,
} from "../internal/json.ts";
import type { Json } from "../internal/json.ts";
import type { SmartleadClient } from "./client.ts";
import { leadsByEmail } from "./lookup.ts";
import { NO_CATEGORIES, toCampaignLead, toLead, unwrap } from "./map.ts";
import type { LeadCategories } from "./map.ts";
import {
  campaignIds,
  categoriesCursor,
  idList,
  leadCategories,
  pageSize,
  rowsOf,
  segment,
} from "./shared.ts";

interface LeadPage {
  readonly items: Lead[];
  /** The next offset inside this campaign, when it has more leads. */
  readonly nextOffset: number | undefined;
}

interface LeadPlace {
  readonly campaignId: string;
  readonly categories: LeadCategories;
  readonly limit: number;
  readonly offset: number;
}

const campaignLeads = async (
  client: SmartleadClient,
  ctx: AdapterContext,
  place: LeadPlace
): Promise<LeadPage> => {
  const body = await client.get(
    ctx,
    `/campaigns/${segment(place.campaignId)}/leads`,
    { query: { limit: place.limit, offset: place.offset } }
  );

  // `{ total_leads, offset, limit, data }`, with `data` required.
  const rows = rowsOf(
    client,
    body,
    `/campaigns/${place.campaignId}/leads`,
    "data"
  );

  // A string in the newer example and a number in the older one.
  const total = count(field(body, "total_leads"));
  const end = place.offset + rows.length;

  const more =
    rows.length > 0 &&
    (total === null ? rows.length === place.limit : end < total);

  return {
    items: rows.map((row) =>
      toCampaignLead(client.identity, place.campaignId, row, place.categories)
    ),
    nextOffset: more ? end : undefined,
  };
};

const offsetOf = (next: Json | undefined): number =>
  count(field(next, "offset")) ?? 0;

// The cursor carries the campaigns still to read and the category names.
const allLeads = async (
  client: SmartleadClient,
  ctx: AdapterContext,
  query: LeadQuery
): Promise<Page<Lead>> => {
  const campaigns = isJsonObject(query.next)
    ? idList(query.next.campaigns)
    : await campaignIds(client, ctx);

  const [current, ...rest] = campaigns;

  if (current === undefined) {
    return { items: [] };
  }

  const categories = await leadCategories(client, ctx, query.next);

  const page = await campaignLeads(client, ctx, {
    campaignId: current,
    categories,
    limit: pageSize(query.limit),
    offset: offsetOf(query.next),
  });

  if (page.nextOffset !== undefined) {
    return {
      items: page.items,
      next: {
        ...categoriesCursor(categories),
        campaigns,
        offset: page.nextOffset,
      },
    };
  }

  return {
    items: page.items,
    next:
      rest.length > 0
        ? { ...categoriesCursor(categories), campaigns: rest, offset: 0 }
        : undefined,
  };
};

export const listLeads = async (
  client: SmartleadClient,
  ctx: AdapterContext,
  query: LeadQuery
): Promise<Page<Lead>> => {
  if (query.email !== undefined || query.linkedinUrl !== undefined) {
    return await leadsByEmail(client, ctx, query);
  }

  if (query.campaignId === undefined) {
    return await allLeads(client, ctx, query);
  }

  const categories = await leadCategories(client, ctx, query.next);

  const page = await campaignLeads(client, ctx, {
    campaignId: query.campaignId,
    categories,
    limit: pageSize(query.limit),
    offset: offsetOf(query.next),
  });

  return {
    items: page.items,
    next:
      page.nextOffset === undefined
        ? undefined
        : { ...categoriesCursor(categories), offset: page.nextOffset },
  };
};

/**
 * `GET /leads/{id}`, then the lead's tags from `GET /crm/leads/tags` and, for
 * a lead with a category, the category list.
 */
export const getLead = async (
  client: SmartleadClient,
  ctx: AdapterContext,
  id: string
): Promise<Lead> => {
  const answer = unwrap(await client.get(ctx, `/leads/${segment(id)}`));
  // The current reference returns `{ ok, data: [lead] }` (an empty array
  // when the lead does not exist); older responses returned the lead alone.
  const lead = isJsonArray(answer) ? objects(answer)[0] : answer;

  // The lookup by address answers `{}` with 200 for a lead that does not
  // exist, so an object without an id is treated the same way here.
  if (!isJsonObject(lead) || text(lead.id) === null) {
    if (!isJsonObject(lead) && lead !== undefined && !isJsonArray(answer)) {
      throw new OutboundError(
        "Provider",
        "Smartlead returned no object for the lead",
        { provider: client.identity.provider }
      );
    }

    throw new OutboundError("NotFound", `Lead ${id} was not found`, {
      provider: client.identity.provider,
    });
  }

  const tags = await client.get(ctx, "/crm/leads/tags", {
    query: { leadId: id },
  });

  // A lead names its category by id; what the id means is in the category
  // list, read only for a lead that has one.
  const categories =
    text(lead.category_id) === null
      ? NO_CATEGORIES
      : await leadCategories(client, ctx, undefined);

  return toLead(
    client.identity,
    lead,
    rowsOf(client, tags, "/crm/leads/tags").flatMap(
      (tag) => text(tag.name) ?? []
    ),
    categories
  );
};
