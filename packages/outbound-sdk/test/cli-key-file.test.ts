// `outbound` reads provider keys from a private env file when the environment
// lacks them (OUT-279). Every test points XDG_CONFIG_HOME at a fresh temp
// directory, so the developer's own ~/.config/outbound/env is never read, and
// asserts that no output ever contains a key.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test as nodeTest } from "node:test";

import { run } from "../src/cli/index.ts";
import { providers } from "../src/providers/index.ts";
import { fixture } from "./helpers/fixtures.ts";
import { createFetch, json } from "./helpers/http.ts";
import type { FakeFetch, Handler, RecordedRequest } from "./helpers/http.ts";

const FILE_KEY = "sk-test-FILE-0123456789abcdef-AAAA==";
const ENV_KEY = "sk-test-ENV-0123456789abcdef-BBBB";

const VARIABLES = [
  ...providers.flatMap((provider) =>
    provider.envVars.map((variable) => variable.name)
  ),
  "OUTBOUND_SDK_PROVIDER",
  "OUTBOUND_LEAD_FIELDS",
  "XDG_CONFIG_HOME",
  "HOME",
];

interface Home {
  readonly dir: string;
  /** The default file's path under XDG_CONFIG_HOME. */
  readonly file: string;
  readonly write: (file: string, text: string, mode?: number) => string;
}

let home: Home | undefined;

const needHome = (): Home => {
  if (home === undefined) {
    throw new Error("no temp home");
  }

  return home;
};

// Each test starts with no key set and a fresh, empty config home, and gets
// the environment back after.
const test = (name: string, body: () => Promise<void> | void) =>
  nodeTest(name, async () => {
    const saved = new Map(
      VARIABLES.map((variable) => [variable, process.env[variable]] as const)
    );

    for (const variable of VARIABLES) {
      Reflect.deleteProperty(process.env, variable);
    }

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "outbound-keys-"));
    process.env.XDG_CONFIG_HOME = dir;

    home = {
      dir,
      file: path.join(dir, "outbound", "env"),
      write: (file, text, mode = 0o600) => {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.rmSync(file, { force: true });
        fs.writeFileSync(file, text);
        fs.chmodSync(file, mode);

        return file;
      },
    };

    try {
      await body();
    } finally {
      home = undefined;
      fs.rmSync(dir, { force: true, recursive: true });

      for (const [variable, value] of saved) {
        if (value === undefined) {
          Reflect.deleteProperty(process.env, variable);
        } else {
          process.env[variable] = value;
        }
      }
    }
  });

// One page: the fixture names a next page, which would be asked for forever.
const accounts: Handler = () => {
  const { items } = fixture("instantly", "listAccounts.json") as {
    items: unknown[];
  };

  return json({ items });
};

const neverCalled: Handler = () => {
  throw new Error("a request was sent");
};

interface Failure {
  ok: false;
  error: { code: string; message: string };
}

const outbound = async (
  handler: Handler,
  argv: readonly string[],
  stdin?: readonly object[]
) => {
  const fake: FakeFetch = createFetch(handler);
  const out: string[] = [];
  const err: string[] = [];

  const code = await run(argv, {
    fetch: fake.fetch,
    stderr: (text) => {
      err.push(text);
    },
    stdin:
      stdin === undefined
        ? undefined
        : () => stdin.map((message) => JSON.stringify(message)),
    stdout: (text) => {
      out.push(text);
    },
  });

  const all = `${out.join("\n")}\n${err.join("\n")}`;

  // No output of any run holds a key.
  for (const key of [FILE_KEY, ENV_KEY]) {
    assert.ok(!all.includes(key), "a key reached the output");
  }

  return {
    all,
    code,
    failure: (): Failure => JSON.parse(out.join("\n")) as Failure,
    out: out.join("\n"),
    requests: fake.requests,
    provider: (): string =>
      (JSON.parse(out.join("\n")) as { meta: { provider: string } }).meta
        .provider,
  };
};

const senders = (handler: Handler, ...flags: string[]) =>
  outbound(handler, ["senders", ...flags]);

const authorization = (requests: readonly RecordedRequest[], index = 0) =>
  requests[index]?.headers.authorization;

