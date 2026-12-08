import assert from "node:assert/strict";
import { test as nodeTest } from "node:test";

import { run } from "../src/cli/index.ts";
import { providers } from "../src/providers/index.ts";
import { fixture } from "./helpers/fixtures.ts";
import { createFetch, json } from "./helpers/http.ts";
import type { FakeFetch, Handler } from "./helpers/http.ts";

const KEY = "sk-test-DOCTOR-0123456789abcdef-WXYZ";

const KEY_VARS = providers.flatMap((provider) =>
  provider.envVars
    .filter((variable) => variable.required)
    .map((variable) => variable.name)
);

const OTHER_VARS = ["OUTBOUND_SDK_PROVIDER", "EMAILBISON_BASE_URL"];

// Every test starts with no key set and gets the environment back after. The
// Workers test run has no `beforeEach`/`afterEach`, so each test wraps itself.
const test = (name: string, body: () => Promise<void>) =>
  nodeTest(name, async () => {
    const saved = new Map(
      [...KEY_VARS, ...OTHER_VARS].map(
        (variable) => [variable, process.env[variable]] as const
      )
    );

    for (const variable of saved.keys()) {
      Reflect.deleteProperty(process.env, variable);
    }

    try {
      await body();
    } finally {
      for (const [variable, value] of saved) {
        if (value === undefined) {
          Reflect.deleteProperty(process.env, variable);
        } else {
          process.env[variable] = value;
        }
      }
    }
  });

const OK: Record<string, string> = {
  emailbison: "listSenders.json",
  heyreach: "listLinkedInAccounts.json",
  instantly: "listAccounts.json",
  smartlead: "listEmailAccounts.json",
};

const KEY_VAR: Record<string, string> = {
  emailbison: "EMAILBISON_API_KEY",
  heyreach: "HEYREACH_API_KEY",
  instantly: "INSTANTLY_API_KEY",
  smartlead: "SMARTLEAD_API_KEY",
};

const okBody = (id: string) => fixture(id, OK[id] ?? "");

interface Row {
  provider: string;
  key: string;
  status: string | null;
  hint: string | null;
  message: string | null;
}

const doctor = async (handler: Handler, ...argv: string[]) => {
  const fake: FakeFetch = createFetch(handler);
  const out: string[] = [];
  const err: string[] = [];

  const code = await run(["doctor", ...argv], {
    fetch: fake.fetch,
    stderr: (text) => {
      err.push(text);
    },
    stdout: (text) => {
      out.push(text);
    },
  });

  const text = out.join("\n");

  return {
    all: `${text}\n${err.join("\n")}`,
    code,
    err: err.join("\n"),
    out: text,
    requests: fake.requests,
    rows: (): Row[] =>
      (JSON.parse(text) as { data: { items: Row[] } }).data.items,
    meta: () =>
      (
        JSON.parse(text) as {
          meta: { complete: boolean; notes: string[]; requests: number };
        }
      ).meta,
    parsed: () => JSON.parse(text) as Record<string, unknown>,
  };
};

const neverCalled: Handler = () => {
  throw new Error("doctor sent a request");
};

test("doctor with no keys lists every vendor as missing and exits 0", async () => {
  const result = await doctor(neverCalled);

  assert.equal(result.code, 0);
  assert.deepEqual(
    result.rows().map((row) => [row.provider, row.key, row.status, row.hint]),
    [
      ["instantly", "missing", null, null],
      ["smartlead", "missing", null, null],
      ["heyreach", "missing", null, null],
      ["emailbison", "missing", null, null],
    ]
  );
  assert.equal(result.meta().requests, 0);
  assert.equal(result.requests.length, 0);
});

test("a blank key variable is missing", async () => {
  process.env.INSTANTLY_API_KEY = "   ";

  const result = await doctor(neverCalled);

  assert.equal(result.code, 0);
  assert.equal(result.rows()[0]?.key, "missing");
  assert.equal(result.requests.length, 0);
});

