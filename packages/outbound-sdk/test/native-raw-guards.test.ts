// OUT-235. A native read's path parameter, a repeated query key and a HeyReach
// webhook listing each tried to get around the guards raw has: never read a
// secret, never read a non-read, never hand back a webhook's custom headers.
// Each test here names a bypass and proves it is refused before any request.

import assert from "node:assert/strict";
import { test } from "node:test";

import { emailbison } from "../src/emailbison/index.ts";
import { heyreach } from "../src/heyreach/index.ts";
import {
  createOutbound,
  MemoryRateLimitStore,
  OutboundError,
} from "../src/index.ts";
import type { Adapter, Json, NativeCatalog } from "../src/index.ts";
import { instantly } from "../src/instantly/index.ts";
import { memory } from "../src/memory/index.ts";
import { redact } from "../src/redact/index.ts";
import { smartlead } from "../src/smartlead/index.ts";
import { createFetch, json } from "./helpers/http.ts";

const KEY = "test_key_0123456789abcdef";

const client = (adapter: Adapter<NativeCatalog>, allowWrites = false) => {
  const http = createFetch(() => json({ items: [], ok: true }));

  return {
    outbound: createOutbound({
      adapter,
      allowWrites,
      fetch: http.fetch,
      rateLimitStore: new MemoryRateLimitStore(),
      retries: 0,
    }),
    requests: http.requests,
  };
};

const code = async (action: () => unknown): Promise<string> => {
  try {
    await action();

    return "sent";
  } catch (error) {
    return OutboundError.is(error) ? error.code : String(error);
  }
};

const ADAPTERS: [string, () => Adapter<NativeCatalog>][] = [
  ["instantly", () => instantly({ apiKey: KEY })],
  ["smartlead", () => smartlead({ apiKey: KEY })],
  ["heyreach", () => heyreach({ apiKey: KEY })],
  ["emailbison", () => emailbison({ apiKey: KEY, workspaceId: "client-a" })],
];

// 1. Native path parameters.

test("native: Smartlead client {id: 'api-key'} is refused before any request, as raw refuses the same path", async () => {
  const { outbound, requests } = client(smartlead({ apiKey: KEY }));

  assert.equal(
    await code(() => outbound.raw.get("/client/api-key")),
    "Unsupported"
  );
  assert.equal(
    await code(() => outbound.native.read("client", { id: "api-key" })),
    "Unsupported"
  );
  assert.equal(requests.length, 0);

  // The same read with a real id is still sent.
  assert.equal(
    await code(() => outbound.native.read("client", { id: "7" })),
    "sent"
  );
  assert.equal(requests.length, 1);
});

test("native: a path parameter that is empty, '.' or '..' is refused as Invalid, whatever the read", async () => {
  const cases: [string, string, string, Record<string, string>][] = [
    ["instantly", "campaignExport", "id", {}],
    ["smartlead", "campaignLeadSearch", "campaignId", {}],
    ["heyreach", "workspaceUsers", "workspaceId", {}],
  ];

  for (const [provider, read, param] of cases) {
    const make = ADAPTERS.find(([name]) => name === provider)?.[1];
    assert.ok(make);

    for (const value of ["", ".", ".."]) {
      const { outbound, requests } = client(make());

      // oxlint-disable-next-line no-await-in-loop -- one call at a time keeps the failure readable.
      const result = await code(() =>
        outbound.native.read(read, { [param]: value })
      );

      assert.equal(result, "Invalid", `${provider} ${read} ${param}=${value}`);
      assert.equal(requests.length, 0, `${provider} ${read} ${param}=${value}`);
    }
  }
});

test("native: a sister service's path parameter cannot be '.' or '..' either", async () => {
  const { outbound, requests } = client(smartlead({ apiKey: KEY }));

  const sister = Object.entries(outbound.native.catalog).find(
    ([, read]) =>
      read.baseUrl !== undefined &&
      Object.values(read.params ?? {}).some((param) => param.in === "path")
  );

  assert.ok(
    sister,
    "the catalog has a sister-service read with a path parameter"
  );

  const [name, read] = sister;

  const [param = ""] = Object.entries(read.params ?? {}).find(
    ([, spec]) => spec.in === "path"
  ) ?? [""];

  assert.equal(
    await code(() => outbound.native.read(name, { [param]: ".." })),
    "Invalid"
  );
  assert.equal(requests.length, 0);
});

