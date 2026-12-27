// What redact does to one value: the masks for a set of fields, and the ids,
// refs, person keys and cursors that carry an address or a profile URL.

import type { Json } from "../internal/json.ts";
import { isJsonArray, isJsonObject, isString } from "../internal/json.ts";
import { makeRef, parseRef } from "../internal/ref.ts";
import { stableId } from "../internal/sha256.ts";
import { profileSlug } from "../internal/url.ts";
import { keyedToken, knownTokens } from "./tokens.ts";
import type { Identifier, Known } from "./tokens.ts";

export type RedactField =
  | "body"
  | "company"
  | "custom"
  | "email"
  | "linkedin"
  | "location"
  | "name"
  | "phone"
  | "subject"
  | "title";

export const MASK = "[redacted]";

export type Replace = (value: string | null) => string | null;

const replacer = (
  strategy: "hash" | "mask",
  secret: string | undefined
): Replace => {
  const hashed =
    secret === undefined
      ? (value: string) => `redacted:${stableId(value).slice(0, 16)}`
      : keyedToken(secret);

  return (value) => {
    if (value === null) {
      return null;
    }

    return strategy === "mask" ? MASK : hashed(value);
  };
};

export interface Masks {
  readonly has: (field: RedactField) => boolean;
  readonly replace: Replace;
  readonly known: Known;
  /** What an address or a profile in an id becomes: one token per person. */
  readonly token: (
    kind: Identifier,
    value: string,
    original?: string
  ) => string;
  /** What an `email` or `linkedinUrl` field becomes. */
  readonly identifier: (
    field: Identifier,
    value: string | null
  ) => string | null;
}

/** The value an identifier is tokenized from: lowercased address or profile slug. */
export const normalizedIdentifier = (kind: Identifier, value: string): string =>
  kind === "email" ? value.toLowerCase() : (profileSlug(value) ?? value);

const EMAIL_LIKE = /^[^\s@:]+@[^\s@:]+(?:\.[^\s@:]+)+$/u;

/** Normalizes an address or profile URL given to `redacted.hash`, leaving other text as it is. */
export const hashableValue = (value: string): string => {
  const slug = profileSlug(value);

  if (slug !== null) {
    return slug;
  }

  return EMAIL_LIKE.test(value) ? value.toLowerCase() : value;
};

export const maskIdentifier = (
  masks: Masks,
  field: Identifier,
  value: string | null
): string | null => (masks.has(field) ? masks.identifier(field, value) : value);

export const masksFor = (
  fields: ReadonlySet<RedactField>,
  strategy: "hash" | "mask",
  secret: string | undefined
): Masks => {
  const replace = replacer(strategy, secret);
  const has = (field: RedactField): boolean => fields.has(field);
  const known = knownTokens();

  const tokenWith =
    (make: (value: string) => string) =>
    (kind: Identifier, value: string, original = value): string =>
      known.remember(make(normalizedIdentifier(kind, value)), kind, original);

  // Normalized as in an id, so the field and the ref get the same token.
  if (strategy === "hash") {
    const token = tokenWith((value) => replace(value) ?? MASK);

    return {
      has,
      identifier: (field, value) =>
        value === null ? null : token(field, value),
      known,
      replace,
      token,
    };
  }

  const token = tokenWith(keyedToken(secret));

  return {
    has,
    identifier: (field, value) => (value === null ? null : token(field, value)),
    known,
    replace,
    token,
  };
};

export const maskIf = (
  masks: Masks,
  field: RedactField,
  value: string | null
): string | null => (masks.has(field) ? masks.replace(value) : value);

/** Masks each string inside a JSON value, however deep. */
export const mapStrings = (
  value: Json,
  mask: (text: string) => string
): Json => {
  if (isString(value)) {
    return mask(value);
  }

  if (isJsonArray(value)) {
    return value.map((item) => mapStrings(item, mask));
  }

  return isJsonObject(value)
    ? Object.fromEntries(
        Object.entries(value).map(([key, item]) => [
          key,
          item === undefined ? item : mapStrings(item, mask),
        ])
      )
    : value;
};

const EMAIL_IN_ID = /[^\s@:/]+@[^\s@:/]+\.[^\s@:/]+/gu;

// A profile URL is replaced whole, by its slug's token; an address is replaced
// where it stands. Both are lowercased first, so one person gives one token.
export const maskId = (masks: Masks, id: string): string => {
  const slug = masks.has("linkedin") ? profileSlug(id) : null;

  if (slug !== null) {
    return masks.token("linkedin", slug, id);
  }

  return masks.has("email")
    ? id.replaceAll(EMAIL_IN_ID, (address) =>
        masks.token("email", address.toLowerCase(), address)
      )
    : id;
};

export const maskRef = (masks: Masks, ref: string): string => {
  const parts = parseRef(ref);

  return parts === null
    ? maskId(masks, ref)
    : makeRef(parts.provider, parts.workspaceId, maskId(masks, parts.sourceId));
};

const KEY_FIELDS: readonly Identifier[] = ["email", "linkedin"];

// The identity plugin's `email:` and `linkedin:` keys keep their prefix.
export const maskKey = (masks: Masks, key: string): string => {
  const field = KEY_FIELDS.find((name) => key.startsWith(`${name}:`));

  return field === undefined || !masks.has(field)
    ? key
    : `${field}:${masks.token(field, key.slice(field.length + 1))}`;
};

export const maskEach = (
  value: Json | undefined,
  mask: (text: string) => string
): Json | undefined => {
  if (isString(value)) {
    return mask(value);
  }

  return isJsonArray(value)
    ? value.map((item) => (isString(item) ? mask(item) : item))
    : value;
};

export type Fields = Readonly<Record<string, Json | undefined>>;

/** Masks the ids, the refs and the person keys a record or an event carries. */
export const maskIdentifiers = <Item extends Fields>(
  masks: Masks,
  item: Item
): Item => {
  const changed: Record<string, Json | undefined> = {};

  for (const [key, value] of Object.entries(item)) {
    if (key === "sourceId") {
      changed[key] = maskEach(value, (id) => maskId(masks, id));
    } else if (key === "ref" || key.endsWith("Ref") || key.endsWith("Refs")) {
      changed[key] = maskEach(value, (ref) => maskRef(masks, ref));
    } else if (key === "personKey" || key === "personKeys") {
      changed[key] = maskEach(value, (personKey) => maskKey(masks, personKey));
    }
  }

  // SAFETY: only strings were replaced, each by a string, so the shape is the same.
  return { ...item, ...changed } as Item;
};
