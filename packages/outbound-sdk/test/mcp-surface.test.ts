// The MCP surface: merged tools picked by view or checks, a scope on every
// tool, each result sent once, and a ceiling on what tools/list costs a model
// before its first call (OUT-168). The old names stopped answering in 0.19.0.

import assert from "node:assert/strict";
import { test } from "node:test";

import { createMcpServer, OUTPUT_SCHEMA, run } from "../src/cli/index.ts";
import { combine } from "../src/combine/index.ts";
import { createOutbound } from "../src/index.ts";
import type { Adapter, Json } from "../src/index.ts";
import { insights } from "../src/insights/index.ts";
import { demoData, memory } from "../src/memory/index.ts";
import type { OutboundTool, ToolResult } from "../src/tools/index.ts";
import { harness } from "./helpers/adapter-suite.ts";
import { suite as heyreachSuite } from "./heyreach/suite.ts";
import { suite as instantlySuite } from "./instantly/suite.ts";

/**
 * The most tools/list may weigh, in bytes, for the widest catalog: Instantly
 * and HeyReach together under redact. It was 84,528 bytes for 36 tools
 * before OUT-168. Raise it only with a reason in the pull request. OUT-268
 * raised it from 56,000 to 56,500: `timezone` is listed on `campaigns` (view
 * trend) and `lead_runway` (view runway), 339 bytes, so a model can pass a
 * zone where a client has none. Insights keep it off the list.
 */
const TOOLS_LIST_CEILING = 56_500;

/** The tool names the merged tools replaced, which answered until 0.19.0. */
const OLD_NAMES = [
  "campaign_overview",
  "campaign_ranking",
  "campaign_trend",
  "deliverability_check",
  "warmup_readiness",
  "domain_health",
  "bounce_watch",
  "sender_load",
  "pipeline_forecast",
  "suppression_check",
  "lead_collisions",
  "copy_audit",
  "variant_test",
  "personalization_gaps",
  "copy_reuse",
  "winning_steps",
  "person_summary",
  "cross_channel_lead",
  "account_summary",
  "dropped_replies",
];

/** The longest a listed tool's description may be. */
const DESCRIPTION_CEILING = 600;

interface Answer {
  readonly ok: boolean;
  readonly data?: Record<string, unknown>;
  readonly error?: { readonly code: string; readonly message: string };
  readonly meta?: {
    readonly notes: readonly string[];
    readonly requests: number;
    readonly complete: boolean;
  };
  readonly next: string;
}

interface Listed {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: {
    readonly properties: Record<
      string,
      {
        readonly enum?: readonly string[];
        readonly items?: { readonly enum?: readonly string[] };
      }
    >;
    readonly required?: readonly string[];
  };
  readonly outputSchema: unknown;
}

const demo = (): Adapter => memory({ data: demoData(), workspaceId: "acme" });

const both = (): Adapter =>
  combine([instantlySuite.make(), heyreachSuite.make()]);

const initialize = (version = "2025-06-18") => ({
  id: 0,
  jsonrpc: "2.0",
  method: "initialize",
  params: { protocolVersion: version },
});

const LIST = { id: 1, jsonrpc: "2.0", method: "tools/list" };

const call = (
  id: number,
  name: string,
  args: Readonly<Record<string, unknown>> = {}
) => ({
  id,
  jsonrpc: "2.0",
  method: "tools/call",
  params: { arguments: args, name },
});

/** Runs `outbound mcp` over the messages, each answer found by its id. */
const serve = async (
  adapter: Adapter,
  messages: readonly object[],
  argv: readonly string[] = []
) => {
  const out: string[] = [];

  await run(["mcp", ...argv], {
    adapter,
    stderr: () => {},
    stdin: () => messages.map((message) => JSON.stringify(message)),
    stdout: (text) => {
      out.push(text);
    },
  });

  const answers = new Map(
    out.map((line) => {
      const parsed = JSON.parse(line) as { id: number };

      return [parsed.id, { line, parsed }] as const;
    })
  );

  const at = (id: number) =>
    answers.get(id)?.parsed as unknown as {
      result: {
        tools: Listed[];
        instructions: string;
        content: { text: string }[];
        structuredContent: Answer;
      };
      error?: { readonly message: string };
    };

  return {
    answer: (id: number) => at(id).result.structuredContent,
    at,
    line: (id: number) => answers.get(id)?.line ?? "",
  };
};