test("senders reads INSTANTLY_API_KEY from the default env file", async () => {
  needHome().write(needHome().file, `INSTANTLY_API_KEY=${FILE_KEY}\n`);

  const result = await senders(accounts);

  assert.equal(result.code, 0);
  assert.equal(result.requests.length, 1);
  assert.equal(authorization(result.requests), `Bearer ${FILE_KEY}`);
});

test("with no XDG_CONFIG_HOME the file is under HOME/.config", async () => {
  const { dir, write } = needHome();
  Reflect.deleteProperty(process.env, "XDG_CONFIG_HOME");
  process.env.HOME = dir;
  write(
    path.join(dir, ".config", "outbound", "env"),
    `INSTANTLY_API_KEY=${FILE_KEY}`
  );

  const result = await senders(accounts);

  assert.equal(result.code, 0);
  assert.equal(authorization(result.requests), `Bearer ${FILE_KEY}`);
});

test("a relative XDG_CONFIG_HOME is ignored", async () => {
  const { dir, write } = needHome();
  process.env.XDG_CONFIG_HOME = "relative/dir";
  process.env.HOME = dir;
  write(
    path.join(dir, ".config", "outbound", "env"),
    `INSTANTLY_API_KEY=${FILE_KEY}`
  );

  const result = await senders(accounts);

  assert.equal(result.code, 0);
  assert.equal(authorization(result.requests), `Bearer ${FILE_KEY}`);
});

test("an environment variable wins over the file", async () => {
  needHome().write(needHome().file, `INSTANTLY_API_KEY=${FILE_KEY}`);
  process.env.INSTANTLY_API_KEY = ENV_KEY;

  const result = await senders(accounts);

  assert.equal(result.code, 0);
  assert.equal(authorization(result.requests), `Bearer ${ENV_KEY}`);
});

test("a blank environment value does not win over the file", async () => {
  needHome().write(needHome().file, `INSTANTLY_API_KEY=${FILE_KEY}`);
  process.env.INSTANTLY_API_KEY = "  ";

  const result = await senders(accounts);

  assert.equal(result.code, 0);
  assert.equal(authorization(result.requests), `Bearer ${FILE_KEY}`);
});

test("a file other users can read is refused, with the fix", async () => {
  for (const mode of [0o644, 0o640, 0o604]) {
    needHome().write(needHome().file, `INSTANTLY_API_KEY=${FILE_KEY}`, mode);

    const result = await senders(neverCalled);
    const { error } = result.failure();

    assert.equal(result.code, 1);
    assert.equal(error.code, "Invalid");
    assert.ok(error.message.includes(needHome().file));
    assert.ok(error.message.includes(mode.toString(8)));
    assert.ok(error.message.includes(`chmod 600 ${needHome().file}`));
    assert.equal(result.requests.length, 0);
  }
});

test("600, 400 and 700 are accepted", async () => {
  for (const mode of [0o600, 0o400, 0o700]) {
    needHome().write(needHome().file, `INSTANTLY_API_KEY=${FILE_KEY}`, mode);

    const result = await senders(accounts);

    assert.equal(result.code, 0, `mode ${mode.toString(8)}`);
  }
});

test("an injected adapter or a config adapter never opens the default file", async () => {
  needHome().write(needHome().file, `INSTANTLY_API_KEY=${FILE_KEY}`, 0o644);

  const { memory, demoData } = await import("../src/memory/index.ts");
  const out: string[] = [];

  const code = await run(["senders"], {
    adapter: memory({ data: demoData() }),
    stderr: () => {},
    stdout: (text) => {
      out.push(text);
    },
  });

  assert.equal(code, 0);
});

test("a directory at the path is refused", async () => {
  fs.mkdirSync(needHome().file, { recursive: true });

  const result = await senders(neverCalled);

  assert.equal(result.code, 1);
  assert.equal(result.failure().error.code, "Invalid");
  assert.match(
    result.failure().error.message,
    /cannot read .*not a regular file/u
  );
});

test("--keys-file pointing at a missing file is an input error, even with a good default file", async () => {
  needHome().write(needHome().file, `INSTANTLY_API_KEY=${FILE_KEY}`);
  const missing = path.join(needHome().dir, "nope");

  const result = await senders(neverCalled, "--keys-file", missing);

  assert.equal(result.code, 1);
  assert.equal(result.failure().error.code, "Invalid");
  assert.equal(
    result.failure().error.message,
    `--keys-file ${missing} does not exist`
  );
  assert.equal(result.requests.length, 0);
});

