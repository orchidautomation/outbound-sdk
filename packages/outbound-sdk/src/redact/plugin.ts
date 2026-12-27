// outbound-sdk/redact: masks personal data in results before they reach a
// caller, an agent or a report. List it first so it is the outermost plugin.
//
// It fails closed: a record it does not recognise is refused, never passed
// through unprotected. The vendor's raw payload is always dropped, because it
// holds everything the normalized fields were taken from.
//
// Ids and refs: some vendors use an email address or a LinkedIn profile URL
// as a record's id (a mailbox on Instantly, a lead on HeyReach), so that part
// of `ref`, `sourceId`, every `*Ref` field and every person key is replaced
// by a token. An address or a profile is how records are counted and joined,
// so it never becomes one shared `[redacted]`, which would merge everyone
// into one person (OUT-122). The token is a keyed hash, under the caller's
// `key` or `OUTBOUND_REDACT_KEY`, or under `mask` with neither a key made
// for this plugin, and never shown. The `email` and `linkedinUrl` fields get
// the same token as the id: two people keep two refs and a reply still joins
// its lead, and the token cannot be traced back to the address or profile
// without the key. Under `hash` every masked value becomes such a token, so a
// record keeps its ref from one run to the next; with no key it is a plain
// digest anyone can recompute, which is deprecated and says so. What
// remains: an id the vendor made up (a number, a UUID) is not personal data
// and stays, and so does a bare profile slug with no URL around it, which
// cannot be told apart from one.

import type { Lead, OutboundEvent } from "../internal/entities.ts";
import { OutboundError } from "../internal/errors.ts";
import type { Json, JsonObject } from "../internal/json.ts";
import { isJsonObject, isString } from "../internal/json.ts";
import type { ListAll } from "../internal/outbound/api.ts";
import type {
  Operation,
  OperationOutput,
  OutboundRecord,
} from "../internal/outbound/operations.ts";
import type { OutboundPlugin } from "../internal/outbound/plugins.ts";
import {
  hashableValue,
  mapStrings,
  maskEach,
  maskId,
  maskIdentifier,
  maskIdentifiers,
  maskIf,
  MASK,
  masksFor,
} from "./masks.ts";
import type { Fields, Masks, RedactField } from "./masks.ts";
import {
  checkedKey,
  KEYLESS_NOTES,
  refuseUnknownTokens,
  scopeOf,
  TOKEN,
  warnUnkeyedHash,
} from "./tokens.ts";
import type { Identifier, Known } from "./tokens.ts";

export type { RedactField };

export { KNOWN_TOKENS, MIN_KEY_LENGTH, REDACT_KEY_ENV } from "./tokens.ts";

export interface RedactOptions {
  /**
   * What to mask. Defaults to `ALL_FIELDS`: everything but `title` and
   * `location`, which stay as they are unless named here. On LinkedIn the
   * title is the headline the prospect writes.
   */
  readonly fields?: readonly RedactField[] | undefined;
  /**
   * `mask` replaces a value with `[redacted]`, and an address or a profile
   * with a keyed token, so people can still be counted and joined. `hash`
   * replaces every value with a token under the key. `hash` with no key is
   * deprecated: its tokens can be computed from a guessed address, so it
   * warns once on stderr and adds a note to every answer.
   */
  readonly strategy?: "hash" | "mask" | undefined;
  /**
   * A secret, at least `MIN_KEY_LENGTH` (32) characters, that keys the
   * tokens. Defaults to `OUTBOUND_REDACT_KEY`, as in the CLI and
   * `outbound mcp`. With it the same person gets the same token in every
   * instance and process given the same key, under `mask` and `hash` alike,
   * so redacted data can be joined across runs. Without it `mask` makes a
   * random key for each plugin, and `hash` is unkeyed. Anyone holding the
   * key can test a guessed address against a token, and a new key gives
   * every person a new token.
   */
  readonly key?: string | undefined;
}

export const ALL_FIELDS: readonly RedactField[] = [
  "body",
  "company",
  "custom",
  "email",
  "linkedin",
  "name",
  "phone",
  "subject",
];

export { MASK };

/** What `redact` adds to the instance, so other plugins and tools can see what is masked. */
export interface RedactExtension {
  readonly redacted: {
    readonly fields: readonly RedactField[];
    readonly strategy: "hash" | "mask";
    /** Whether masked identifiers stay the same across plugin instances and processes. */
    readonly stableAcrossRuns: boolean;
    /**
     * What this redact writes in place of `value` in a masked field: the
     * token under `hash`, so a caller can find a known address among
     * hashed records without the records holding it; `[redacted]` under
     * `mask`, whose tokens for addresses and profiles are keyed and never
     * given out.
     */
    readonly hash: (value: string) => string;
    /**
     * What a token this redact wrote for an address or a profile stands for,
     * `email` or `linkedin`, or `null` when it wrote no such token. The
     * value itself is never given out: a call that names the token, in a ref
     * or a field, reaches the vendor with the value in its place, and its
     * answer comes back masked.
     */
    readonly resolves: (token: string) => Identifier | null;
    /**
     * The leads behind the address tokens given, in one campaign or all,
     * read with the addresses in their place and returned masked. A token
     * this redact did not write for an address is left out.
     */
    readonly leadsByToken: (
      tokens: readonly string[],
      campaign: string | null
    ) => ListAll<Lead>;
  };
}

