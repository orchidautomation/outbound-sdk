// `outbound mcp --tools` offers only the tools it names, so a client that
// needs a few tools does not pay for all of them in tools/list (OUT-120).

import assert from "node:assert/strict";
import { test } from "node:test";

import { run } from "../src/cli/index.ts";
import { demoData, memory } from "../src/memory/index.ts";
import type { MemoryData } from "../src/memory/index.ts";

const LIST = { id: 1, jsonrpc: "2.0", method: "tools/list" };

const serve = async (
  argv: readonly string[],
  messages: readonly object[],
  data: MemoryData = demoData()
) => {
  const out: string[] = [];
  const err: string[] = [];

  const code = await run(["mcp", ...argv], {
    adapter: memory({ data, workspaceId: "acme" }),
    stderr: (text) => {
      err.push(text);
    },
    stdin: () => messages.map((message) => JSON.stringify(message)),
    stdout: (text) => {
      out.push(text);
    },
  });

  return { code, err: err.join("\n"), out };
};

const listed = async (argv: readonly string[]) => {
  const session = await serve(argv, [LIST]);
  const [line = ""] = session.out;

  const { result } = JSON.parse(line) as {
    result: { tools: { name: string }[] };
  };

  return { bytes: line.length, names: result.tools.map((tool) => tool.name) };
};

const unansweredCall = (id: number, cursor?: string) => ({
  id,
  jsonrpc: "2.0",
  method: "tools/call",
  params: {
    arguments: { cursor, limit: 2, older_than_hours: 0, since: "2026-11-01" },
    name: "unanswered_replies",
  },
});

test("--tools offers only the built-in tools and insights it names, in a smaller tools/list", async () => {
  const every = await listed([]);
  const two = await listed(["--tools", "campaign_overview, bounce_watch"]);

  assert.ok(every.names.length > 15);
  // An old name offers the listed tool it became, with only its own view or check.
  assert.deepEqual(two.names, ["campaigns", "sender_health"]);
  assert.ok(two.bytes * 5 < every.bytes, `${two.bytes} of ${every.bytes}`);

  const listedNames = await listed(["--tools", "campaigns,unanswered_replies"]);

  assert.deepEqual(listedNames.names, ["campaigns", "unanswered_replies"]);
});

test("--tools narrows a person member alias to that view without redaction", async () => {
  const session = await serve(
    ["--no-redact", "--tools", "person_summary"],
    [LIST]
  );

  const { result } = JSON.parse(session.out[0] ?? "") as {
    result: {
      tools: {
        inputSchema: { properties: { view: { enum: string[] } } };
        name: string;
      }[];
    };
  };

  assert.equal(result.tools.length, 1);
  assert.equal(result.tools[0]?.name, "person");
  assert.deepEqual(result.tools[0]?.inputSchema.properties.view.enum, [
    "summary",
  ]);
});

test("unanswered_replies pages with a bounded limit and numeric offset cursor", async () => {
  const data: MemoryData = {
    campaigns: [{ id: "c1" }],
    leads: ["l1", "l2", "l3"].map((id) => ({
      campaignId: "c1",
      email: `${id}@example.com`,
      id,
    })),
    messages: ["l1", "l2", "l3"].map((leadId, index) => ({
      body: `Reply ${index + 1}`,
      campaignId: "c1",
      category: "positive" as const,
      direction: "in" as const,
      id: `m${index + 1}`,
      leadId,
      sentAt: `2026-11-0${index + 1}T12:00:00.000Z`,
      threadId: `t${index + 1}`,
    })),
  };

  const listSession = await serve(
    ["--tools", "unanswered_replies"],
    [LIST],
    data
  );

  const listResult = JSON.parse(listSession.out[0] ?? "") as {
    result: {
      tools: {
        inputSchema: {
          properties: Record<string, { maximum?: number; type?: string }>;
        };
      }[];
    };
  };

  const properties = listResult.result.tools[0]?.inputSchema.properties ?? {};

  assert.equal(properties.limit?.maximum, 50);
  assert.equal(properties.cursor?.type, "string");

  const first = await serve(
    ["--tools", "unanswered_replies"],
    [unansweredCall(2)],
    data
  );

  const firstResult = (
    JSON.parse(first.out[0] ?? "") as {
      result: {
        structuredContent: {
          data: { dropped: { lead: string }[]; nextCursor: string | null };
          meta: { complete: boolean };
        };
      };
    }
  ).result.structuredContent;

  assert.deepEqual(
    firstResult.data.dropped.map((item) => item.lead),
    ["memory:acme:l1", "memory:acme:l2"]
  );
  assert.equal(firstResult.data.nextCursor, "2");
  assert.equal(firstResult.meta.complete, false);

  const second = await serve(
    ["--tools", "unanswered_replies"],
    [unansweredCall(3, firstResult.data.nextCursor ?? undefined)],
    data
  );

  const secondResult = (
    JSON.parse(second.out[0] ?? "") as {
      result: {
        structuredContent: {
          data: { dropped: { lead: string }[]; nextCursor: string | null };
          meta: { complete: boolean };
        };
      };
    }
  ).result.structuredContent;

  assert.deepEqual(
    secondResult.data.dropped.map((item) => item.lead),
    ["memory:acme:l3"]
  );
  assert.equal(secondResult.data.nextCursor, null);
  assert.equal(secondResult.meta.complete, true);
});

const nextOf = (out: readonly string[]): string =>
  (
    JSON.parse(out[0] ?? "") as {
      result: { structuredContent: { next: string } };
    }
  ).result.structuredContent.next;

test("an insight --tools offers names no insight it left out in next", async () => {
  const call = {
    id: 2,
    jsonrpc: "2.0",
    method: "tools/call",
    params: { arguments: { checks: ["bounces"] }, name: "sender_health" },
  };

  const every = await serve([], [call]);
  const only = await serve(["--tools", "bounce_watch"], [call]);

  // Without --tools, the bounces check points to its siblings.
  assert.match(nextOf(every.out), /checks \["domains"\]|settings_audit/u);
  assert.doesNotMatch(nextOf(only.out), /checks \["domains"\]|settings_audit/u);
});

test("--tools refuses a name it cannot offer, with the closest one, before serving", async () => {
  const typo = await serve(["--tools", "campaign_overveiw"], [LIST]);

  assert.equal(typo.code, 1);
  assert.match(
    typo.err,
    /^Invalid: --tools: "campaign_overveiw" is not a tool this server can offer\. Did you mean "campaign_overview"\?/u
  );

  const empty = await serve(["--tools", " , "], [LIST]);

  assert.equal(empty.code, 1);
  assert.match(empty.err, /^Invalid: --tools takes tool names/u);

  const elsewhere = await run(["campaigns", "--tools", "campaign_overview"], {
    adapter: memory({ data: demoData(), workspaceId: "acme" }),
    stderr: () => {},
    stdout: () => {},
  });

  assert.equal(elsewhere, 1);
});

test("--tools refuses a tool the server leaves out with the reason, before serving", async () => {
  const session = await serve(
    ["--tools", "campaign_overview,account_summary"],
    [LIST]
  );

  assert.equal(session.code, 1);
  assert.deepEqual(session.out, []);
  assert.match(
    session.err,
    /^Unsupported: --tools: account_summary is left out while the redact plugin is on: .* Start the server with --no-redact to offer it/u
  );
});