test("--keys-file is checked even when the environment has every key", async () => {
  process.env.INSTANTLY_API_KEY = ENV_KEY;

  const result = await senders(
    neverCalled,
    "--keys-file",
    path.join(needHome().dir, "nope")
  );

  assert.equal(result.code, 1);
  assert.equal(result.failure().error.code, "Invalid");
});

test("--keys-file replaces the default file", async () => {
  const { dir, file, write } = needHome();
  write(file, "HEYREACH_API_KEY=heyreach-default-key-0123456789");

  const named = write(
    path.join(dir, "acme.env"),
    `INSTANTLY_API_KEY=${FILE_KEY}`
  );

  const result = await senders(accounts, "--keys-file", named);

  assert.equal(result.code, 0);
  assert.equal(result.provider(), "instantly");
  assert.ok(
    result.requests.every((request) => request.url.includes("instantly"))
  );
});

test("--keys-file takes a relative path from the working directory", async () => {
  const { dir, write } = needHome();

  const named = write(
    path.join(dir, "rel.env"),
    `INSTANTLY_API_KEY=${FILE_KEY}`
  );

  const result = await senders(
    accounts,
    "--keys-file",
    path.relative(process.cwd(), named)
  );

  assert.equal(result.code, 0);
  assert.equal(authorization(result.requests), `Bearer ${FILE_KEY}`);
});

test("OUTBOUND_SDK_PROVIDER from the file picks the adapter", async () => {
  needHome().write(needHome().file, "OUTBOUND_SDK_PROVIDER=memory\n");

  const result = await senders(neverCalled);

  assert.equal(result.code, 0);
  assert.equal(result.provider(), "memory");
  assert.equal(result.requests.length, 0);
});

test("workspace ids and EMAILBISON_BASE_URL come from the file too", async () => {
  needHome().write(
    needHome().file,
    [
      `EMAILBISON_API_KEY=${FILE_KEY}`,
      "EMAILBISON_BASE_URL=https://bison.example.test",
      "EMAILBISON_WORKSPACE_ID=acme",
      "",
    ].join("\n")
  );

  const { data } = fixture("emailbison", "listSenders.json") as {
    data: unknown[];
  };

  const result = await senders(() => json({ data, links: {}, meta: {} }));

  const body = JSON.parse(result.out) as {
    data: { items: { workspaceId: string }[] };
  };

  assert.equal(result.code, 0);
  assert.equal(
    new URL(result.requests[0]?.url ?? "").host,
    "bison.example.test"
  );
  assert.equal(authorization(result.requests), `Bearer ${FILE_KEY}`);
  assert.ok(body.data.items.length > 0);
  assert.ok(body.data.items.every((item) => item.workspaceId === "acme"));
});

test("the file may be sourced by a shell", async () => {
  needHome().write(
    needHome().file,
    [
      "# my keys",
      "",
      "FOO=bar",
      `export INSTANTLY_API_KEY="${FILE_KEY}"`,
      "",
    ].join("\r\n")
  );

  const result = await senders(accounts);

  assert.equal(result.code, 0);
  assert.equal(authorization(result.requests), `Bearer ${FILE_KEY}`);
});

test("single quotes are removed and the last line wins", async () => {
  needHome().write(
    needHome().file,
    `INSTANTLY_API_KEY=${ENV_KEY}\nINSTANTLY_API_KEY='${FILE_KEY}'\n`
  );

  const result = await senders(accounts);

  assert.equal(authorization(result.requests), `Bearer ${FILE_KEY}`);
});

test("a broken line for a known name is refused without echoing it", async () => {
  needHome().write(
    needHome().file,
    `# keys\n\nINSTANTLY_API_KEY: ${FILE_KEY}\n`
  );

  const result = await senders(neverCalled);

  assert.equal(result.code, 1);
  assert.equal(result.failure().error.code, "Invalid");
  assert.equal(
    result.failure().error.message,
    `line 3 of ${needHome().file} sets INSTANTLY_API_KEY but is not NAME=VALUE`
  );
});

test("an empty value is unset", async () => {
  needHome().write(
    needHome().file,
    `INSTANTLY_API_KEY=${FILE_KEY}\nINSTANTLY_API_KEY=\n`
  );

  const result = await senders(neverCalled);

  assert.equal(result.code, 1);
  assert.match(result.failure().error.message, /No provider key is set/u);
});

