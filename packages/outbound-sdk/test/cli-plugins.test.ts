import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import process from "node:process";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

import { budget } from "../src/budget/index.ts";
import {
  createMcpServer,
  defineConfig,
  run,
  serveStdio,
} from "../src/cli/index.ts";
import {
  createOutbound,
  MemoryRateLimitStore,
  OutboundError,
} from "../src/index.ts";
import { demoData, memory } from "../src/memory/index.ts";
import { redact } from "../src/redact/index.ts";
import type { OutboundTool } from "../src/tools/index.ts";
import { createFetch, json, testAdapter } from "./helpers/http.ts";

const source = (folder: string): string =>
  pathToFileURL(path.resolve(import.meta.dirname, `../src/${folder}/index.ts`))
    .href;

const configFile = async (body: string): Promise<string> => {
  const directory = await mkdtemp(path.join(tmpdir(), "outbound-config-"));
  const file = path.join(directory, "outbound.config.mjs");
  await writeFile(file, body);

  return file;
};

interface Session {
  readonly code: number;
  readonly err: string;
  readonly out: string[];
  readonly responses: { id: number; result?: unknown; error?: unknown }[];
}

const outbound = async (
  argv: readonly string[],
  messages: readonly object[] = []
): Promise<Session> => {
  const out: string[] = [];
  const err: string[] = [];

  const code = await run(argv, {
    adapter: memory({ data: demoData(), workspaceId: "acme" }),
    stderr: (text) => {
      err.push(text);
    },
    stdin: () => messages.map((message) => JSON.stringify(message)),
    stdout: (text) => {
      out.push(text);
    },
  });

  return {
    code,
    err: err.join("\n"),
    out,
    responses: out.map((line) => JSON.parse(line) as never),
  };
};

const initialize = {
  id: 1,
  jsonrpc: "2.0",
  method: "initialize",
  params: { protocolVersion: "2025-06-18" },
};

const list = { id: 2, jsonrpc: "2.0", method: "tools/list" };

const replyBodies = {
  id: 3,
  jsonrpc: "2.0",
  method: "tools/call",
  params: { arguments: { include_bodies: true }, name: "reply_samples" },
};

// The result of the response at `index`. Fails the test when there is none.
const resultAt = <Result>(session: Session, index: number): Result => {
  const response = session.responses[index];
  assert.ok(
    response?.result !== undefined,
    `no result at ${index}: ${session.err}`
  );

  return response.result as Result;
};

const instructionsOf = (session: Session): string =>
  resultAt<{ instructions: string }>(session, 0).instructions;

const toolNames = (session: Session): string[] =>
  resultAt<{ tools: { name: string }[] }>(session, 1).tools.map(
    (tool) => tool.name
  );

const callResult = (session: Session, index: number) =>
  resultAt<{ structuredContent: { ok: boolean; error?: { code: string } } }>(
    session,
    index
  ).structuredContent;

const nextHints = (value: unknown): string[] => {
  if (Array.isArray(value)) {
    return value.flatMap(nextHints);
  }

  if (value === null || typeof value !== "object") {
    return [];
  }

  return Object.entries(value).flatMap(([key, item]) =>
    key === "next" && typeof item === "string" ? [item] : nextHints(item)
  );
};

const sourceFiles = async (directory: string): Promise<string[]> => {
  const entries = await readdir(directory, { withFileTypes: true });

  const nested = await Promise.all(
    entries.map((entry) => {
      const fullPath = path.join(directory, entry.name);

      if (entry.isDirectory()) {
        return sourceFiles(fullPath);
      }

      return entry.isFile() && entry.name.endsWith(".ts") ? [fullPath] : [];
    })
  );

  return nested.flat();
};

test("outbound mcp masks personal fields by default and says so", async () => {
  const session = await outbound(["mcp"], [initialize, list, replyBodies]);

  assert.equal(session.code, 0);
  assert.match(instructionsOf(session), /Plugins on: redact, identity\./u);
  assert.match(instructionsOf(session), /reply text is not available/u);
  assert.ok(
    !toolNames(session).includes("cross_channel_lead"),
    "the person lookup needs identifiers redact masks"
  );
  assert.deepEqual(callResult(session, 2).error?.code, "Unsupported");
});

