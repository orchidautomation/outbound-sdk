import type { MemoryData, MemoryMessage } from "outbound-sdk/memory";

const reply = (id: string, sentAt: string): MemoryMessage => ({
  category: "positive",
  direction: "in",
  id,
  sentAt,
});

export const REPLIES: readonly MemoryMessage[] = [
  reply("reply_1", "2026-11-14T09:00:00Z"),
  reply("reply_2", "2026-11-14T09:30:00Z"),
  reply("reply_3", "2026-11-14T10:00:00Z"),
  reply("reply_4", "2026-11-14T10:30:00Z"),
  reply("reply_5", "2026-11-14T11:00:00Z"),
];

/** Arrives a minute after the first process starts, while it is down. */
export const LATE = reply("reply_6", "2026-11-14T12:01:00Z");

export const seed: MemoryData = { messages: REPLIES };
export const later: MemoryData = { messages: [...REPLIES, LATE] };
