import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import process from "node:process";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

import { defineConfig, run } from "../src/cli/index.ts";
import type { CliConfig, CliIo } from "../src/cli/index.ts";
import { memory } from "../src/memory/index.ts";

const CLI_SOURCE = pathToFileURL(
  path.resolve(import.meta.dirname, "../src/cli/index.ts")
).href;

const MEMORY_SOURCE = pathToFileURL(
  path.resolve(import.meta.dirname, "../src/memory/index.ts")
).href;

const INSTANTLY_SOURCE = pathToFileURL(
  path.resolve(import.meta.dirname, "../src/instantly/index.ts")
).href;

const configFile = async (selection: string): Promise<string> => {
  const directory = await mkdtemp(path.join(tmpdir(), "outbound-adapters-"));
  const file = path.join(directory, "outbound.config.mjs");
  await writeFile(
    file,
    `import { defineConfig } from ${JSON.stringify(CLI_SOURCE)};\n` +
      `import { memory } from ${JSON.stringify(MEMORY_SOURCE)};\n` +
      `import { instantly } from ${JSON.stringify(INSTANTLY_SOURCE)};\n` +
      `export default defineConfig({ ${selection} });\n`
  );

  return file;
};

const CAMPAIGNS = `[
  { id: "c1", name: "Acme campaign" }
]`;

const SINGLE = `adapter: memory({
  data: { campaigns: ${CAMPAIGNS} },
  name: "instantly",
  workspaceId: "acme"
})`;

const MULTIPLE = `adapters: [
  memory({
    data: { campaigns: ${CAMPAIGNS} },
    name: "instantly",
    workspaceId: "acme"
  }),
  memory({
    data: { campaigns: [{ id: "c2", name: "Globex campaign" }] },
    name: "heyreach",
    workspaceId: "globex"
  })
]`;

const refsFrom = (value: string): string[] => {
  const parsed = JSON.parse(value) as {
    data: { items: { ref: string }[] };
  };

  return parsed.data.items.map((item) => item.ref);
};

const campaignsCommand = async (
  file: string,
  args: readonly string[] = [],
  io: Partial<CliIo> = {}
) => {
  const out: string[] = [];
  const err: string[] = [];

  const code = await run(
    ["campaigns", "--config", file, ...args, "--compact"],
    {
      stderr: (text) => err.push(text),
      stdout: (text) => out.push(text),
      ...io,
    }
  );

  return { code, err: err.join(""), out: out.join("\n") };
};

test("defineConfig accepts a single adapter or an adapter list", () => {
  const single: CliConfig = defineConfig({
    adapter: memory({
      data: { campaigns: [{ id: "c1" }] },
      name: "instantly",
      workspaceId: "acme",
    }),
  });

  const multiple: CliConfig = defineConfig({
    adapters: [
      memory({ name: "instantly", workspaceId: "acme" }),
      memory({ name: "heyreach", workspaceId: "globex" }),
    ],
  });

  assert.equal(single.adapter?.name, "instantly");
  assert.deepEqual(
    multiple.adapters?.map((adapter) => adapter.name),
    ["instantly", "heyreach"]
  );
});

test("a configured single adapter returns the same workspace records", async () => {
  const file = await configFile(SINGLE);
  const result = await campaignsCommand(file);

  assert.equal(result.code, 0);
  assert.deepEqual(refsFrom(result.out), ["instantly:acme:c1"]);
});

test("a configured vendor adapter is validated without making a vendor request", async () => {
  const file = await configFile(
    'adapter: instantly({ apiKey: "inst_key_for_config_test_0001", workspaceId: "acme" })'
  );

  const out: string[] = [];

  const code = await run(["mcp", "--config", file], {
    stderr: () => {},
    stdin: () => [
      JSON.stringify({ id: 1, jsonrpc: "2.0", method: "initialize" }),
    ],
    stdout: (text) => out.push(text),
  });

  const answer = JSON.parse(out[0] ?? "") as {
    result: { instructions: string };
  };

  assert.equal(code, 0);
  assert.match(answer.result.instructions, /instantly:acme/u);
  assert.doesNotMatch(JSON.stringify(out), /inst_key_for_config_test_0001/u);
});

test("the CLI and MCP runner read every configured adapter", async () => {
  const file = await configFile(MULTIPLE);
  const expected = ["instantly:acme:c1", "heyreach:globex:c2"];

  const cli = await campaignsCommand(file);
  assert.equal(cli.code, 0);
  assert.deepEqual(refsFrom(cli.out), expected);

  const injected = await campaignsCommand(file, [], {
    adapter: memory({
      data: { campaigns: [{ id: "c3" }] },
      name: "memory",
      workspaceId: "injected",
    }),
  });

  assert.equal(injected.code, 0);
  assert.deepEqual(refsFrom(injected.out), ["memory:injected:c3"]);

  const out: string[] = [];
  const err: string[] = [];

  const messages = [
    { id: 1, jsonrpc: "2.0", method: "initialize", params: {} },
    {
      id: 2,
      jsonrpc: "2.0",
      method: "tools/call",
      params: { arguments: {}, name: "campaigns" },
    },
  ];

  const code = await run(["mcp", "--config", file], {
    stderr: (text) => err.push(text),
    stdin: () => messages.map((message) => JSON.stringify(message)),
    stdout: (text) => out.push(text),
  });

  const answer = out
    .map(
      (line) =>
        JSON.parse(line) as {
          id?: number;
          result?: {
            structuredContent?: {
              data?: { campaigns?: { campaign: string }[] };
            };
          };
        }
    )
    .find((message) => message.id === 2);

  assert.equal(code, 0, err.join(""));
  assert.deepEqual(
    answer?.result?.structuredContent?.data?.campaigns?.map(
      (campaign) => campaign.campaign
    ),
    expected,
    JSON.stringify(out)
  );
});