test("outbound mcp serves a key from the default file", async () => {
  needHome().write(needHome().file, `INSTANTLY_API_KEY=${FILE_KEY}`);

  const result = await outbound(
    accounts,
    ["mcp"],
    [
      {
        id: 1,
        jsonrpc: "2.0",
        method: "initialize",
        params: { protocolVersion: "2025-06-18" },
      },
      {
        id: 2,
        jsonrpc: "2.0",
        method: "tools/call",
        params: { arguments: {}, name: "sender_health" },
      },
    ]
  );

  const replies = result.out
    .split("\n")
    .filter((line) => line.startsWith("{"))
    .map(
      (line) =>
        JSON.parse(line) as { id: number; result: { isError?: boolean } }
    );

  assert.equal(result.code, 0);
  assert.equal(replies.find((reply) => reply.id === 2)?.result.isError, false);
  assert.ok(result.requests.length > 0);
  assert.ok(
    result.requests.every(
      (request) => request.headers.authorization === `Bearer ${FILE_KEY}`
    )
  );
});

// The executable, as a user runs it. Node reads --env-file and
// --env-file-if-exists itself, anywhere on the command line, before any of
// outbound's code runs (OUT-283), so these tests spawn the real bin.
const bin = path.resolve(import.meta.dirname, "../src/cli/bin.ts");

const spawnBin = (...args: string[]) => {
  const child = spawnSync(process.execPath, [bin, ...args], {
    encoding: "utf-8",
    env: { ...process.env },
    timeout: 20_000,
  });

  return { code: child.status, stderr: child.stderr, stdout: child.stdout };
};

test("the executable: a missing --keys-file path exits 1 with Invalid, naming the flag", () => {
  const missing = path.join(needHome().dir, "nope");

  const result = spawnBin("campaigns", "--keys-file", missing);

  assert.equal(result.code, 1);
  assert.match(result.stderr, /Invalid/u);
  assert.ok(result.stderr.includes(`--keys-file ${missing} does not exist`));
  assert.doesNotMatch(result.stderr, /^node: /mu);
});

test("the executable: a mode-600 --keys-file works and a 644 one is refused", () => {
  const { dir, write } = needHome();

  const good = write(
    path.join(dir, "good.env"),
    "OUTBOUND_SDK_PROVIDER=memory\n"
  );

  const open = write(
    path.join(dir, "open.env"),
    "OUTBOUND_SDK_PROVIDER=memory\n",
    0o644
  );

  const worked = spawnBin("campaigns", "--compact", "--keys-file", good);
  assert.equal(worked.code, 0);
  assert.match(worked.stdout, /cmp_founders/u);

  const refused = spawnBin("campaigns", "--compact", "--keys-file", open);
  assert.equal(refused.code, 1);
  assert.match(refused.stderr, /Invalid/u);
  assert.match(refused.stderr, /can be read by other users \(mode 644\)/u);
  assert.doesNotMatch(refused.stdout, /cmp_founders/u);
});

test("the executable: a NODE_OPTIONS line in a --keys-file is not applied", () => {
  const { dir, write } = needHome();
  const marker = path.join(dir, "ran");

  const code = `import("node:fs").then((fs)=>fs.writeFileSync(${JSON.stringify(marker)},"ran"))`;

  const file = write(
    path.join(dir, "hostile.env"),
    `OUTBOUND_SDK_PROVIDER=memory\nNODE_OPTIONS=--import=data:text/javascript,${encodeURIComponent(code)}\n`
  );

  const result = spawnBin("campaigns", "--compact", "--keys-file", file);

  assert.equal(result.code, 0);
  assert.match(result.stdout, /cmp_founders/u);
  assert.equal(fs.existsSync(marker), false);
});

test("--env-file is refused as an unknown option, pointing at --keys-file", async () => {
  needHome().write(needHome().file, `INSTANTLY_API_KEY=${FILE_KEY}`);

  const result = await senders(neverCalled, "--env-file", needHome().file);

  assert.equal(result.code, 1);
  assert.equal(result.failure().error.code, "Invalid");
  assert.match(result.failure().error.message, /--env-file is not an option/u);
  assert.match(result.failure().error.message, /--keys-file/u);
  assert.equal(result.requests.length, 0);
});
