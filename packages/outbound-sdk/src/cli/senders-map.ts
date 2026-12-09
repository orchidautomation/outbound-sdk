// `senders --with-campaigns`: every sender with its campaigns of any status,
// from the sender_campaigns insight, so the whole map costs a handful of
// shared reads instead of one read per sender.

import { OutboundError } from "../internal/errors.ts";
import {
  field,
  isJsonArray,
  isJsonObject,
  isString,
  toJson,
} from "../internal/json.ts";
import type { Json } from "../internal/json.ts";
import type { OutboundApi } from "../internal/outbound/api.ts";
import { Answer, valueOf } from "./envelope.ts";
import { count, text } from "./inputs.ts";
import type { CommandInput } from "./inputs.ts";
import { runInsight } from "./insight-command.ts";

export const sendersWithCampaigns = async (
  outbound: OutboundApi,
  input: CommandInput
): Promise<Answer> => {
  if (text(input, "cursor") !== undefined) {
    throw new OutboundError(
      "Invalid",
      "--cursor does not apply with --with-campaigns: the map reads every sender in one answer, not a page at a time. Drop --cursor, and use --limit to read fewer senders."
    );
  }

  const printed = await runInsight(outbound, {
    ...input,
    flags: {
      ...input.flags,
      input: JSON.stringify({ max_senders: count(input, "limit", 1000) }),
    },
    positionals: ["sender_campaigns"],
  });

  const result = valueOf(printed);
  const senders = field(field(result, "data"), "senders");
  const meta = isJsonObject(result) ? result.meta : undefined;
  const notes = field(meta, "notes");

  const items: Json[] = isJsonArray(senders) ? senders : [];
  const streamed = input.flags.jsonl === true && input.emit !== undefined;

  if (streamed) {
    for (const item of items) {
      input.emit?.(toJson(item));
    }
  }

  return new Answer(
    streamed ? [] : items,
    {
      complete: field(meta, "complete") !== false,
      notes: isJsonArray(notes) ? notes.filter(isString) : [],
    },
    true,
    { records: items.length, streamed }
  );
};
