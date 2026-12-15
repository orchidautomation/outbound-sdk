// Instantly's account-level payloads -> normalized records: a campaign's
// settings, a mailbox's health, lead lists, block list entries, custom tags
// and webhooks. Pure functions, no I/O.

import type {
  BlockEntry,
  CampaignProgress,
  CampaignSettings,
  LeadList,
  PlacementTest,
  SenderHealth,
  SenderSelection,
  SendingWindow,
  Tag,
  WebhookSubscription,
} from "../internal/entities-account.ts";
import {
  count,
  emailAddress,
  field,
  flag,
  isJsonObject,
  list,
  objects,
  text,
  timestamp,
  withoutKeys,
} from "../internal/json.ts";
import type { Json, JsonObject } from "../internal/json.ts";
import { notNegative } from "../internal/notes.ts";
import type { Note } from "../internal/notes.ts";
import { eventTypesOf, recordBase, refTo, refsTo } from "../internal/record.ts";
import type { Identity } from "../internal/record.ts";
import { EVENT_TYPES } from "./webhooks.ts";

const CLOCK = /^\d{2}:\d{2}$/u;
const DATE = /^\d{4}-\d{2}-\d{2}$/u;

const matching = (value: Json | undefined, pattern: RegExp): string | null => {
  const read = text(value);

  return read !== null && pattern.test(read) ? read : null;
};

// `days` is an object keyed "0" to "6" with a boolean each.
const openDays = (value: Json | undefined): number[] =>
  Object.entries(isJsonObject(value) ? value : {})
    .flatMap(([day, open]) =>
      open === true && /^[0-6]$/u.test(day) ? [Number(day)] : []
    )
    .toSorted((left, right) => left - right);

const toWindow = (raw: JsonObject): SendingWindow => ({
  days: openDays(raw.days),
  from: matching(field(raw.timing, "from"), CLOCK),
  name: text(raw.name),
  timezone: text(raw.timezone),
  to: matching(field(raw.timing, "to"), CLOCK),
});

/** The tag ids a campaign names in `email_tag_list`, without repeats. */
export const campaignTagIds = (raw: JsonObject): string[] => [
  ...new Set(list(raw.email_tag_list).flatMap((value) => text(value) ?? [])),
];

/**
 * The mailboxes a campaign sends from: `email_list` (addresses) and
 * `email_tag_list` (tag ids). `labels` holds the label of each tag id read;
 * a tag it lacks keeps its id with a null label and a note.
 */
export const toSenderSelection = (
  raw: JsonObject,
  labels: ReadonlyMap<string, string>,
  note: Note
): SenderSelection => {
  const entries = list(raw.email_list);
  const senders = entries.flatMap((value) => emailAddress(value) ?? []);

  if (senders.length < entries.length) {
    note(
      `Left out ${entries.length - senders.length} entries of campaign ${text(raw.id) ?? ""}'s email_list that are not email addresses.`
    );
  }

  const tags = campaignTagIds(raw).map((id) => ({
    id,
    label: labels.get(id) ?? null,
  }));

  if (tags.some((tag) => tag.label === null)) {
    note(
      `Campaign ${text(raw.id) ?? ""} names a tag Instantly did not return, so its label is null.`
    );
  }

  return { senders: [...new Set(senders)], tags };
};

/** The settings are fields of the campaign object itself. */
export const toCampaignSettings = (
  identity: Identity,
  raw: JsonObject,
  note: Note,
  labels: ReadonlyMap<string, string> = new Map()
): CampaignSettings => {
  const id = text(raw.id) ?? "";
  const schedule = raw.campaign_schedule;

  const setting = (value: Json | undefined, what: string, unit?: string) =>
    notNegative(count(value), { note, unit, vendor: "Instantly", what });

  return {
    ...recordBase(identity, id, raw),
    campaignRef: refTo(identity, id) ?? "",
    dailyLimit: setting(raw.daily_limit, "The campaign's daily limit"),
    dailyNewLeads: setting(
      raw.daily_max_leads,
      "The campaign's daily limit of new leads"
    ),
    endDate: matching(field(schedule, "end_date"), DATE),
    gapMinutes: setting(raw.email_gap, "The gap between emails", "minutes"),
    plainText: flag(raw.text_only),
    schedule: objects(field(schedule, "schedules")).map(toWindow),
    senderSelection: toSenderSelection(raw, labels, note),
    startDate: matching(field(schedule, "start_date"), DATE),
    stopOnAutoReply: flag(raw.stop_on_auto_reply),
    stopOnReply: flag(raw.stop_on_reply),
    tracking: {
      clicks: flag(raw.link_tracking),
      opens: flag(raw.open_tracking),
    },
  };
};

