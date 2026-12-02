// Replaces personal data in a record with stable placeholders. The same
// value always gets the same placeholder, so separately recorded files still
// join after scrubbing. The vendor's raw payload is dropped.

import type {
  BlockEntry,
  CampaignProgress,
  CampaignSettings,
  LeadList,
  PlacementTest,
  SenderHealth,
  Tag,
  WebhookSubscription,
} from "../internal/entities-account.ts";
import type { Lead, Sequence } from "../internal/entities.ts";
import type { OutboundRecord } from "../internal/outbound/operations.ts";
import { makeRef, parseRef } from "../internal/ref.ts";
import { hmacSha256Hex } from "../internal/sha256.ts";
import { profileSlug } from "../internal/url.ts";

export interface Scrubber {
  readonly record: (record: OutboundRecord) => OutboundRecord;
}

type Kind =
  | "campaign"
  | "company"
  | "email"
  | "linkedin"
  | "person"
  | "value"
  | "workspace";

const FORMAT: Readonly<Record<Kind, (digest: string) => string>> = {
  campaign: (digest) => `Campaign ${digest}`,
  company: (digest) => `Company ${digest}`,
  email: (digest) => `person-${digest}@example.com`,
  linkedin: (digest) => `https://www.linkedin.com/in/example-person-${digest}`,
  person: (digest) => `Person ${digest}`,
  value: (digest) => `value-${digest}`,
  workspace: (digest) => `Workspace ${digest}`,
};

// A public, domain-specific key keeps placeholder output deterministic; it is
// a pseudonym, not a secret or protection against correlation across files.
const PLACEHOLDER_KEY = new TextEncoder().encode(
  "outbound-sdk-fixture-placeholder-v1"
);

const PLACEHOLDER_DIGEST_LENGTH = 16;

const makePlaceholder = (kind: Kind, value: string | null): string | null => {
  if (value === null) {
    return null;
  }

  const digest = hmacSha256Hex(
    PLACEHOLDER_KEY,
    `${kind}:${value.toLowerCase()}`
  ).slice(0, PLACEHOLDER_DIGEST_LENGTH);

  return FORMAT[kind](digest);
};

type Identified = OutboundRecord & {
  readonly ref: string;
  readonly sourceId: string;
};

interface Tools {
  readonly placeholder: (kind: Kind, value: string | null) => string | null;
  readonly scrubRef: (ref: string | null) => string | null;
  readonly base: <Item extends Identified>(
    item: Item
  ) => Item & { raw: null; ref: string; sourceId: string };
}

// The account-level records, told apart by a field only that kind has.
type AccountRecord =
  | BlockEntry
  | CampaignProgress
  | CampaignSettings
  | LeadList
  | PlacementTest
  | SenderHealth
  | Sequence
  | Tag
  | WebhookSubscription;

const isAccountRecord = (record: OutboundRecord): record is AccountRecord =>
  "steps" in record ||
  "description" in record ||
  "inProgress" in record ||
  "nextRunAt" in record ||
  "schedule" in record ||
  "dns" in record ||
  "value" in record ||
  "size" in record ||
  "url" in record;

// Some vendors use an email address or a profile URL as the id, so refs can
// carry one.
const scrubId = (id: string): string => {
  if (profileSlug(id) !== null) {
    return makePlaceholder("linkedin", id) ?? id;
  }

  return id.includes("@") ? (makePlaceholder("email", id) ?? id) : id;
};

const scrubReference = (ref: string | null): string | null => {
  const parts = ref === null ? null : parseRef(ref);

  return parts === null
    ? ref
    : makeRef(parts.provider, parts.workspaceId, scrubId(parts.sourceId));
};

const scrubBase = <Item extends Identified>(item: Item) => ({
  ...item,
  raw: null,
  ref: scrubReference(item.ref) ?? item.ref,
  sourceId: scrubId(item.sourceId),
});