test("a working Instantly key shows found and ok, with exactly one request", async () => {
  process.env.INSTANTLY_API_KEY = KEY;

  const result = await doctor(() => json(okBody("instantly")));
  const [instantly, ...others] = result.rows();

  assert.equal(result.code, 0);
  assert.equal(instantly?.key, "found");
  assert.equal(instantly?.status, "ok");
  assert.equal(instantly?.hint, "…WXYZ");
  assert.ok(others.every((row) => row.key === "missing"));
  assert.equal(result.requests.length, 1);
  assert.equal(result.requests[0]?.method, "GET");
  assert.match(
    result.requests[0]?.url ?? "",
    /^https:\/\/api\.instantly\.ai\/api\/v2\/accounts/u
  );
  assert.equal(result.meta().requests, 1);
});

for (const id of Object.keys(OK)) {
  test(`${id}: each vendor's check is one read`, async () => {
    process.env[KEY_VAR[id] ?? ""] = KEY;

    const result = await doctor(() => json(okBody(id)));

    assert.equal(result.code, 0);
    assert.equal(result.requests.length, 1);
    assert.equal(
      result.rows().find((row) => row.provider === id)?.status,
      "ok"
    );
  });
}

test("a rejected key shows Unauthorized and exits 1", async () => {
  process.env.INSTANTLY_API_KEY = KEY;

  const result = await doctor(() => json({ message: "bad key" }, 401));

  const parsed = result.parsed() as {
    ok: boolean;
    error: { code: string };
  };

  assert.equal(result.code, 1);
  assert.equal(parsed.ok, false);
  assert.equal(parsed.error.code, "Unauthorized");
  assert.equal(result.rows().length, 4);
  assert.equal(result.rows()[0]?.status, "Unauthorized");
  assert.match(result.err, /^Unauthorized:/mu);
  assert.equal(result.requests.length, 1);
});

test("one bad key fails the run but the good one still says ok", async () => {
  process.env.INSTANTLY_API_KEY = KEY;
  process.env.HEYREACH_API_KEY = `${KEY}-2`;

  const result = await doctor((request) =>
    request.url.includes("heyreach") ? json({}, 401) : json(okBody("instantly"))
  );

  const byId = new Map(result.rows().map((row) => [row.provider, row]));
  const parsed = result.parsed() as { error: { message: string } };

  assert.equal(result.code, 1);
  assert.equal(byId.get("instantly")?.status, "ok");
  assert.equal(byId.get("heyreach")?.status, "Unauthorized");
  assert.equal(
    parsed.error.message,
    "1 of 2 keys failed: heyreach Unauthorized"
  );
});

test("a rejected key still keeps the notes of a key that could not be checked", async () => {
  process.env.HEYREACH_API_KEY = KEY;
  process.env.EMAILBISON_API_KEY = `${KEY}-2`;

  const result = await doctor((request) =>
    request.url.includes("heyreach")
      ? json({}, 401)
      : json({}, 429, { "retry-after": "5" })
  );

  const byId = new Map(result.rows().map((row) => [row.provider, row]));

  assert.equal(result.code, 1);
  assert.equal(byId.get("heyreach")?.status, "Unauthorized");
  assert.equal(byId.get("emailbison")?.status, "RateLimited");
  assert.equal(result.meta().complete, false);
  assert.ok(result.meta().notes.some((note) => note.includes("emailbison")));
});

test("a 429 or 5xx is not checked: exit 3, one request, no retry", async () => {
  process.env.INSTANTLY_API_KEY = KEY;

  const limited = await doctor(() => json({}, 429, { "retry-after": "5" }));

  assert.equal(limited.code, 3);
  assert.equal(limited.rows()[0]?.status, "RateLimited");
  assert.equal(limited.requests.length, 1);
  assert.equal(limited.meta().complete, false);
  assert.ok(limited.meta().notes.some((note) => note.includes("instantly")));

  // Another vendor: the 429's retry-after pauses Instantly's lane for this process.
  delete process.env.INSTANTLY_API_KEY;
  process.env.SMARTLEAD_API_KEY = KEY;

  const broken = await doctor(() => json({}, 500));

  assert.equal(broken.code, 3);
  assert.equal(broken.rows()[1]?.status, "Provider");
  assert.equal(broken.requests.length, 1);
});