test("outbound mcp leaves out the insights redact keeps from matching, and no hint names them", async () => {
  const hotLeads = {
    id: 3,
    jsonrpc: "2.0",
    method: "tools/call",
    params: { arguments: {}, name: "hot_leads" },
  };

  const session = await outbound(["mcp"], [initialize, list, hotLeads]);
  const names = toolNames(session);

  const left = ["account_summary"];

  assert.ok(names.includes("hot_leads"), names.join(", "));
  // It looks a lead ref up by the tokens redact can put back.
  assert.ok(names.includes("person"), names.join(", "));
  // They match people on redact's keyed tokens.
  assert.ok(names.includes("list_hygiene"), names.join(", "));
  assert.deepEqual(
    names.filter((name) => left.includes(name)),
    []
  );

  const called = resultAt<{ structuredContent: { ok: boolean; next: string } }>(
    session,
    2
  ).structuredContent;

  assert.equal(called.ok, true);
  assert.ok(
    left.every((name) => !called.next.includes(name)),
    called.next
  );
});

test("every redact next rewrite key is still emitted by a source hint", async () => {
  const sourceRoot = path.resolve(import.meta.dirname, "../src");
  const surfacePath = path.join(sourceRoot, "cli/surface.ts");
  const surface = await readFile(surfacePath, "utf-8");

  const mapStart = surface.indexOf(
    "const REDACTED_NEXT = new Map<string, string>(["
  );

  const mapEnd = surface.indexOf("\n]);", mapStart);

  assert.notEqual(mapStart, -1, "REDACTED_NEXT map exists");
  assert.notEqual(mapEnd, -1, "REDACTED_NEXT map is closed");

  const mapBody = surface.slice(mapStart, mapEnd);

  const keys = [
    ...mapBody.matchAll(
      /\[\s*(?<key>"(?:\\.|[^"\\])*")\s*,\s*"(?:\\.|[^"\\])*"\s*,?\s*\]/gu
    ),
  ].map((match) => JSON.parse(match.groups?.key ?? "null") as string);

  const files = (await sourceFiles(sourceRoot)).filter(
    (file) => file !== surfacePath
  );

  const emittedSource = (
    await Promise.all(files.map((file) => readFile(file, "utf-8")))
  ).join("\n");

  assert.ok(keys.length > 0, "REDACTED_NEXT has source hint keys");

  for (const key of keys) {
    assert.ok(
      emittedSource.includes(key),
      `REDACTED_NEXT key is no longer emitted verbatim by a source hint: ${key}`
    );
  }
});

test("listed tool results under redact never suggest identifier lookups", async () => {
  const listed = await outbound(["mcp"], [initialize, list]);
  const names = toolNames(listed);

  const calls = names.map((name, index) => ({
    id: index + 3,
    jsonrpc: "2.0",
    method: "tools/call",
    params: { arguments: {}, name },
  }));

  const session = await outbound(["mcp"], [initialize, list, ...calls]);

  const unsafeLookup =
    /\b(?:email(?: address)?|linkedin_url|LinkedIn(?: profile| URL)?|domain|person_summary)\b|\b(?:with|by|using|as)\s+(?:the\s+)?person\b|\bperson\s+(?:lookup|identifier|input|field|value)\b|\b(?:lookup|identify|find|search|match)\s+(?:a\s+)?person\b/iu;

  assert.equal(session.code, 0, session.err);

  for (const [index, name] of names.entries()) {
    const result = resultAt<unknown>(session, index + 2);

    for (const hint of nextHints(result)) {
      assert.doesNotMatch(
        hint,
        unsafeLookup,
        `${name} suggested an identifier lookup under redact: ${hint}`
      );
    }
  }
});

test("a custom redact still restricts the listed person views to summary", async () => {
  const config = await configFile(
    `import { redact } from ${JSON.stringify(source("redact"))};\nexport default { plugins: [redact({ fields: [] })] };`
  );

  const session = await outbound(
    ["mcp", "--config", config],
    [initialize, list]
  );

  const person = resultAt<{
    tools: {
      name: string;
      inputSchema: {
        properties: Record<string, { enum?: string[] }>;
      };
    }[];
  }>(session, 1).tools.find((tool) => tool.name === "person");

  assert.deepEqual(person?.inputSchema.properties["view"]?.enum, ["summary"]);
  assert.deepEqual(
    Object.keys(person?.inputSchema.properties ?? {}).toSorted(),
    ["lead_ref", "max_campaigns", "scope", "view"]
  );
});

/** A call to the tool `name` about one person. */
const personCall = (id: number, name: string) => ({
  id,
  jsonrpc: "2.0",
  method: "tools/call",
  params: { arguments: { person: "person1@example.com" }, name },
});

/** A call to one view of `person` about one lead. */
const personView = (id: number, view: string) => ({
  id,
  jsonrpc: "2.0",
  method: "tools/call",
  params: {
    arguments: { lead_ref: "memory:acme:lead_1", view },
    name: "person",
  },
});

test("outbound mcp names person views left out under redact and requires --no-redact", async () => {
  const session = await outbound(
    ["mcp"],
    [
      personView(1, "account"),
      personView(2, "timeline"),
      personCall(3, "no_such_tool"),
    ]
  );

  const byId = (id: number) =>
    session.responses.find((response) => response.id === id) as {
      result?: {
        structuredContent: {
          ok: boolean;
          error?: { message: string };
        };
      };
      error?: { message: string };
    };

  // Redact lists only summary; callers naming an omitted view get that view back in the error.
  for (const [index, name] of ["account", "timeline"].entries()) {
    const answer = byId(index + 1).result?.structuredContent;

    assert.equal(answer?.ok, false, JSON.stringify(answer));
    assert.match(
      answer?.error?.message ?? "",
      new RegExp(`view "${name}".*--no-redact`, "u"),
      name
    );
    assert.doesNotMatch(
      answer?.error?.message ?? "",
      /person with view "summary"/u
    );
  }

  // A name no tool has is still unknown.
  assert.equal(byId(3).error?.message, "Unknown tool: no_such_tool");

  // Without redact the same call is answered.
  const open = await outbound(
    ["mcp", "--no-redact"],
    [personCall(1, "person")]
  );

  assert.equal(
    resultAt<{ structuredContent: { ok: boolean } }>(open, 0).structuredContent
      .ok,
    true
  );
});

test("outbound mcp names the tools redact left out in its instructions, and --no-redact names none", async () => {
  const masked = instructionsOf(await outbound(["mcp"], [initialize]));

  // redact leaves out bounces_by_recipient_domain (a masked address has no
  // domain to group by, OUT-253) and the person views that match by
  // identifier (OUT-242). The person tool itself stays listed.
  assert.match(masked, /Left out while redact is on:/u);
  assert.match(masked, /bounces_by_recipient_domain/u);
  assert.match(masked, /person with view "timeline"/u);
  assert.match(masked, /person with view "account"/u);

  // The tools person and list_hygiene merged are named only as answered by a listed tool.
  const [listed = "", merged = ""] = masked.split(
    " A CLI insight or tool name not listed here is answered by a listed tool: "
  );

  for (const name of [
    "account_summary",
    "cross_channel_lead",
    "person_summary",
    "lead_collisions",
    "suppression_check",
  ]) {
    assert.ok(!listed.includes(name), name);

    if (name === "account_summary" || name === "cross_channel_lead") {
      assert.ok(!merged.includes(name), name);
    } else {
      assert.ok(merged.includes(`${name} is `), name);
    }
  }

  // The memory adapter has no native reads, so vendor_read is not named.
  assert.ok(!masked.includes("vendor_read"), masked);

  const open = instructionsOf(
    await outbound(["mcp", "--no-redact"], [initialize])
  );

  assert.doesNotMatch(open, /Left out/u);
});

// The instructions a server built in code gives on initialize.
const serverInstructions = async (
  plugins: Parameters<typeof createOutbound>[0]["plugins"],
  leftOut?: Record<string, string>
): Promise<string> => {
  const server = createMcpServer(
    createOutbound({
      adapter: memory({ data: demoData(), workspaceId: "acme" }),
      plugins,
    }),
    { leftOut }
  );

  const response = (await server.handle(initialize)) as {
    result: { instructions: string };
  };

  return response.result.instructions;
};

test("createMcpServer describes leftOut in initialize only when it names a tool", async () => {
  const why = { vendor_read: "needs native reads" };

  assert.match(
    await serverInstructions([redact()], why),
    /Left out while redact is on: vendor_read\. .*which redact masks \(vendor_read returns unmasked vendor payloads\)\. Start the server with --no-redact/u
  );

  // Without redact the reason is not redact's.
  const plain = await serverInstructions([], why);
  assert.match(
    plain,
    / Left out of this server: vendor_read\. A call to one returns the reason\.$/u
  );
  assert.doesNotMatch(plain, /--no-redact/u);

  for (const leftOut of [undefined, {}]) {
    assert.doesNotMatch(
      await serverInstructions([redact()], leftOut),
      /Left out/u,
      JSON.stringify(leftOut)
    );
  }
});

test("--cache on a one-shot command says on stderr that it lasts one process", async () => {
  const cached = await outbound(["senders", "--compact", "--cache", "5"]);

  assert.equal(cached.code, 0);
  assert.equal(
    cached.err,
    "--cache lasts one process, so the next run reads from the vendor again. It helps outbound mcp; to persist, list cache({ ttl, store }) in a --config file."
  );
  // The answer still goes to stdout.
  assert.ok(
    Array.isArray(
      (JSON.parse(cached.out.join("")) as { data: { items: unknown } }).data
        .items
    )
  );

  assert.equal((await outbound(["senders", "--compact"])).err, "");
  // mcp is one long process, so the cache is reused there and nothing is said.
  assert.equal((await outbound(["mcp", "--cache", "5"], [initialize])).err, "");
});

test("outbound mcp reports the package's version as serverInfo.version", async () => {
  const manifest = JSON.parse(
    await readFile(
      path.resolve(import.meta.dirname, "../package.json"),
      "utf-8"
    )
  ) as { version: string };

  const session = await outbound(["mcp"], [initialize]);

  assert.equal(session.code, 0);
  assert.match(manifest.version, /^\d+\.\d+\.\d+/u);
  assert.deepEqual(resultAt<{ serverInfo: unknown }>(session, 0).serverInfo, {
    name: "outbound-sdk",
    version: manifest.version,
  });
});

test("--no-redact serves records unmasked, and reply text on request", async () => {
  const session = await outbound(
    ["mcp", "--no-redact"],
    [initialize, list, replyBodies]
  );

  assert.match(
    instructionsOf(session),
    /Plugins on: identity\. Personal fields .* are not masked/u
  );
  assert.equal(callResult(session, 2).ok, true);
  assert.match(JSON.stringify(callResult(session, 2)), /untrustedContent/u);
});

test("other commands are unmasked unless --redact is set", async () => {
  const plain = await outbound(["leads", "--compact"]);
  assert.match(plain.out.join(""), /person1@example\.com/u);

  const masked = await outbound(["leads", "--compact", "--redact"]);
  assert.equal(masked.code, 0);
  assert.doesNotMatch(masked.out.join(""), /person1@example\.com/u);
  assert.match(masked.out.join(""), /\[redacted\]/u);
});

test("--config adds a file's plugins inside the default redact", async () => {
  const file = await configFile(
    `import { clients } from ${JSON.stringify(source("clients"))};
export default { plugins: [clients({ rules: [{ campaignTag: "acme", client: "Acme" }] })] };`
  );

  const session = await outbound(
    ["mcp", "--config", file, "--cache", "60", "--max-requests", "20"],
    [initialize, list]
  );

  assert.equal(session.code, 0, session.err);
  assert.match(
    instructionsOf(session),
    /Plugins on: redact, clients, cache, budget, identity\./u
  );
  assert.ok(toolNames(session).includes("compare_clients"));
});

test("a redact() in the config file replaces the default one", async () => {
  const file = await configFile(
    `import { redact } from ${JSON.stringify(source("redact"))};
export default { plugins: [redact({ fields: ["email"] })] };`
  );

  const session = await outbound(
    ["mcp", "--config", file],
    [initialize, list, replyBodies]
  );

  assert.equal(session.code, 0, session.err);
  assert.match(
    instructionsOf(session),
    /Plugins on: redact, identity\. redact masks/u
  );
  // Only email is masked, so reply text stays readable.
  assert.equal(callResult(session, 2).ok, true);

  const conflict = await outbound(["mcp", "--config", file, "--no-redact"]);
  assert.equal(conflict.code, 1);
  assert.match(
    conflict.err,
    /^Invalid: --no-redact conflicts with redact\(\)/u
  );
});

test("a config file that cannot be used is refused before the server starts", async () => {
  const missing = await outbound(["mcp", "--config", "/no/such/file.mjs"]);
  assert.equal(missing.code, 1);
  assert.match(missing.err, /^Invalid: Could not load the config file/u);
  assert.deepEqual(missing.out, []);

  const noDefault = await outbound([
    "mcp",
    "--config",
    await configFile("export const plugins = [];"),
  ]);

  assert.match(noDefault.err, /^Invalid: .* has no default export/u);

  const notPlugins = await outbound([
    "mcp",
    "--config",
    await configFile('export default { plugins: ["redact"] };'),
  ]);

  assert.match(notPlugins.err, /^Invalid: .* must export plugins as a list/u);
});

test("plugin flags reject values that are not positive whole numbers", async () => {
  for (const argv of [
    ["mcp", "--cache", "0"],
    ["mcp", "--max-requests", "ten"],
    ["mcp", "--max-requests", "1.5"],
  ]) {
    const session = await outbound(argv);
    assert.equal(session.code, 1, argv.join(" "));
    assert.match(session.err, /^Invalid: --\S+ takes a positive whole number/u);
  }

  const both = await outbound(["mcp", "--redact", "--no-redact"]);
  assert.equal(both.code, 1);
  assert.match(both.err, /cannot both be set/u);
});

// A tool that reads the campaign list twice: two vendor requests per call.
const twoReads = (
  instance: ReturnType<typeof createOutbound>
): OutboundTool => ({
  call: async () => {
    try {
      await instance.campaigns.list();
      await instance.campaigns.list();

      return {
        data: null,
        meta: {
          complete: true,
          evidence: "exact",
          notes: [],
          provider: "test",
          requests: 2,
        },
        next: "",
        ok: true,
      };
    } catch (error) {
      return {
        error: {
          code: OutboundError.is(error) ? error.code : "Error",
          message: String(error),
        },
        next: "",
        ok: false,
      };
    }
  },
  description: "Reads the campaign list twice.",
  fields: {},
  name: "two_reads",
  needs: [],
  parameters: { properties: {}, type: "object" },
});

test("a per-run budget on the MCP server caps each tool call, not the session", async () => {
  const http = createFetch(() => json({ items: [{ id: "c1" }] }));

  const instance = createOutbound({
    adapter: testAdapter(),
    fetch: http.fetch,
    plugins: [budget({ maxRequests: 3, per: "run" })],
    rateLimitStore: new MemoryRateLimitStore(),
    share: 1,
  });

  const server = createMcpServer(instance, { extra: [twoReads(instance)] });

  const call = async (id: number) =>
    (await server.handle({
      id,
      jsonrpc: "2.0",
      method: "tools/call",
      params: { arguments: {}, name: "two_reads" },
    })) as { result: { isError: boolean } };

  // Two requests each. Without a reset per call, the second would hit the cap of 3.
  assert.equal((await call(1)).result.isError, false);
  assert.equal((await call(2)).result.isError, false);
  assert.equal(http.requests.length, 4);
});

test("serveStdio answers each line in order and skips notifications", async () => {
  const server = createMcpServer(
    createOutbound({
      adapter: memory({ data: demoData(), workspaceId: "acme" }),
    })
  );

  const written: string[] = [];

  await serveStdio(server, {
    input: [
      JSON.stringify({ id: 1, jsonrpc: "2.0", method: "ping" }),
      JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
      "",
      JSON.stringify({ id: 2, jsonrpc: "2.0", method: "ping" }),
    ],
    write: (line) => {
      written.push(line);
    },
  });

  assert.deepEqual(
    written.map((line) => (JSON.parse(line) as { id: number }).id),
    [1, 2]
  );
});

test("serveStdio writes to standard output when given no writer", async (t) => {
  const server = createMcpServer(
    createOutbound({
      adapter: memory({ data: demoData(), workspaceId: "acme" }),
    })
  );

  const written: string[] = [];

  t.mock.method(process.stdout, "write", (chunk: string) => {
    written.push(chunk);

    return true;
  });

  await serveStdio(server, {
    input: [JSON.stringify({ id: 9, jsonrpc: "2.0", method: "ping" })],
  });
  t.mock.restoreAll();

  assert.deepEqual(written, ['{"id":9,"jsonrpc":"2.0","result":{}}\n']);
});

test("defineConfig returns the config it is given", () => {
  const config = { plugins: [redact()] };
  assert.equal(defineConfig(config), config);
});
