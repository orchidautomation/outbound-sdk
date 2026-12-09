// The lead record and the small types only it uses. entities.ts re-exports
// all of it, so importers keep reading it from there.

import { z } from "zod";

import { baseFields, count, isoDateTime } from "./entities-base.ts";
import { replyCategorySchema } from "./vocabulary.ts";

const base = baseFields;

/** Who hosts a lead's own mailbox, the one the campaign sends to. */
export const recipientMailProviderSchema = z.enum([
  "google",
  "microsoft",
  "other",
]);

export type RecipientMailProvider = z.infer<typeof recipientMailProviderSchema>;

/**
 * Where a lead's meeting stands, as the vendor records it on the lead:
 * `booked`, `completed`, `no_show` (booked and missed) or `won` (the deal
 * closed, so the meeting happened).
 */
export const meetingStatusSchema = z.enum([
  "booked",
  "completed",
  "no_show",
  "won",
]);

export type MeetingStatus = z.infer<typeof meetingStatusSchema>;

export const leadStatusSchema = z.enum([
  "active",
  "bounced",
  "completed",
  "paused",
  "replied",
  "skipped",
  "unknown",
  "unsubscribed",
]);

export type LeadStatus = z.infer<typeof leadStatusSchema>;

/**
 * Where a lead is in its sequence, whatever came back from it. `skipped` is a
 * lead the vendor decided never to send to, for example a duplicate or one
 * over a domain limit: it is not waiting to start.
 */
export const leadProgressSchema = z.enum([
  "active",
  "completed",
  "paused",
  "skipped",
  "unknown",
]);

export type LeadProgress = z.infer<typeof leadProgressSchema>;

/** What a lead did with the campaign's messages, as the vendor counts it. */
export const leadEngagementSchema = z.object({
  clicks: count,
  lastContactedAt: isoDateTime,
  lastOpenedAt: isoDateTime,
  lastRepliedAt: isoDateTime,
  opens: count,
  replies: count,
  /** The step the lead replied to, counted from 0. `null` when the vendor does not say. */
  repliedStepIndex: z.number().int().nonnegative().nullable(),
  /** The last step sent to the lead, counted from 0. */
  stepIndex: z.number().int().nonnegative().nullable(),
});

export type LeadEngagement = z.infer<typeof leadEngagementSchema>;

export const leadSchema = z.object({
  ...base,
  /** `true` once a message to the lead bounced. `null` when the vendor does not say. */
  bounced: z.boolean().nullable(),
  campaignRef: z.string().nullable(),
  company: z.string().nullable(),
  /** The company's LinkedIn page. */
  companyLinkedinUrl: z.string().nullable(),
  createdAt: isoDateTime,
  /** The lead's custom fields as the vendor stores them. */
  custom: z.record(z.string(), z.string()),
  /**
   * The names of the custom fields whose vendor value was an object or an
   * array, which `custom` leaves out because it holds strings only. Omitted
   * when there are none. Optional, so a lead built or stored before the field
   * existed still matches the schema.
   */
  customNonScalar: z.array(z.string()).optional(),
  /** Lowercased and trimmed. */
  email: z.string().nullable(),
  /** `null` when the vendor reports no per-lead counts on this read. */
  engagement: leadEngagementSchema.nullable(),
  firstName: z.string().nullable(),
  /** The vendor's own label for how interested the lead is, for example `Meeting Booked`. */
  interest: z.string().nullable(),
  /**
   * What `interest` means, in the categories a reply uses. `null` when the
   * lead has no label or the vendor does not say what the label means.
   */
  interestCategory: replyCategorySchema.nullable(),
  lastName: z.string().nullable(),
  linkedinUrl: z.string().nullable(),
  /**
   * The ref of the list the lead came from, where the vendor says. `null`
   * when it does not, or the lead is on no list. Where `fields.lead.listRef`
   * is `false` the vendor names no list on a lead, so `null` says nothing.
   * Optional, so a lead built or stored before the field existed still
   * matches the schema.
   */
  listRef: z.string().nullable().optional(),
  /**
   * The meeting the vendor records for the lead, from its own status field,
   * never from a label's wording. `null` when it records none. Where
   * `fields.lead.meeting` is `false` the vendor records no meetings at all,
   * so `null` says nothing. Optional, so a lead built or stored before the
   * field existed still matches the schema.
   */
  meeting: meetingStatusSchema.nullable().optional(),
  /** Where the lead is, in the vendor's own words. */
  location: z.string().nullable(),
  phone: z.string().nullable(),
  /** Where the lead is in its sequence, whatever came back from it. */
  progress: leadProgressSchema,
  /**
   * Who hosts the lead's own mailbox, as the vendor detected it. `null` when
   * the vendor has not detected it or does not say. Optional, so a lead built
   * or stored before the field existed still matches the schema.
   */
  recipientMailProvider: recipientMailProviderSchema.nullable().optional(),
  /** `true` once the lead replied: the vendor's own flag, not counted from reply messages. `null` when the vendor does not say. */
  replied: z.boolean().nullable(),
  /**
   * The headline: `unsubscribed`, `bounced` or `replied` when one of them is
   * known to be true, in that order, and `progress` otherwise.
   */
  status: leadStatusSchema,
  tags: z.array(z.string()),
  title: z.string().nullable(),
  /** `true` once the lead unsubscribed. `null` when the vendor does not say. */
  unsubscribed: z.boolean().nullable(),
  /** The company's website or domain, as the vendor stores it. */
  website: z.string().nullable(),
});

export type Lead = z.infer<typeof leadSchema>;