test("native: a non-numeric Smartlead id cannot turn a catalogued POST read into a path raw would not read", async () => {
  const { outbound, requests } = client(smartlead({ apiKey: KEY }));

  for (const id of ["api-key", "api-keys", "auth-secret", "x y"]) {
    // oxlint-disable-next-line no-await-in-loop -- one call at a time keeps the failure readable.
    const result = await code(() =>
      outbound.native.read("campaignLeadSearch", { campaignId: id })
    );

    assert.equal(result, "Unsupported", id);
  }

  assert.equal(requests.length, 0);

  assert.equal(
    await code(() =>
      outbound.native.read("campaignLeadSearch", { campaignId: "42" })
    ),
    "sent"
  );
});

const filler = (type: string): Json => (type === "number" ? 1 : "x");

test("native: no value of any catalogued path parameter sends a request raw would refuse", async () => {
  const values = [
    "",
    ".",
    "..",
    "api-key",
    "api-keys",
    "GetAccountProxy",
    "auth-secret",
    "order-details",
    "fetch-email-account-details",
    "7",
  ];

  for (const [provider, make] of ADAPTERS) {
    const adapter = make();
    const root = new URL(adapter.raw.baseUrl).pathname.replace(/\/+$/u, "");

    for (const [name, read] of Object.entries(adapter.native ?? {})) {
      const pathParams = Object.entries(read.params ?? {}).filter(
        ([, spec]) => spec.in === "path"
      );

      if (pathParams.length === 0 || read.baseUrl !== undefined) {
        continue;
      }

      for (const value of values) {
        const { outbound, requests } = client(make());

        const params = Object.fromEntries(
          Object.entries(read.params ?? {})
            .filter(([, spec]) => spec.in === "path" || spec.required === true)
            .map(([param, spec]) => [
              param,
              spec.in === "path" ? value : filler(spec.type),
            ])
        );

        // oxlint-disable-next-line no-await-in-loop -- one call at a time keeps the failure readable.
        await code(() => outbound.native.read(name, params));

        for (const request of requests) {
          const url = new URL(request.url);

          const path = `/${url.pathname
            .slice(root.length)
            .split("/")
            .filter(Boolean)
            .join("/")}`;

          const label = `${provider} ${name} ${JSON.stringify(value)} -> ${request.method} ${path}`;

          assert.equal(
            adapter.raw.isSecret?.(path, url.searchParams) ?? false,
            false,
            label
          );
          assert.equal(
            adapter.raw.isRead(
              request.method === "POST" ? "POST" : "GET",
              path
            ),
            true,
            label
          );
        }
      }
    }
  }
});

// 2. Repeated query keys in the raw secret guard.

const REPEATED: [string, () => Adapter<NativeCatalog>, string, string[]][] = [
  [
    "instantly",
    () => instantly({ apiKey: KEY }),
    "/dfy-email-account-orders/accounts",
    [
      "with_passwords=true",
      "with_passwords=false&with_passwords=true",
      "with_passwords=true&with_passwords=false",
      "with_passwords[]=true",
      "with_passwords[0]=true",
      "with_passwords%5B%5D=true",
      "with_passwords=false&with_passwords[]=true",
      "With_Passwords=true",
      "with_passwords=0&with_passwords=false",
      "with_passwords=%20false",
      "with_passwords=false%20",
      "with_passwords=+false",
      "with_passwords=false&with_passwords=%20false",
    ],
  ],
  [
    "smartlead",
    () => smartlead({ apiKey: KEY }),
    "/client/1",
    [
      "includeWhitelabel=true",
      "includeWhitelabel=false&includeWhitelabel=true",
      "includeWhitelabel=true&includeWhitelabel=false",
      "includeWhitelabel[]=true",
      "includeWhitelabel[1]=true",
      "includeWhitelabel%5B%5D=true",
      "includeWhitelabel=false&includeWhitelabel[]=1",
      "includewhitelabel=true",
      "includeWhitelabel=%20false",
      "includeWhitelabel=false%20",
      "includeWhitelabel=+false",
      "includeWhitelabel=false&includeWhitelabel=%20false",
    ],
  ],
];

