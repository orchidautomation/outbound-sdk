// The mailboxes a campaign sends from. Instantly keeps the choice on the
// campaign object: `email_list` names accounts by address and `email_tag_list`
// holds the ids of the account tags to send from. A tag's label is one lookup
// away (`GET /custom-tags?tag_ids=`), made once for a whole page.

import type { AdapterContext } from "../internal/adapter.ts";
import type { SenderSelection } from "../internal/entities-account.ts";
import { list, text } from "../internal/json.ts";
import type { JsonObject } from "../internal/json.ts";
import type { Note } from "../internal/notes.ts";
import { TAG_PAGES } from "./capabilities.ts";
import type { InstantlyClient } from "./client.ts";
import { readLookup } from "./pages.ts";

/** The tag ids named by these campaign objects, each once. */
export const tagIdsNamedBy = (campaigns: readonly JsonObject[]): string[] => [
  ...new Set(
    campaigns.flatMap((campaign) =>
      list(campaign.email_tag_list).flatMap((value) => text(value) ?? [])
    )
  ),
];

/** The labels of tags by id: one request for any number of ids, none for none. */
export const readTagLabels = async (
  client: InstantlyClient,
  ctx: AdapterContext,
  ids: readonly string[]
): Promise<ReadonlyMap<string, string>> => {
  if (ids.length === 0) {
    return new Map();
  }

  const found = await readLookup(client, ctx, {
    filters: { tag_ids: ids.join(",") },
    pages: TAG_PAGES,
    path: "/custom-tags",
  });

  return new Map(
    found.flatMap((tag) => {
      const id = text(tag.id);
      const label = text(tag.label);

      return id === null || label === null ? [] : [[id, label] as const];
    })
  );
};

/**
 * The campaign's selection. An entry of `email_list` that is not an address is
 * left out with a note; a tag id the lookup did not find keeps its id and has
 * a `null` label, with a note.
 */
export const toSenderSelection = (
  raw: JsonObject,
  labels: ReadonlyMap<string, string>,
  note: Note
): SenderSelection => {
  const senders = new Set<string>();

  for (const value of list(raw.email_list)) {
    const address = text(value)?.toLowerCase() ?? null;

    if (address?.includes("@") === true) {
      senders.add(address);
    } else {
      note(
        "A campaign's sender list holds an entry that is not an address; left out."
      );
    }
  }

  const tags = [
    ...new Set(list(raw.email_tag_list).flatMap((value) => text(value) ?? [])),
  ].map((id) => ({ id, label: labels.get(id) ?? null }));

  if (tags.some((tag) => tag.label === null)) {
    note(
      "A tag the campaign sends from was not found in Instantly's tags; its label is null."
    );
  }

  return { senders: [...senders], tags };
};