const accountRecord = (
  { base, placeholder, scrubRef }: Tools,
  record: AccountRecord
): OutboundRecord => {
  if ("steps" in record || "description" in record) {
    return base(record);
  }

  // Settings and progress name their campaign and nobody else.
  if ("schedule" in record || "inProgress" in record) {
    return {
      ...base(record),
      campaignRef: scrubRef(record.campaignRef) ?? record.campaignRef,
    };
  }

  // A placement test names its campaign, and its own name is the account's.
  if ("nextRunAt" in record) {
    return {
      ...base(record),
      campaignRef: scrubRef(record.campaignRef),
      name: placeholder("value", record.name) ?? record.name,
    };
  }

  if ("dns" in record) {
    return {
      ...base(record),
      domain: record.domain === null ? null : "example.com",
      senderRef: scrubRef(record.senderRef) ?? record.senderRef,
    };
  }

  if ("value" in record) {
    return {
      ...base(record),
      value: placeholder("value", record.value) ?? record.value,
    };
  }

  if ("size" in record) {
    return {
      ...base(record),
      name: placeholder("value", record.name) ?? record.name,
    };
  }

  return {
    ...base(record),
    campaignRefs: record.campaignRefs.map((ref) => scrubRef(ref) ?? ref),
    name: placeholder("value", record.name),
    url: "https://example.com/webhook",
  };
};

// A fixed stand-in for a value that names someone, kept `null` when the
// record had none.
const standIn = (value: string | null, fake: string): string | null =>
  value === null ? null : fake;

// A lead with everything that names the person or the company replaced.
const leadRecord = ({ base, placeholder }: Tools, record: Lead) => ({
  ...base(record),
  company: placeholder("company", record.company),
  companyLinkedinUrl: standIn(
    record.companyLinkedinUrl,
    "https://www.linkedin.com/company/example-co"
  ),
  custom: Object.fromEntries(
    Object.entries(record.custom).map(([key, value]) => [
      key,
      placeholder("value", value) ?? "",
    ])
  ),
  email: placeholder("email", record.email),
  firstName: standIn(record.firstName, "Person"),
  lastName:
    placeholder("person", record.lastName)?.replace("Person ", "") ?? null,
  linkedinUrl: placeholder("linkedin", record.linkedinUrl),
  location: standIn(record.location, "Example City"),
  phone: standIn(record.phone, "+15550000000"),
  website: standIn(record.website, "https://example.com"),
});

interface Identifiers {
  readonly email: string | null;
  readonly linkedinUrl: string | null;
}

/**
 * The identity plugin's `personKey` and `personKeys`, when it sits inside this
 * plugin: rebuilt from the placeholders, so the keys name nobody and scrubbed
 * records still link.
 */
const withPersonKeys = <Item extends Identifiers>(
  original: OutboundRecord,
  scrubbed: Item
): Item => {
  if (!("personKeys" in original)) {
    return scrubbed;
  }

  const slug = profileSlug(scrubbed.linkedinUrl);

  const personKeys = [
    scrubbed.email === null ? null : `email:${scrubbed.email}`,
    slug === null ? null : `linkedin:${slug}`,
  ].filter((key) => key !== null);

  return { ...scrubbed, personKey: personKeys[0] ?? null, personKeys };
};

export const createScrubber = (): Scrubber => ({
  record: (record) => {
    if ("scope" in record) {
      return {
        ...record,
        scopeRef: scrubReference(record.scopeRef) ?? record.scopeRef,
      };
    }

    if ("direction" in record) {
      const message = {
        ...scrubBase(record),
        bodyHtml: null,
        bodyText: record.bodyText === null ? null : "[body]",
        leadRef: scrubReference(record.leadRef),
        senderRef: scrubReference(record.senderRef),
        subject: record.subject === null ? null : "[subject]",
      };

      if (record.leadEmail !== undefined) {
        // Instantly names a message's lead by address: the lead's own placeholder.
        message.leadEmail = makePlaceholder("email", record.leadEmail);
      }

      return message;
    }

    if ("custom" in record) {
      return withPersonKeys(
        record,
        leadRecord(
          {
            base: scrubBase,
            placeholder: makePlaceholder,
            scrubRef: scrubReference,
          },
          record
        )
      );
    }

    if (isAccountRecord(record)) {
      return accountRecord(
        {
          base: scrubBase,
          placeholder: makePlaceholder,
          scrubRef: scrubReference,
        },
        record
      );
    }

    if ("kind" in record) {
      return {
        ...scrubBase(record),
        address: makePlaceholder("email", record.address),
        linkedinUrl: makePlaceholder("linkedin", record.linkedinUrl),
        name: makePlaceholder("person", record.name),
      };
    }

    if ("tags" in record) {
      return {
        ...scrubBase(record),
        name: makePlaceholder("campaign", record.name) ?? record.name,
      };
    }

    return {
      ...scrubBase(record),
      name: makePlaceholder("workspace", record.name) ?? record.name,
    };
  },
});