for (const [name, make, path, queries] of REPEATED) {
  test(`${name}: raw refuses a secret flag in any value of a repeated or bracketed key`, async () => {
    for (const allowWrites of [false, true]) {
      const { outbound, requests } = client(make(), allowWrites);

      for (const query of queries) {
        // oxlint-disable-next-line no-await-in-loop -- one path at a time keeps the failure readable.
        const result = await code(() => outbound.raw.get(`${path}?${query}`));

        assert.equal(
          result,
          "Unsupported",
          `${query} allowWrites ${allowWrites}`
        );
      }

      assert.equal(requests.length, 0, "nothing was sent");
    }
  });

  test(`${name}: raw still sends the read when every value of the flag is false`, async () => {
    const flag = queries[0]?.split("=")[0] ?? "";
    const { outbound, requests } = client(make());

    for (const query of [
      "",
      `${flag}=false`,
      `${flag}=false&${flag}=false`,
      `${flag}[]=false`,
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- one path at a time keeps the failure readable.
      const result = await code(() =>
        outbound.raw.get(query === "" ? path : `${path}?${query}`)
      );

      assert.equal(result, "sent", query);
    }

    assert.equal(requests.length, 4);
  });
}

// 3 and 4. HeyReach GetAllWebhooks and its custom headers.

const LIST = "/webhooks/GetAllWebhooks";

test("heyreach: raw refuses GetAllWebhooks when its body asks for custom headers, in any spelling", async () => {
  const bodies: Json[] = [
    { includeCustomHeaders: true, limit: 100, offset: 0 },
    { includeCustomHeaders: "true" },
    { includeCustomHeaders: 1 },
    { IncludeCustomHeaders: true },
    { includecustomheaders: true },
  ];

  const paths = [
    LIST,
    `${LIST}/`,
    "/webhooks/getallwebhooks",
    "/api/public/webhooks/GetAllWebhooks",
  ];

  for (const allowWrites of [false, true]) {
    const { outbound, requests } = client(
      heyreach({ apiKey: KEY }),
      allowWrites
    );

    for (const path of paths) {
      for (const body of bodies) {
        // oxlint-disable-next-line no-await-in-loop -- one request at a time keeps the failure readable.
        const result = await code(() =>
          outbound.raw.request("POST", path, { body })
        );

        assert.equal(
          result,
          "Unsupported",
          `${path} ${JSON.stringify(body)} allowWrites ${allowWrites}`
        );
      }
    }

    assert.equal(requests.length, 0, "nothing was sent");
  }
});

test("heyreach: a GetAllWebhooks request is always sent with includeCustomHeaders false", async () => {
  const { outbound, requests } = client(heyreach({ apiKey: KEY }));

  await outbound.raw.request("POST", LIST, { body: { limit: 5, offset: 0 } });
  await outbound.raw.request("POST", LIST, {
    body: { includeCustomHeaders: false, limit: 5, offset: 0 },
  });
  await outbound.raw.request("POST", LIST);

  assert.equal(requests.length, 3);

  for (const request of requests) {
    const body: unknown = JSON.parse(request.body ?? "null");

    assert.deepEqual(
      body && typeof body === "object" && !Array.isArray(body)
        ? Object.entries(body).filter(([key]) =>
            key.toLowerCase().includes("customheaders")
          )
        : body,
      [["includeCustomHeaders", false]],
      request.body ?? "no body"
    );
  }

  // A case variant of the path, sent with writes allowed, is forced too.
  const writable = client(heyreach({ apiKey: KEY }), true);

  await writable.outbound.raw.request("POST", "/webhooks/getallwebhooks", {
    body: { limit: 5 },
  });

  assert.deepEqual(JSON.parse(writable.requests[0]?.body ?? "null"), {
    includeCustomHeaders: false,
    limit: 5,
  });
});

test("heyreach: the normalized webhook list never asks for custom headers", async () => {
  const { outbound, requests } = client(heyreach({ apiKey: KEY }));

  await outbound.webhooks.list();

  assert.ok(requests.length > 0);

  for (const request of requests) {
    assert.equal(JSON.parse(request.body ?? "{}").includeCustomHeaders, false);
  }
});

test("heyreach: GetWebhookById still has the flag forced in the query", async () => {
  const { outbound, requests } = client(heyreach({ apiKey: KEY }));

  await outbound.raw.get("/webhooks/GetWebhookById", {
    query: { includeCustomHeaders: true, webhookId: 1 },
  });

  assert.equal(
    new URL(requests[0]?.url ?? "").searchParams.get("includeCustomHeaders"),
    "false"
  );
});

// 5. A webhook's URL can hold the shared secret.

test("redact: a webhook's URL keeps its origin and loses the path and query that hold the secret", async () => {
  const urls = [
    "https://my.app/hooks/s3cr3t-shared-value?secret=s3cr3t-shared-value",
    "https://my.app/hooks/s3cr3t-shared-value",
    "https://my.app/?token=s3cr3t-shared-value",
    "not a url but s3cr3t-shared-value",
  ];

  const outbound = createOutbound({
    adapter: memory({
      data: {
        webhooks: urls.map((url, index) => ({
          id: `wh_${index}`,
          name: "hook",
          url,
        })),
      },
    }),
    plugins: [redact({ key: "k".repeat(40) })],
  });

  const page = await outbound.webhooks.list();
  const out = page.items.map((webhook) => webhook.url);

  assert.equal(out.length, urls.length);

  for (const url of out) {
    assert.doesNotMatch(url, /s3cr3t/u);
  }

  assert.equal(out[0], "https://my.app/[redacted]");
  assert.equal(out[3], "[redacted]");
});