const maskCustom = (
  masks: Masks,
  custom: Readonly<Record<string, string>>
): Record<string, string> =>
  masks.has("custom")
    ? Object.fromEntries(
        Object.keys(custom).map((key) => [
          key,
          masks.replace(custom[key] ?? "") ?? MASK,
        ])
      )
    : { ...custom };

const BLOCK_FIELDS = new Map<string, Identifier>([
  ["email", "email"],
  ["linkedin", "linkedin"],
]);

/** The URL's origin and nothing after it: the path and query are where a secret goes. */
const maskWebhookUrl = (url: string): string => {
  try {
    return `${new URL(url).origin}/${MASK}`;
  } catch {
    return MASK;
  }
};

// Records are told apart by a field only that kind has.
const redactFields = (masks: Masks, record: OutboundRecord): OutboundRecord => {
  if ("scope" in record) {
    // Metric rows hold counts only, and a ref to what was counted.
    return record;
  }

  if ("direction" in record) {
    const message = {
      ...record,
      bodyHtml: maskIf(masks, "body", record.bodyHtml),
      bodyText: maskIf(masks, "body", record.bodyText),
      raw: null,
      subject: maskIf(masks, "subject", record.subject),
    };

    if (record.leadEmail !== undefined) {
      message.leadEmail = maskIdentifier(masks, "email", record.leadEmail);
    }

    return message;
  }

  if ("custom" in record) {
    return {
      ...record,
      company: maskIf(masks, "company", record.company),
      // The company's LinkedIn page and its website name the company too.
      companyLinkedinUrl: maskIf(masks, "company", record.companyLinkedinUrl),
      custom: maskCustom(masks, record.custom),
      email: maskIdentifier(masks, "email", record.email),
      firstName: maskIf(masks, "name", record.firstName),
      lastName: maskIf(masks, "name", record.lastName),
      linkedinUrl: maskIdentifier(masks, "linkedin", record.linkedinUrl),
      location: maskIf(masks, "location", record.location),
      phone: maskIf(masks, "phone", record.phone),
      raw: null,
      title: maskIf(masks, "title", record.title),
      website: maskIf(masks, "company", record.website),
    };
  }

  if ("value" in record) {
    // A block list entry names a person only when it is an address or a profile.
    const blocked = BLOCK_FIELDS.get(record.kind);

    return {
      ...record,
      raw: null,
      value:
        blocked === undefined
          ? record.value
          : (maskIdentifier(masks, blocked, record.value) ?? MASK),
    };
  }

  if ("eventTypes" in record) {
    // A webhook holds no person, but its URL carries the shared secret the
    // SDK tells you to put there, in the path or the query.
    return { ...record, raw: null, url: maskWebhookUrl(record.url) };
  }

  if (
    "steps" in record ||
    "inProgress" in record ||
    "nextRunAt" in record ||
    "schedule" in record ||
    "dns" in record ||
    "size" in record ||
    "url" in record ||
    "description" in record
  ) {
    // Sequences hold template text; progress, settings, health, lists,
    // webhooks and tags hold no person.
    return { ...record, raw: null };
  }

  if ("kind" in record) {
    return {
      ...record,
      address: maskIdentifier(masks, "email", record.address),
      linkedinUrl: maskIdentifier(masks, "linkedin", record.linkedinUrl),
      name: maskIf(masks, "name", record.name),
      raw: null,
    };
  }

  if ("tags" in record || "name" in record) {
    // Campaigns and workspaces hold no person.
    return { ...record, raw: null };
  }

  throw new OutboundError(
    "Unsupported",
    "The redact plugin does not recognise this record, so it will not pass it through"
  );
};

const redactRecord = (masks: Masks, record: OutboundRecord): OutboundRecord =>
  maskIdentifiers(masks, redactFields(masks, record));

const maskEventField = (
  masks: Masks,
  field: RedactField,
  value: string
): string | null =>
  field === "email" || field === "linkedin"
    ? maskIdentifier(masks, field, value)
    : maskIf(masks, field, value);

const EVENT_FIELDS = new Map<string, RedactField>([
  ["leadEmail", "email"],
  ["leadLinkedinId", "linkedin"],
  ["leadName", "name"],
  ["linkedinUrl", "linkedin"],
  ["senderEmail", "email"],
  ["subject", "subject"],
  ["text", "body"],
]);

const redactEventData = (
  masks: Masks,
  data: Readonly<Record<string, Json>>
): JsonObject => {
  const result: JsonObject = {};

  for (const [key, value] of Object.entries(data)) {
    const field = EVENT_FIELDS.get(key);

    if (field === undefined) {
      // An object could hold anything, so only plain values are kept.
      // An address or a profile inside any other text (a CRM reference) goes too.
      result[key] =
        isJsonObject(value) || Array.isArray(value)
          ? MASK
          : mapStrings(value, (text) => maskId(masks, text));
    } else {
      result[key] = isString(value)
        ? maskEventField(masks, field, value)
        : null;
    }
  }

  return result;
};

