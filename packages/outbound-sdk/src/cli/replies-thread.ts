// unanswered_replies: the replies nobody has answered (the dropped_replies
// insight), with each one's conversation inline when `include` is
// "thread", so a model never has to carry refs to a second call.

import { OutboundError } from "../internal/errors.ts";
import {
  isJsonArray,
  isJsonObject,
  isNumber,
  isString,
  jsonInput,
} from "../internal/json.ts";
import type { Json, JsonObject } from "../internal/json.ts";
import type { OutboundTool, ToolResult } from "../tools/index.ts";
import { failure } from "../tools/shared.ts";

const DESCRIPTION =
  'Replies nobody has answered: each conversation whose latest message is a human inbound reply with nothing sent after it and no meeting, oldest wait first, with why it needs a follow-up from fixed rules (never the words). Automatic replies are left out unless include_auto. Page size defaults to 25 (max 50); continue with nextCursor. With include "thread" each item carries its conversation (the newest messages, who wrote last, the meeting the vendor records). finding leads with what went unchecked, and totals.dropped is then null, not 0. thread_context reads other conversations by ref.';

const LIMIT_FIELD = {
  default: 25,
  description: "How many replies to return on this page (1–50).",
  maximum: 50,
  minimum: 1,
  type: "integer",
};

const CURSOR_FIELD = {
  description: "The numeric offset cursor returned by the previous page.",
  pattern: "^(0|[1-9][0-9]*)$",
  type: "string",
};

const pageOf = (
  answer: Extract<ToolResult, { ok: true }>,
  limit: number,
  offset: number
): Extract<ToolResult, { ok: true }> => {
  const data = isJsonObject(answer.data) ? answer.data : {};
  const all = isJsonArray(data["dropped"]) ? data["dropped"] : [];
  const dropped = all.slice(offset, offset + limit);

  const nextCursor =
    offset + dropped.length < all.length
      ? String(offset + dropped.length)
      : null;

  return {
    ...answer,
    data: { ...data, dropped, nextCursor },
    meta: {
      ...answer.meta,
      complete: answer.meta.complete && nextCursor === null,
      notes:
        nextCursor === null
          ? answer.meta.notes
          : [
              ...answer.meta.notes,
              `This page has ${dropped.length} replies. Continue with cursor "${nextCursor}" for the next page.`,
            ],
    },
    next:
      nextCursor === null
        ? answer.next
        : `Continue with unanswered_replies using cursor "${nextCursor}" and limit ${limit}.`,
  };
};

const leadOf = (item: Json): string | undefined => {
  const lead = isJsonObject(item) ? item["lead"] : undefined;

  return isString(lead) ? lead : undefined;
};

// The conversations of the listed items, read in one thread_context call.
const withThreads = async (
  answer: Extract<ToolResult, { ok: true }>,
  thread: OutboundTool,
  options: Parameters<OutboundTool["call"]>[1]
): Promise<ToolResult> => {
  const data = isJsonObject(answer.data) ? answer.data : {};
  const items = isJsonArray(data["dropped"]) ? data["dropped"] : [];
  const leads = [...new Set(items.flatMap((item) => leadOf(item) ?? []))];
  const read = leads;

  if (read.length === 0) {
    return answer;
  }

  const spent = answer.meta.requests;
  const cap = options?.maxRequests;

  const threads = await thread.call(
    { leads: read, max_messages: 5, page_size: read.length },
    cap === undefined || cap === Infinity
      ? options
      : { maxRequests: Math.max(1, cap - spent) }
  );

  if (!threads.ok) {
    return {
      ...answer,
      meta: {
        ...answer.meta,
        complete: false,
        notes: [
          ...answer.meta.notes,
          `The conversations were not read: ${threads.error.message}`,
        ],
        requests: spent + (threads.meta?.requests ?? 0),
      },
    };
  }

  const found =
    isJsonObject(threads.data) && isJsonArray(threads.data["threads"])
      ? threads.data["threads"]
      : [];

  const byLead = new Map(
    found.flatMap((record) => {
      const lead = leadOf(record);

      return lead === undefined ? [] : [[lead, record] as const];
    })
  );

  return {
    ...answer,
    data: {
      ...data,
      dropped: items.map((item): Json => {
        const lead = leadOf(item);

        return isJsonObject(item)
          ? {
              ...item,
              thread:
                (lead === undefined ? undefined : byLead.get(lead)) ?? null,
            }
          : item;
      }),
      threadCoverage: isJsonObject(threads.data)
        ? (threads.data["coverage"] ?? null)
        : null,
    },
    meta: {
      ...answer.meta,
      complete: answer.meta.complete && threads.meta.complete,
      notes: [...answer.meta.notes, ...threads.meta.notes],
      requests: spent + threads.meta.requests,
    },
  };
};

/** dropped_replies under its new name, with `include: "thread"` when conversations can be read. */
export const unansweredReplies = (
  dropped: OutboundTool,
  thread: OutboundTool | undefined
): OutboundTool => {
  const parameters: JsonObject = isJsonObject(dropped.parameters)
    ? dropped.parameters
    : {};

  const properties: JsonObject = isJsonObject(parameters["properties"])
    ? parameters["properties"]
    : {};

  const includeField = {
    description: "thread puts each reply's conversation in its item.",
    enum: ["thread"],
    type: "string",
  };

  const withInclude = Object.fromEntries([
    ...Object.entries(properties),
    ["limit", LIMIT_FIELD],
    ["cursor", CURSOR_FIELD],
    ...(thread === undefined ? [] : [["include", includeField] as const]),
  ]);

  return {
    ...dropped,
    call: async (given, options) => {
      const input = jsonInput(given ?? {});

      if (!isJsonObject(input)) {
        return await dropped.call(given, options);
      }

      const { cursor, include, limit, ...rest } = input;
      const pageLimit = limit === undefined ? 25 : limit;
      const cursorText = cursor === undefined ? "0" : cursor;

      if (thread === undefined && include !== undefined) {
        return await dropped.call({ ...rest, include }, options);
      }

      if (
        !isNumber(pageLimit) ||
        !Number.isInteger(pageLimit) ||
        pageLimit < 1 ||
        pageLimit > 50
      ) {
        return failure(
          new OutboundError(
            "Invalid",
            "unanswered_replies: limit must be an integer from 1 to 50"
          )
        );
      }

      if (
        !isString(cursorText) ||
        !/^(?:0|[1-9][0-9]*)$/u.test(cursorText) ||
        !Number.isSafeInteger(Number(cursorText))
      ) {
        return failure(
          new OutboundError(
            "Invalid",
            "unanswered_replies: cursor must be a non-negative integer offset"
          )
        );
      }

      const answer = await dropped.call(rest, options);

      if (!answer.ok) {
        return answer;
      }

      const page = pageOf(answer, pageLimit, Number(cursorText));

      return include === "thread" && thread !== undefined
        ? await withThreads(page, thread, options)
        : page;
    },
    description: DESCRIPTION,
    name: "unanswered_replies",
    parameters: { ...parameters, properties: withInclude },
  };
};