test("--provider is refused with configured adapters for CLI and MCP", async () => {
  for (const selection of [SINGLE, MULTIPLE]) {
    const file = await configFile(selection);
    const cli = await campaignsCommand(file, ["--provider", "emailbison"]);

    const cliFailure = JSON.parse(cli.out) as {
      error: { code: string; message: string };
    };

    assert.equal(cli.code, 1);
    assert.equal(cliFailure.error.code, "Invalid");
    assert.match(
      cliFailure.error.message,
      /--provider cannot be combined with a config that sets adapter or adapters \(outbound\.config\.mjs\); remove one of them/u
    );

    const out: string[] = [];
    const err: string[] = [];
    let stdinOpened = false;

    const code = await run(
      ["mcp", "--config", file, "--provider", "emailbison", "--compact"],
      {
        stderr: (text) => err.push(text),
        stdin: () => {
          stdinOpened = true;

          return [];
        },
        stdout: (text) => out.push(text),
      }
    );

    assert.equal(code, 1);
    assert.equal(stdinOpened, false);
    assert.deepEqual(out, []);
    assert.match(err.join(""), /Invalid: --provider cannot be combined/u);
    assert.match(
      err.join(""),
      /\(outbound\.config\.mjs\); remove one of them/u
    );
  }
});

test("configured adapters ignore OUTBOUND_SDK_PROVIDER with one stderr note", async () => {
  const file = await configFile(MULTIPLE);

  const source = `
    import { run } from ${JSON.stringify(CLI_SOURCE)};

    const answers = [];
    const commands = JSON.parse(process.env.OUTBOUND_TEST_COMMANDS ?? "[]");
    for (const argv of commands) {
      const out = [];
      const err = [];
      const code = await run(argv, {
        stderr: (text) => err.push(text),
        stdin: () => [JSON.stringify({ id: 1, jsonrpc: "2.0", method: "initialize" })],
        stdout: (text) => out.push(text),
      });
      answers.push({ code, err: err.join(""), out });
    }

    process.stdout.write(JSON.stringify(answers));
  `;

  const child = spawnSync(
    process.execPath,
    ["--input-type=module", "-e", source],
    {
      encoding: "utf-8",
      env: {
        ...process.env,
        OUTBOUND_SDK_PROVIDER: "emailbison",
        OUTBOUND_TEST_COMMANDS: JSON.stringify([
          ["campaigns", "--config", file, "--compact"],
          ["mcp", "--config", file],
        ]),
      },
    }
  );

  const results = JSON.parse(child.stdout) as {
    code: number;
    err: string;
    out: string[];
  }[];

  assert.equal(child.status, 0, child.stderr);
  assert.equal(results.length, 2);

  for (const result of results) {
    assert.equal(result.code, 0);
    assert.equal(
      result.err.match(/OUTBOUND_SDK_PROVIDER is ignored/gu)?.length,
      1
    );
  }
});

test("a config that exports both adapter keys is refused as Invalid", async () => {
  for (const selection of [
    `${SINGLE}, ${MULTIPLE}`,
    `adapter: undefined, ${MULTIPLE}`,
  ]) {
    const file = await configFile(selection);
    const result = await campaignsCommand(file);

    const parsed = JSON.parse(result.out) as {
      error: { code: string; message: string };
    };

    assert.equal(result.code, 1);
    assert.equal(parsed.error.code, "Invalid");
    assert.match(
      parsed.error.message,
      /cannot export both adapter and adapters/u
    );
  }
});

test("invalid adapter shapes fail clearly and an empty list uses combine's refusal", async () => {
  const badAdapterFile = await configFile(
    'adapter: { name: "not-an-adapter" }'
  );

  const badAdapter = await campaignsCommand(badAdapterFile);
  assert.equal(badAdapter.code, 1);
  assert.match(badAdapter.err, /must export adapter as an adapter/u);

  const badListFile = await configFile("adapters: [{}]");
  const badList = await campaignsCommand(badListFile);
  assert.equal(badList.code, 1);
  assert.match(badList.err, /must export adapters as a list of adapters/u);

  const emptyListFile = await configFile("adapters: []");
  const emptyList = await campaignsCommand(emptyListFile);
  assert.equal(emptyList.code, 1);
  assert.match(emptyList.err, /combine\(\) needs at least one adapter/u);
});