/**
 * One campaign's row of `GET /campaigns/analytics`: `leads_count` is every
 * lead and `completed_count` the leads the campaign was completed for. The
 * report does not split the rest. `skipped` is counted from the leads not
 * contacted (see skipped-count.ts), `null` when that count was not finished.
 */
export const toCampaignProgress = (
  identity: Identity,
  campaignId: string,
  raw: JsonObject,
  skipped: number | null
): CampaignProgress => ({
  ...recordBase(identity, campaignId, raw),
  blocked: null,
  campaignRef: refTo(identity, campaignId) ?? "",
  completed: count(raw.completed_count),
  failed: null,
  inProgress: null,
  leads: count(raw.leads_count),
  notStarted: null,
  skipped,
  stopped: null,
});

/** The three responses a mailbox's health is read from. */
export interface HealthParts {
  /** `GET /accounts/{email}`. */
  readonly account: JsonObject;
  /** `POST /accounts/test/vitals`. */
  readonly vitals: Json;
  /** `POST /accounts/warmup-analytics`. */
  readonly warmup: Json;
}

// The names the reference gives the account and warmup statuses that mean
// something is wrong.
const ACCOUNT_ISSUE = new Map([
  [-3, "Sending Error"],
  [-2, "Soft Bounce Error"],
  [-1, "Connection Error"],
]);

const WARMUP_ISSUE = new Map([
  [-3, "Warmup: Permanent Suspension"],
  [-2, "Warmup: Spam Folder Unknown"],
  [-1, "Warmup: Banned"],
]);

const issues = (account: JsonObject): string[] => {
  const found = [
    ACCOUNT_ISSUE.get(count(account.status) ?? Number.NaN),
    WARMUP_ISSUE.get(count(account.warmup_status) ?? Number.NaN),
    text(field(account.status_message, "response")),
    text(field(account.status_message, "e_message")),
  ].flatMap((issue) => issue ?? []);

  return [...new Set(found)];
};

// Active means Instantly is signed in; a Connection Error means it is not.
// The other statuses (paused, soft bounce, sending error) do not say.
const connected = (account: JsonObject): boolean | null => {
  const status = count(account.status);

  if (status === 1) {
    return true;
  }

  return status === -1 ? false : null;
};

// The DNS test answers per domain, in a list of passes and a list of failures.
const vitalsFor = (
  vitals: Json,
  domain: string | null
): JsonObject | undefined => {
  const entries = [
    ...objects(field(vitals, "success_list")),
    ...objects(field(vitals, "failure_list")),
  ];

  return (
    entries.find((entry) => text(entry.domain)?.toLowerCase() === domain) ??
    (entries.length === 1 ? entries[0] : undefined)
  );
};

// A record the resolver could not check is reported as failing, although
// it may exist. That is unknown, not a failure.
const dnsRecord = (
  entry: JsonObject | undefined,
  key: string
): boolean | null =>
  list(entry?.indeterminate).includes(key) ? null : flag(entry?.[key]);

// `aggregate_data` is keyed by mailbox address.
const warmupFor = (
  warmup: Json,
  address: string | null
): SenderHealth["warmup"] => {
  const totals = field(warmup, "aggregate_data");

  const [, entry] =
    Object.entries(isJsonObject(totals) ? totals : {}).find(
      ([key]) => key.trim().toLowerCase() === address
    ) ?? [];

  return isJsonObject(entry)
    ? {
        inbox: count(entry.landed_inbox),
        received: count(entry.received),
        score: count(entry.health_score),
        sent: count(entry.sent),
        spam: count(entry.landed_spam),
      }
    : null;
};

export const toSenderHealth = (
  identity: Identity,
  id: string,
  parts: HealthParts
): SenderHealth => {
  const address = emailAddress(parts.account.email);
  const sourceId = address ?? id;
  const domain = address?.split("@").at(-1) ?? null;
  const vitals = vitalsFor(parts.vitals, domain);

  return {
    ...recordBase(identity, sourceId, {
      account: parts.account,
      vitals: parts.vitals,
      warmup: parts.warmup,
    }),
    // Instantly reports block lists per inbox placement test, not per mailbox.
    blacklisted: null,
    checkedAt: null,
    connected: connected(parts.account),
    dns: {
      dkim: dnsRecord(vitals, "dkim"),
      dmarc: dnsRecord(vitals, "dmarc"),
      mx: dnsRecord(vitals, "mx"),
      spf: dnsRecord(vitals, "spf"),
    },
    domain,
    issues: issues(parts.account),
    senderRef: refTo(identity, sourceId) ?? "",
    warmup: warmupFor(parts.warmup, address),
  };
};

