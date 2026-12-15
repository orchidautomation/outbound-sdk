// The fields every entity carries and the small types its schemas share.
// Kept apart so the lead schema can import them without a cycle.

import { z } from "zod";

import { SCHEMA_VERSION } from "./vocabulary.ts";

/** The fields every entity carries. */
export const baseFields = {
  provider: z.string().min(1),
  raw: z.json(),
  ref: z.string().min(1),
  schemaVersion: z.literal(SCHEMA_VERSION),
  sourceId: z.string().min(1),
  workspaceId: z.string().min(1),
};

export const count = z.number().nonnegative().nullable();
export const isoDateTime = z.iso.datetime({ offset: true }).nullable();