test("tools/list stays under its byte ceiling, every tool short, with a scope and an outputSchema", async () => {
  const session = await serve(both(), [initialize(), LIST]);
  const listed = session.at(1).result.tools;
  const bytes = Buffer.byteLength(JSON.stringify(session.at(1).result));

  assert.ok(
    bytes <= TOOLS_LIST_CEILING,
    `tools/list is ${bytes} bytes, over ${TOOLS_LIST_CEILING}`
  );
  assert.ok(listed.length <= 25, `${listed.length} tools`);

  for (const tool of listed) {
    assert.ok(
      tool.description.length <= DESCRIPTION_CEILING,
      `${tool.name}: ${tool.description.length} characters`
    );
    assert.deepEqual(tool.outputSchema, OUTPUT_SCHEMA, tool.name);
    assert.ok(Object.hasOwn(tool.inputSchema.properties, "scope"), tool.name);
    // No description repeats how to read an answer: initialize says it once.
    assert.doesNotMatch(tool.description, /meta\.complete/u, tool.name);
    // No old name is listed, nor named in a description.
    assert.equal(OLD_NAMES.includes(tool.name), false, tool.name);
  }

  const { instructions } = session.at(0).result;

  assert.equal(instructions.match(/meta\.complete: false/gu)?.length, 1);
  assert.match(
    instructions,
    /This server reads instantly:client-a and heyreach:client-a together; scope\.provider reads one\./u
  );
  assert.match(instructions, /use the CLI's --jsonl output or the SDK/u);
  // No old name is offered any more.
  assert.doesNotMatch(instructions, /old name|still answer/u);
});

test("segment_signals is a tool only where redact leaves custom fields readable, and the catalog stays within 25 tools", async () => {
  // The default redacts custom fields, which segment_signals groups by, so the ceiling above holds without it.
  const redacted = await serve(both(), [initialize(), LIST]);

  assert.equal(
    redacted.at(1).result.tools.some((tool) => tool.name === "segment_signals"),
    false
  );

  const open = await serve(both(), [initialize(), LIST], ["--no-redact"]);
  const { tools } = open.at(1).result;
  const listed = tools.find((tool) => tool.name === "segment_signals");

  assert.ok(listed, "segment_signals is listed with --no-redact");
  assert.ok(listed.description.length <= DESCRIPTION_CEILING);
  assert.ok(tools.length <= 25, `${tools.length} tools`);
});

test("the size check fails a list over the ceiling", () => {
  const over = "x".repeat(TOOLS_LIST_CEILING + 1);

  assert.ok(
    Buffer.byteLength(JSON.stringify({ tools: [over] })) > TOOLS_LIST_CEILING
  );
});

test("each result is sent once: a summary as text beside structuredContent, or the whole answer to an older client", async () => {
  const current = await serve(demo(), [initialize(), call(1, "campaigns")]);
  const text = current.at(1).result.content[0]?.text ?? "";

  assert.match(
    text,
    /^campaigns: complete answer from memory, 0 vendor requests\. structuredContent\.data holds campaigns \(\d+\), period\. Next: /u
  );
  assert.throws(() => JSON.parse(text) as unknown, SyntaxError);
  assert.equal(current.answer(1).ok, true);

  const older = await serve(demo(), [
    initialize("2025-03-26"),
    call(1, "campaigns"),
  ]);

  assert.deepEqual(
    JSON.parse(older.at(1).result.content[0]?.text ?? ""),
    older.answer(1)
  );
});

test("an old name from before 0.19.0 is an unknown tool, and the tool it became answers", async () => {
  const session = await serve(
    demo(),
    [
      initialize(),
      ...OLD_NAMES.map((name, index) =>
        call(
          index + 1,
          name,
          name === "account_summary" ? { domain: "example.com" } : {}
        )
      ),
      call(OLD_NAMES.length + 1, "sender_health", { checks: ["bounces"] }),
    ],
    ["--no-redact"]
  );

  for (const [index, name] of OLD_NAMES.entries()) {
    assert.equal(
      session.at(index + 1).error?.message,
      `Unknown tool: ${name}`,
      name
    );
  }

  const listed = session.answer(OLD_NAMES.length + 1);

  assert.equal(listed.ok, true, JSON.stringify(listed));
  assert.doesNotMatch(listed.meta?.notes.join(" ") ?? "", /old name/u);
});

test("a hint names tools as they are listed, never by an old name", async () => {
  const session = await serve(demo(), [
    initialize(),
    call(1, "campaigns"),
    call(2, "sender_health", { checks: ["bounces"] }),
  ]);

  const old = new RegExp(`\\b(?:${OLD_NAMES.join("|")})\\b`, "u");

  for (const id of [1, 2]) {
    assert.doesNotMatch(JSON.stringify(session.answer(id)), old);
  }

  assert.match(session.answer(1).next, /campaigns with view "trend"/u);
});

test("a view runs one tool, and checks run several in one answer, each under its own key", async () => {
  const session = await serve(demo(), [
    initialize(),
    call(1, "campaigns", { metric: "reply_rate", view: "ranking" }),
    call(3, "sender_health", { checks: ["status", "warmup"] }),
    call(4, "sender_health", { checks: ["status", "nope"] }),
    call(5, "campaigns", { view: "list", min_sent: 5 }),
    call(6, "campaigns", { nonsense: 1 }),
  ]);

  // The view answers as the insight it runs does.
  const ranking = await createOutbound({
    adapter: demo(),
    plugins: [insights()],
  }).insights.campaignRanking({ metric: "reply_rate" });

  assert.deepEqual(session.answer(1).data, ranking.data);

  const checks = session.answer(3);

  assert.equal(checks.ok, true);
  assert.deepEqual(Object.keys(checks.data ?? {}), ["status", "warmup"]);
  assert.ok(
    checks.meta?.notes.every((note) =>
      /^(?:status|warmup)(?:: | failed)/u.test(note)
    ),
    checks.meta?.notes.join("\n") ?? ""
  );

  assert.equal(session.answer(4).error?.code, "Invalid");
  assert.match(
    session.answer(4).error?.message ?? "",
    /checks must be a list of "status", "deliverability", "warmup", "domains", "bounces"/u
  );

  // A field another view takes is not used, and the answer says so.
  assert.equal(session.answer(5).ok, true);
  assert.ok(
    session
      .answer(5)
      .meta?.notes.includes("min_sent not used: list does not take it.")
  );

  assert.equal(session.answer(6).error?.code, "Invalid");
});

test("scope reads one tool of a combined instance, and refuses what the server does not read", async () => {
  const twoWorkspaces = combine([
    memory({ data: demoData(), workspaceId: "acme" }),
    memory({ data: demoData(), workspaceId: "beta" }),
  ]);

  const combined = await serve(twoWorkspaces, [
    initialize(),
    call(1, "campaigns", { scope: { workspace: "beta" } }),
    call(2, "campaigns", { scope: { provider: "smartlead" } }),
    call(3, "campaigns", { scope: { tag: "client-a" } }),
    call(4, "campaigns", { scope: { provider: "memory" } }),
  ]);

  const beta = combined.answer(1);

  assert.equal(beta.ok, true, JSON.stringify(beta));
  assert.ok(
    beta.meta?.notes.includes("Reads memory:beta only, as scope asked.")
  );
  assert.ok(JSON.stringify(beta.data).includes("memory:beta:"));
  assert.ok(!JSON.stringify(beta.data).includes("memory:acme:"));

  assert.match(
    combined.answer(2).error?.message ?? "",
    /Nothing this server reads matches scope smartlead\. It reads memory:acme, memory:beta/u
  );
  assert.match(
    combined.answer(3).error?.message ?? "",
    /cannot read by campaign tag/u
  );
  assert.match(
    combined.answer(4).error?.message ?? "",
    /add scope\.workspace to pick one/u
  );

  const alone = await serve(demo(), [
    initialize(),
    call(1, "campaigns", { scope: { provider: "heyreach" } }),
    call(2, "campaigns", { scope: { provider: "memory", workspace: "acme" } }),
  ]);

  assert.match(
    alone.answer(1).error?.message ?? "",
    /This server reads memory:acme only/u
  );
  assert.equal(alone.answer(2).ok, true);
});

test("a workspace alone that two tools share is refused, not read on the first of them", async () => {
  const session = await serve(both(), [
    initialize(),
    call(1, "client_report", { scope: { workspace: "client-a" } }),
    call(2, "campaigns", { scope: { workspace: "client-a" } }),
  ]);

  for (const id of [1, 2]) {
    assert.match(
      session.answer(id).error?.message ?? "",
      /scope names 2 workspaces \(instantly:client-a, heyreach:client-a\): add scope\.provider to pick one/u,
      String(id)
    );
  }
});

// sender_health's checks on Instantly's fixtures, under a cap or none.
const checked = async (cap: number | undefined, checks: string[]) => {
  const { outbound, settle } = harness(instantlySuite);

  const server = createMcpServer(
    outbound,
    cap === undefined ? {} : { maxRequestsPerToolCall: cap }
  );

  await server.handle(initialize());

  const message = call(1, "sender_health", { checks, impact: false });

  const response = (await settle(
    server.handle(message as unknown as Json)
  )) as unknown as { result: { structuredContent: Answer } };

  return response.result.structuredContent;
};

test("a merged tool's checks share the server's request cap, and a check left nothing is not run", async () => {
  // The cap is exactly what the status check spends alone.
  const alone = await checked(undefined, ["status"]);
  const cap = alone.meta?.requests ?? 0;

  assert.equal(alone.ok, true, JSON.stringify(alone));
  const answer = await checked(cap, ["status", "deliverability"]);

  assert.ok(cap > 0);
  assert.equal(answer.ok, true, JSON.stringify(answer));
  assert.equal(answer.meta?.requests, cap);
  assert.equal(answer.meta?.complete, false);
  assert.ok(
    answer.meta?.notes.includes(
      `deliverability failed: deliverability was not run: the checks before it spent the call's cap of ${cap} requests.`
    ),
    JSON.stringify(answer.meta?.notes)
  );
});

test("a check stopped by what the checks before it left names the call's cap, not what was left", async () => {
  const alone = await checked(undefined, ["status"]);
  const cap = (alone.meta?.requests ?? 0) + 1;
  const answer = await checked(cap, ["status", "deliverability"]);

  assert.equal(answer.ok, true, JSON.stringify(answer));
  assert.ok(
    answer.meta?.notes.includes(
      `deliverability failed: deliverability stopped at the call's cap of ${cap} requests, which its checks share (maxRequestsPerToolCall).`
    ),
    JSON.stringify(answer.meta?.notes)
  );
});

test("when no check answers, a merged tool fails as its first check did, with every check's requests", async () => {
  const answer = await checked(1, ["status", "deliverability"]);

  assert.equal(answer.ok, false, JSON.stringify(answer));
  assert.equal(answer.error?.code, "RateLimited");
  assert.equal(
    answer.error?.message,
    "status stopped at the call's cap of 1 requests, which its checks share (maxRequestsPerToolCall)."
  );
  assert.equal(answer.meta?.requests, 1);
});

test("a tool narrowed by --tools defaults to a check it still has", async () => {
  const session = await serve(
    demo(),
    [initialize(), LIST, call(2, "sender_health")],
    ["--tools", "bounce_watch"]
  );

  const listed = session
    .at(1)
    .result.tools.find((tool) => tool.name === "sender_health");

  assert.deepEqual(listed?.inputSchema.properties["checks"]?.items?.enum, [
    "bounces",
  ]);

  const checksField = listed?.inputSchema.properties["checks"] as
    | { readonly default?: unknown }
    | undefined;

  assert.deepEqual(checksField?.default, ["bounces"]);

  const answer = session.answer(2);

  assert.equal(answer.ok, true, JSON.stringify(answer));
  assert.ok(Object.hasOwn(answer.data ?? {}, "bounces"));
});

test("outbound tool answers one check under data.<check> in JSON, as two checks are", async () => {
  const out: string[] = [];

  await run(["tool", "sender_health", "--input", '{"checks":["status"]}'], {
    adapter: demo(),
    stderr: () => {},
    stdout: (text) => {
      out.push(text);
    },
  });

  const answer = JSON.parse(out.join("\n")) as Answer;

  assert.equal(answer.ok, true, JSON.stringify(answer));
  assert.deepEqual(Object.keys(answer.data ?? {}), ["status"]);
});

test("unanswered_replies with include thread carries each reply's conversation in its item", async () => {
  const session = await serve(
    demo(),
    [
      initialize(),
      call(1, "unanswered_replies", { include: "thread", older_than_hours: 0 }),
      call(2, "unanswered_replies", { older_than_hours: 0 }),
    ],
    ["--no-redact"]
  );

  const inline = session.answer(1);
  const plain = session.answer(2);

  const items = (inline.data?.["dropped"] ?? []) as {
    lead: string | null;
    thread?: { lead: string | null } | null;
  }[];

  assert.equal(inline.ok, true, JSON.stringify(inline));
  assert.ok(items.length > 0, "the demo data has an unanswered reply");

  for (const item of items) {
    assert.equal(item.thread?.lead, item.lead);
  }

  assert.ok((inline.meta?.requests ?? 0) >= (plain.meta?.requests ?? 0));
  assert.ok(Object.hasOwn(inline.data ?? {}, "threadCoverage"));
  assert.ok(!Object.hasOwn(plain.data ?? {}, "threadCoverage"));
});

test("person under redact lists summary by lead ref and explains omitted views", async () => {
  const session = await serve(demo(), [
    initialize(),
    LIST,
    call(2, "person", { view: "account", domain: "example.com" }),
    call(3, "person", { view: "account", person: "example.com" }),
    call(4, "person", { view: "timeline", email: "person@example.com" }),
    call(5, "person", { view: "summary", email: "person@example.com" }),
    call(6, "person", {
      lead_ref: "memory:acme:lead_1",
      view: "summary",
    }),
    call(7, "hot_leads"),
  ]);

  const person = session
    .at(1)
    .result.tools.find((tool) => tool.name === "person");

  assert.deepEqual(person?.inputSchema.properties["view"]?.enum, ["summary"]);
  assert.deepEqual(
    Object.keys(person?.inputSchema.properties ?? {}).toSorted(),
    ["lead_ref", "max_campaigns", "scope", "view"]
  );
  assert.match(person?.description ?? "", /lead ref/u);

  for (const [id, view] of [
    [2, "account"],
    [3, "account"],
    [4, "timeline"],
  ] as const) {
    const answer = session.answer(id);

    assert.equal(answer.ok, false, JSON.stringify(answer));
    assert.match(
      answer.error?.message ?? "",
      new RegExp(`view "${view}".*--no-redact`, "u")
    );
    assert.doesNotMatch(
      answer.error?.message ?? "",
      /^person with view "summary"/u
    );
  }

  const email = session.answer(5);

  assert.equal(email.ok, false, JSON.stringify(email));
  assert.match(
    email.error?.message ?? "",
    /email.*redact.*lead_ref.*--no-redact/u
  );
  assert.equal(session.answer(6).ok, true);

  const redactedNext = session.answer(7).next;

  assert.match(redactedNext, /thread_context/u);
  assert.doesNotMatch(redactedNext, /email|LinkedIn/iu);

  const open = await serve(
    demo(),
    [
      initialize(),
      LIST,
      call(2, "person", { view: "account", domain: "example.com" }),
      call(3, "hot_leads"),
    ],
    ["--no-redact"]
  );

  const unredactedPerson = open
    .at(1)
    .result.tools.find((tool) => tool.name === "person");

  assert.deepEqual(unredactedPerson?.inputSchema.properties["view"]?.enum, [
    "summary",
    "timeline",
    "account",
  ]);
  assert.ok(
    Object.hasOwn(unredactedPerson?.inputSchema.properties ?? {}, "domain")
  );
  assert.equal(open.answer(2).ok, true);
  assert.match(
    open.answer(3).next,
    /thread_context.*email address.*LinkedIn profile/u
  );
});

test("scope refuses a malformed scope, and passes provider and tag to a tool that takes them", async () => {
  const twoWorkspaces = combine([
    memory({ data: demoData(), workspaceId: "acme" }),
    memory({ data: demoData(), workspaceId: "beta" }),
  ]);

  const session = await serve(twoWorkspaces, [
    initialize(),
    call(1, "campaigns", { scope: "beta" }),
    call(2, "campaigns", { scope: { nope: 1 } }),
    call(3, "campaigns", { scope: { provider: " " } }),
    call(4, "campaigns", { scope: {} }),
    call(5, "client_report", {
      scope: { provider: "memory", tag: "q4", workspace: "beta" },
    }),
  ]);

  assert.match(
    session.answer(1).error?.message ?? "",
    /scope must be an object/u
  );
  assert.match(
    session.answer(2).error?.message ?? "",
    /scope takes provider, workspace, campaign_ids, campaign_name and tag, not nope/u
  );
  assert.match(
    session.answer(3).error?.message ?? "",
    /scope\.provider must be a non-empty string/u
  );
  assert.equal(session.answer(4).ok, true);
  assert.notEqual(
    session.answer(5).error?.code,
    "Invalid",
    JSON.stringify(session.answer(5))
  );
});

test("scope carries a campaign scope to a tool that takes one, listed once under scope", async () => {
  const session = await serve(demo(), [
    initialize(),
    LIST,
    call(2, "client_report", { scope: { campaign_name: "q4*" } }),
    call(3, "client_report", {
      scope: { campaign_ids: ["memory:acme:nosuch"], tag: "client-a" },
    }),
    call(4, "client_report", { scope: { campaign_ids: "c1" } }),
    call(5, "campaigns", { scope: { campaign_name: "q4*" }, view: "list" }),
  ]);

  const report = session
    .at(1)
    .result.tools.find((tool) => tool.name === "client_report");

  const properties = report?.inputSchema.properties ?? {};

  assert.equal(Object.hasOwn(properties, "tag"), false);
  assert.equal(Object.hasOwn(properties, "campaign_ids"), false);
  assert.deepEqual(
    (properties["scope"] as { propertyNames?: { enum?: string[] } })
      .propertyNames?.enum,
    ["provider", "workspace", "campaign_ids", "campaign_name", "tag"]
  );

  const named = session.answer(2);

  assert.equal(named.ok, true, JSON.stringify(named));
  assert.match(
    named.meta?.notes.join(" ") ?? "",
    /Campaign scope \(name q4\*\): 1 campaign of memory:acme match/u
  );
  assert.match(
    session.answer(3).meta?.notes.join(" ") ?? "",
    /0 campaigns of memory:acme match/u
  );
  assert.match(
    session.answer(4).error?.message ?? "",
    /scope\.campaign_ids must be a non-empty list of campaign ids/u
  );
  assert.match(
    session.answer(5).error?.message ?? "",
    /cannot read by campaign name, so scope\.campaign_name cannot be used/u
  );
});

// A stand-in for an insight, so the edges of include "thread" can be set.
const standIn = (
  name: string,
  answer: (input: unknown) => ToolResult
): OutboundTool => ({
  call: (input) => Promise.resolve(answer(input)),
  description: name,
  fields: {},
  name,
  needs: [],
  parameters: {
    properties: { older_than_hours: { type: "number" } },
    type: "object",
  },
});

const answered = (data: Json, requests = 1): ToolResult => ({
  data,
  meta: {
    complete: true,
    evidence: "exact",
    notes: [],
    provider: "memory",
    requests,
  },
  next: "Use thread_context.",
  ok: true,
});

const droppedOf = (count: number) =>
  standIn("dropped_replies", () =>
    answered({
      dropped: Array.from({ length: count }, (_, index) => ({
        lead: `memory:acme:l${index}`,
      })),
    })
  );

const handled = async (extra: readonly OutboundTool[], args: unknown) => {
  const server = createMcpServer(createOutbound({ adapter: demo() }), {
    extra,
    only: [],
  });

  await server.handle(initialize());

  const response = (await server.handle({
    id: 1,
    jsonrpc: "2.0",
    method: "tools/call",
    params: { arguments: args as Json, name: "unanswered_replies" },
  })) as unknown as { result: { structuredContent: Answer } };

  return response.result.structuredContent;
};

test("include thread reports failed reads and pagination for large results", async () => {
  const failing = standIn("thread_context", () => ({
    error: {
      code: "RateLimited",
      message: "the cap was reached",
      retryable: false,
    },
    meta: { requests: 2 },
    next: "Ask for less.",
    ok: false,
  }));

  const failed = await handled([droppedOf(2), failing], { include: "thread" });

  assert.equal(failed.meta?.complete, false);
  assert.ok(
    failed.meta?.notes.includes(
      "The conversations were not read: the cap was reached"
    )
  );
  assert.equal(failed.meta?.requests, 3);

  const reading = standIn("thread_context", (input) =>
    answered({
      coverage: {},
      threads: (input as { leads: string[] }).leads.map((lead) => ({ lead })),
    })
  );

  const many = await handled([droppedOf(51), reading], {
    include: "thread",
    limit: 50,
  });

  assert.equal(many.meta?.complete, false);
  assert.ok(
    many.meta?.notes.some((note) =>
      note.startsWith("This page has 50 replies. Continue with cursor")
    )
  );

  const none = await handled([droppedOf(0), reading], { include: "thread" });

  assert.equal(none.meta?.requests, 1);

  const withoutThread = await handled([droppedOf(1)], { include: "thread" });

  assert.equal(withoutThread.ok, true);
  assert.ok(!Object.hasOwn(withoutThread.data ?? {}, "threadCoverage"));

  const invalidLimit = await handled([droppedOf(1), reading], { limit: 0 });

  assert.equal(invalidLimit.ok, false);
  assert.match(invalidLimit.error?.message ?? "", /limit must be an integer/u);

  const invalidCursor = await handled([droppedOf(1), reading], {
    cursor: "01",
  });

  assert.equal(invalidCursor.ok, false);
  assert.match(invalidCursor.error?.message ?? "", /cursor must be/u);

  const invalidInput = await handled([droppedOf(1), reading], "not an object");

  assert.equal(invalidInput.ok, true);

  const failedList = standIn("dropped_replies", () => ({
    error: {
      code: "Provider",
      message: "The replies were not read.",
      retryable: true,
    },
    meta: { requests: 1 },
    next: "Retry later.",
    ok: false,
  }));

  const failedReplies = await handled([failedList, reading], {
    include: "thread",
  });

  assert.equal(failedReplies.ok, false);
  assert.equal(failedReplies.error?.message, "The replies were not read.");

  // Without thread_context there is no include, and the answer is dropped_replies' own.
  const alone = await handled([droppedOf(1)], {});

  assert.equal(alone.ok, true);
});