// A vendor's error can quote what it was asked for, so a call sent with a
// value in place of a token fails with the token put back and no cause.
const remasked = (known: Known, error: OutboundError): OutboundError =>
  new OutboundError(error.code, known.remask(error.message), {
    aborted: error.aborted,
    limit: error.limit,
    permanent: error.permanent,
    provider: error.provider,
    retryAfterMs: error.retryAfterMs,
    status: error.status,
    timedOut: error.timedOut,
  });

/**
 * A query with the value of each token this redact wrote, in every string
 * and list of strings: a lead's id in `leadId`, a thread id, addresses.
 * `undefined` when it held none.
 */
type OperationQuery = Extract<Operation, { readonly query: unknown }>["query"];

const unmaskedQuery = (
  known: Known,
  query: OperationQuery
): Fields | undefined => {
  if (JSON.stringify(query).match(TOKEN) === null) {
    return undefined;
  }

  // SAFETY: a query holds strings, numbers, booleans, lists of strings and a cursor.
  const fields = query as Fields;

  return Object.fromEntries(
    Object.entries(fields).map(([key, value]) => [
      key,
      // A cursor holds what the vendor gave, which can be an address.
      key === "next" && value !== undefined
        ? mapStrings(value, (text) => known.unmask(text))
        : maskEach(value, (text) => known.unmask(text)),
    ])
  );
};

/**
 * The call with the value of each token this redact wrote in place of it,
 * in its id or anywhere in its query, so a filter such as a lead timeline's
 * `leadId` reaches the vendor as the real value.
 */
const unmasked = (known: Known, operation: Operation): Operation => {
  if ("id" in operation) {
    const id = known.unmask(operation.id);

    return id === operation.id ? operation : { ...operation, id };
  }

  const query = unmaskedQuery(known, operation.query);

  // SAFETY: only strings were replaced, each by a string, so the query keeps its type.
  return query === undefined
    ? operation
    : ({ ...operation, query } as Operation);
};

/** Masks emails, names, companies, LinkedIn URLs, custom fields and message text. */
export const redact = (
  options: RedactOptions = {}
): OutboundPlugin<RedactExtension> => {
  const fields = new Set(options.fields ?? ALL_FIELDS);
  const strategy = options.strategy ?? "mask";

  const key = checkedKey(options.key);
  const masks = masksFor(fields, strategy, key);
  const note = key === undefined ? KEYLESS_NOTES[strategy] : undefined;

  if (strategy === "hash" && key === undefined) {
    warnUnkeyedHash();
  }

  const scope = scopeOf(fields, strategy, key);

  return {
    // Asking for bodies while they are being removed is a contradiction, so
    // the capability is turned off and the request is refused up front.
    // A native read returns the vendor's payload untouched, so it is turned off.
    capabilities: (capabilities) =>
      fields.has("body")
        ? { ...capabilities, "messages.body": false, native: false }
        : { ...capabilities, native: false },
    // What this redact masks and under which key, so a store never hands
    // an entry masked one way to an instance that masks another.
    keyScope: scope,
    event: (event): OutboundEvent =>
      maskIdentifiers(masks, {
        ...event,
        data: redactEventData(masks, event.data),
        raw: null,
      }),
    extend: (outbound) => ({
      redacted: {
        fields: [...fields].toSorted(),
        hash: (value) => masks.replace(hashableValue(value)) ?? MASK,
        leadsByToken: (tokens, campaign) => {
          const emails = tokens.flatMap((token) =>
            masks.known.kindOf(token) === "email"
              ? masks.known.unmask(token)
              : []
          );

          return campaign === null
            ? outbound.leads.listAll({ emails })
            : outbound.campaign(campaign).leads.listAll({ emails });
        },
        resolves: (token) => masks.known.kindOf(token),
        stableAcrossRuns: key !== undefined || strategy === "hash",
        strategy,
      },
    }),
    name: "redact",
    wrap: async (operation, next, info): Promise<OperationOutput> => {
      const sent = unmasked(masks.known, operation);

      refuseUnknownTokens(sent, info.provider);

      let output: OperationOutput;

      try {
        output = await next(sent);
      } catch (error) {
        throw sent !== operation && OutboundError.is(error)
          ? remasked(masks.known, error)
          : error;
      }

      const items = output.items.map((record) => redactRecord(masks, record));

      // The cursor goes back to the caller, who can read it: a vendor can
      // page by an address, so it gets the tokens the ids get.
      const cursor =
        output.next === undefined
          ? undefined
          : mapStrings(output.next, (text) => maskId(masks, text));

      const masked =
        cursor === undefined
          ? { ...output, items }
          : { ...output, items, next: cursor };

      // Said only where a token was written, which is where it matters.
      return note === undefined ||
        JSON.stringify([items, cursor]).match(TOKEN) === null
        ? masked
        : { ...masked, notes: [...(output.notes ?? []), note] };
    },
  };
};
