// Request building for HeyReach. Describes each request; the request engine
// sends it. Auth is the `X-API-KEY` header. Most reads are POST with a JSON body.

import type {
  HttpMethod,
  RawDescriptor,
  RequestSpec,
} from "../internal/adapter.ts";
import { createVendorClient } from "../internal/client.ts";
import type { VendorClient } from "../internal/client.ts";
import { requireObject } from "../internal/errors.ts";
import { isJsonObject, objects } from "../internal/json.ts";
import type { Json, JsonObject } from "../internal/json.ts";
import { listIn } from "../internal/lists.ts";
import type { Identity } from "../internal/record.ts";
import { BASE_URL } from "./capabilities.ts";

export interface ClientOptions {
  readonly apiKey: string;
  readonly baseUrl: string | undefined;
  readonly identity: Identity;
}

export interface HeyReachClient extends VendorClient {
  readonly identity: Identity;
  readonly raw: RawDescriptor;
  /** Narrows a response to one object, or throws a `Provider` error. */
  readonly object: (body: Json, path: string) => JsonObject;
  /** The `items` array every HeyReach list answers with, or a `Provider` error. */
  readonly items: (body: Json | undefined, path: string) => JsonObject[];
}

// Every documented POST that only reads. Anything else sent with POST writes.
const READ_POSTS = new Set([
  "/MyNetwork/GetMyNetworkForSender",
  "/MyNetwork/IsConnection",
  "/blacklist/GetCompanies",
  "/blacklist/GetLeads",
  "/campaign/GetAll",
  "/campaign/GetCampaignsForLead",
  "/campaign/GetLeadsFromCampaign",
  "/inbox/GetConversationsV2",
  "/inbox/GetConversationsV3",
  "/lead/GetLead",
  "/lead/GetTags",
  "/li_account/GetAll",
  "/list/GetAll",
  "/list/GetCompaniesFromList",
  "/list/GetLeadsFromList",
  "/list/GetListsForLead",
  "/management/organizations/linkedin-accounts",
  "/management/organizations/users",
  "/stats/GetOverallStats",
  "/stats/GetOverallStatsByCampaign",
  "/webhooks/GetAllWebhooks",
]);

// POST /management/organizations/users/workspaces/{workspaceId} lists users.
const READ_POST_PATTERN =
  /^\/management\/organizations\/users\/workspaces\/[^/]+$/u;

// GET .../api-keys/workspaces/{workspaceId} returns every key of a workspace,
// and GET /li_account/GetAccountProxy/{accountId} returns a custom proxy's
// password. A raw response is handed back as it is, so both reads are refused.
const SECRET_GET_PATTERN =
  /^\/(?:management\/organizations\/api-keys|li_account\/GetAccountProxy)(?:\/|$)/iu;

// A webhook's custom headers can hold a shared secret. Both webhook reads
// return them only when asked, so every request to either, normalized, native
// or raw, asks for them to be left out. GET GetWebhookById asks in the query,
// POST GetAllWebhooks in the body.
const WEBHOOK_BY_ID = /\/webhooks\/GetWebhookById\/?$/iu;
const WEBHOOK_LIST = /\/webhooks\/GetAllWebhooks\/?$/iu;
const HEADERS_FLAG = "includecustomheaders";

const withoutWebhookHeaders = (spec: RequestSpec): RequestSpec => {
  const url = new URL(spec.url);

  if (WEBHOOK_BY_ID.test(url.pathname)) {
    url.searchParams.set("includeCustomHeaders", "false");

    return { ...spec, url: url.toString() };
  }

  if (WEBHOOK_LIST.test(url.pathname)) {
    // The vendor binds the field whatever its case, so drop every spelling
    // the caller sent and put one false in its place.
    const kept = isJsonObject(spec.body)
      ? Object.fromEntries(
          Object.entries(spec.body).filter(
            ([key]) => key.toLowerCase() !== HEADERS_FLAG
          )
        )
      : {};

    return { ...spec, body: { ...kept, includeCustomHeaders: false } };
  }

  return spec;
};

/** `true` when a POST body asks for the custom headers, in any spelling of the field. */
const asksForHeaders = (body: Json | undefined): boolean =>
  isJsonObject(body) &&
  Object.entries(body).some(
    ([key, value]) =>
      key.toLowerCase() === HEADERS_FLAG &&
      value !== false &&
      value !== null &&
      value !== undefined
  );

const normalizePath = (path: string): string =>
  `/${path
    .replace(/\?.*$/u, "")
    .replace(/^\/+/u, "")
    .replace(/\/+$/u, "")}`.replace(/^\/api\/public/u, "");

export const isSecret = (
  path: string,
  _query?: URLSearchParams,
  body?: Json
): boolean => {
  const normalized = normalizePath(path);

  return (
    SECRET_GET_PATTERN.test(normalized) ||
    (WEBHOOK_LIST.test(normalized) && asksForHeaders(body))
  );
};

export const isRead = (method: HttpMethod, path: string): boolean => {
  const normalized = normalizePath(path);

  if (method === "GET") {
    return !isSecret(normalized);
  }

  return (
    method === "POST" &&
    (READ_POSTS.has(normalized) || READ_POST_PATTERN.test(normalized))
  );
};

export const createClient = (options: ClientOptions): HeyReachClient => {
  const baseUrl = options.baseUrl ?? BASE_URL;

  const authorize = (spec: RequestSpec): RequestSpec => ({
    ...withoutWebhookHeaders(spec),
    headers: { ...spec.headers, "X-API-KEY": options.apiKey },
  });

  return {
    ...createVendorClient(baseUrl, authorize),
    identity: options.identity,
    items: (body, path) =>
      objects(
        listIn(body, {
          key: "items",
          path,
          provider: options.identity.provider,
          vendor: "HeyReach",
        })
      ),
    object: (body, path) =>
      requireObject(
        body,
        options.identity.provider,
        `HeyReach returned no object for ${path}`
      ),
    raw: { authorize, baseUrl, isRead, isSecret },
  };
};