test("a network failure is not checked: exit 3", async () => {
  process.env.SMARTLEAD_API_KEY = KEY;

  const result = await doctor(() => new TypeError("socket hang up"));

  assert.equal(result.code, 3);
  assert.equal(result.requests.length, 1);
});

test("EmailBison 404 is NotFound and exits 1", async () => {
  process.env.EMAILBISON_API_KEY = KEY;

  const result = await doctor(() => json({}, 404));

  assert.equal(result.code, 1);
  assert.equal(
    result.rows().find((row) => row.provider === "emailbison")?.status,
    "NotFound"
  );
});

test("doctor never prints a key, in JSON, compact or text", async () => {
  for (const id of Object.keys(OK)) {
    for (const mode of [[], ["--compact"], ["--card"]]) {
      process.env[KEY_VAR[id] ?? ""] = KEY;

      const result = await doctor(
        (request) => json({ echoed: KEY, url: request.url, key: KEY }, 401),
        ...mode
      );

      assert.equal(result.code, 1);
      assert.ok(!result.all.includes(KEY), `${id} ${mode.join(" ")}`);
      assert.ok(!result.all.includes(encodeURIComponent(KEY)));

      for (let start = 0; start + 8 <= KEY.length; start += 1) {
        assert.ok(
          !result.all.includes(KEY.slice(start, start + 8)),
          `${id}: a window of the key printed`
        );
      }

      assert.ok(result.all.includes("…WXYZ"));
      Reflect.deleteProperty(process.env, KEY_VAR[id] ?? "");
    }
  }
});

test("a short key shows no hint", async () => {
  process.env.INSTANTLY_API_KEY = "short-key-10";

  const result = await doctor(() => json(okBody("instantly")));

  assert.equal(result.rows()[0]?.hint, null);
  assert.ok(!result.all.includes("short-key-10"));
});

test("--card prints one line per vendor", async () => {
  process.env.INSTANTLY_API_KEY = KEY;

  const result = await doctor(() => json(okBody("instantly")), "--card");

  assert.equal(result.code, 0);
  assert.match(
    result.out,
    /^Instantly\s+INSTANTLY_API_KEY\s+found …WXYZ\s+ok$/mu
  );
  assert.match(result.out, /^Smartlead\s+SMARTLEAD_API_KEY\s+missing$/mu);
  assert.match(result.out, /memory needs no key\./u);
});

test("--provider narrows the check; memory and unknown ids are refused", async () => {
  process.env.INSTANTLY_API_KEY = KEY;
  process.env.HEYREACH_API_KEY = KEY;

  const one = await doctor(
    () => json(okBody("heyreach")),
    "--provider",
    "heyreach"
  );

  assert.equal(one.code, 0);
  assert.equal(one.rows().length, 1);
  assert.equal(one.requests.length, 1);

  for (const id of ["memory", "nope"]) {
    const refused = await doctor(neverCalled, "--provider", id);

    assert.equal(refused.code, 1);
    assert.match(refused.err, /^Invalid:/u);
    assert.equal(refused.requests.length, 0);
  }
});

test("doctor refuses an option it does not take", async () => {
  const result = await doctor(neverCalled, "--limit", "1");

  assert.equal(result.code, 1);
  assert.match(result.err, /Invalid: --limit is not an option of doctor/u);
});

test("OUTBOUND_SDK_PROVIDER adds a note and does not narrow the check", async () => {
  process.env.INSTANTLY_API_KEY = KEY;
  process.env.OUTBOUND_SDK_PROVIDER = "heyreach";

  const result = await doctor(() => json(okBody("instantly")));

  assert.equal(result.code, 0);
  assert.equal(result.rows()[0]?.status, "ok");
  assert.ok(result.meta().notes.some((note) => note.includes("heyreach")));
  assert.equal(result.meta().complete, true);
});