/**
 * `GET /lead-lists`. The list object carries no count of its leads, so `size`
 * is the `total_leads` of the list's verification statistics when the read
 * fetched them, and `null` on a listing.
 */
export const toLeadList = (
  identity: Identity,
  raw: JsonObject,
  size: number | null = null
): LeadList => {
  const id = text(raw.id) ?? "";

  return {
    ...recordBase(identity, id, raw),
    createdAt: timestamp(raw.timestamp_created),
    kind: "leads",
    name: text(raw.name) ?? id,
    size,
  };
};

const blockKind = (raw: JsonObject): BlockEntry["kind"] => {
  const isDomain = flag(raw.is_domain);

  if (isDomain === null) {
    return "other";
  }

  return isDomain ? "domain" : "email";
};

/**
 * `GET /block-lists-entries`: an address or a whole domain. An entry with no
 * value blocks nothing that can be named, so it is skipped.
 */
export const toBlockEntry = (
  identity: Identity,
  raw: JsonObject
): BlockEntry[] => {
  const value = text(raw.bl_value)?.toLowerCase();

  return value === undefined
    ? []
    : [
        {
          ...recordBase(identity, text(raw.id) ?? "", raw),
          createdAt: timestamp(raw.timestamp_created),
          kind: blockKind(raw),
          value,
        },
      ];
};

/** `GET /custom-tags`: a tag for mailboxes and campaigns. */
export const toTag = (identity: Identity, raw: JsonObject): Tag => {
  const id = text(raw.id) ?? "";

  return {
    ...recordBase(identity, id, raw),
    description: text(raw.description),
    name: text(raw.label) ?? id,
  };
};

const TEST_STATUS = new Map<number, PlacementTest["status"]>([
  [1, "active"],
  [2, "paused"],
  [3, "completed"],
]);

// `type` is documented as "a one-time test or an automated test" with the
// values 1 and 2 and no names beside them, so they are read in that order.
const TEST_KIND = new Map<number, NonNullable<PlacementTest["kind"]>>([
  [1, "one_time"],
  [2, "automated"],
]);

/** `GET /inbox-placement-tests`. Instantly gives a test no start or end date. */
export const toPlacementTest = (
  identity: Identity,
  raw: JsonObject
): PlacementTest => {
  const id = text(raw.id) ?? "";

  return {
    ...recordBase(identity, id, raw),
    campaignRef: refTo(identity, text(raw.campaign_id)),
    createdAt: timestamp(raw.timestamp_created),
    endsAt: null,
    kind: TEST_KIND.get(count(raw.type) ?? Number.NaN) ?? null,
    name: text(raw.name) ?? id,
    nextRunAt: timestamp(raw.timestamp_next_run),
    startsAt: null,
    status: TEST_STATUS.get(count(raw.status) ?? Number.NaN) ?? "unknown",
  };
};

// 1 is active; -1 is disabled after delivery failures.
const webhookActive = (raw: JsonObject): boolean | null => {
  const status = count(raw.status);

  if (status === 1) {
    return true;
  }

  return status === -1 ? false : null;
};

// The headers Instantly sends with each delivery can carry a credential, so
// they are left out of the payload kept on the record.
const withoutHeaders = (raw: JsonObject): Json =>
  withoutKeys(raw, /^headers$/iu);

/** `GET /webhooks`: one webhook listens for one event type, or `all_events`. */
export const toWebhook = (
  identity: Identity,
  raw: JsonObject
): WebhookSubscription => ({
  ...recordBase(identity, text(raw.id) ?? "", withoutHeaders(raw)),
  active: webhookActive(raw),
  campaignRefs: refsTo(identity, [text(raw.campaign)]),
  createdAt: timestamp(raw.timestamp_created),
  // `all_events` is every event Instantly sends.
  eventTypes: eventTypesOf(
    text(raw.event_type) === "all_events"
      ? [...EVENT_TYPES.keys()]
      : [text(raw.event_type) ?? ""],
    EVENT_TYPES
  ),
  // A webhook for a custom lead label has no event type.
  events: [text(raw.event_type)].flatMap((event) => event ?? []),
  name: text(raw.name),
  url: text(raw.target_hook_url) ?? "",
});
