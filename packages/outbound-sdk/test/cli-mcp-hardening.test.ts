import assert from "node:assert/strict";
import { test } from "node:test";

import { z } from "zod";

import { createMcpServer, run } from "../src/cli/index.ts";
import { createOutbound } from "../src/index.ts";
import { memory } from "../src/memory/index.ts";
import type { OutboundTool, ToolResult } from "../src/tools/index.ts";

const outbound = () => createOutbound({ adapter: memory({}) });

const extra: OutboundTool = {
  call: (): Promise<ToolResult> =>
    Promise.resolve({
      data: {
        items: Array.from({ length: 500 }, (_, index) => ({
          id: String(index),
          text: "x".repeat(400),
        })),
      },
      meta: {
        complete: true,
        evidence: "exact",
        notes: [],
        provider: "memory",
        requests: 0,
      },
      next: "",
      ok: true,
    }),
  description: "A large synthetic result for exercising the MCP response cap.",
  fields: z.object({}).shape,
  name: "large_result",
  needs: [],
  parameters: { additionalProperties: false, properties: {}, type: "object" },
};

const largeScalar: OutboundTool = {
  ...extra,
  call: () =>
    Promise.resolve({
      data: { text: "x".repeat(30_000) },
      meta: {
        complete: true,
        evidence: "exact",
        notes: [],
        provider: "memory",
        requests: 0,
      },
      next: "",
      ok: true,
    }),
  name: "large_scalar",
};

const largeFailure: OutboundTool = {
  ...extra,
  call: () =>
    Promise.resolve({
      error: {
        code: "Provider",
        limit: "x".repeat(30_000),
        message: "The provider failed.",
      },
      meta: { requests: 1 },
      next: "Try again.",
      ok: false,
    }),
  name: "large_failure",
};

test("MCP results stay within the answer cap and say when rows were omitted", async () => {
  const mcp = createMcpServer(outbound(), { extra: [extra] });

  await mcp.handle({
    id: 1,
    jsonrpc: "2.0",
    method: "initialize",
    params: { protocolVersion: "2025-06-18" },
  });

  const response = await mcp.handle({
    id: 2,
    jsonrpc: "2.0",
    method: "tools/call",
    params: { arguments: {}, name: "large_result" },
  });

  const serialized = JSON.stringify(response);

  const result = (response?.result ?? {}) as {
    content: { text: string }[];
    structuredContent: {
      data: { items: unknown[] };
      meta: { complete: boolean; notes: string[] };
    };
  };

  assert.ok(serialized.length <= 25_000, String(serialized.length));
  assert.equal(result.structuredContent.meta.complete, false);
  assert.equal(result.structuredContent.data.items.length < 500, true);
  assert.match(
    result.structuredContent.meta.notes.join(" "),
    /answer size limit/u
  );
  assert.deepEqual(
    JSON.parse(result.content[1]?.text ?? ""),
    result.structuredContent
  );
});

test("MCP bounds large scalar answers and oversized failure details", async () => {
  const mcp = createMcpServer(outbound(), {
    extra: [largeScalar, largeFailure],
  });

  await mcp.handle({
    id: 0,
    jsonrpc: "2.0",
    method: "initialize",
    params: { protocolVersion: "2025-06-18" },
  });

  const scalar = await mcp.handle({
    id: 1,
    jsonrpc: "2.0",
    method: "tools/call",
    params: { arguments: {}, name: "large_scalar" },
  });

  const scalarResult = (scalar?.result ?? {}) as {
    structuredContent: { data: { truncated?: boolean } };
  };

  assert.ok(JSON.stringify(scalar).length <= 25_000);
  assert.equal(scalarResult.structuredContent.data.truncated, true);

  const failed = await mcp.handle({
    id: 2,
    jsonrpc: "2.0",
    method: "tools/call",
    params: { arguments: {}, name: "large_failure" },
  });

  const failedResult = (failed?.result ?? {}) as {
    structuredContent: { error: { code: string }; ok: boolean };
  };

  assert.ok(JSON.stringify(failed).length <= 25_000);
  assert.deepEqual(failedResult.structuredContent.error, {
    code: "Invalid",
    message:
      "The answer size limit omitted records; narrow the input or continue with a smaller request.",
  });
  assert.equal(failedResult.structuredContent.ok, false);
});

test("the CLI rejects a time budget that exceeds the timer range", async () => {
  const stderr: string[] = [];

  const code = await run(["mcp", "--time-budget", "2147484"], {
    adapter: memory({}),
    stderr: (text) => stderr.push(text),
    stdout: () => {},
  });

  assert.notEqual(code, 0);
  assert.match(stderr.join("\n"), /--time-budget.*2147483/u);
});

test("direct MCP servers cap finite timers and allow Infinity", async () => {
  const durations: number[] = [];

  const bounded = createMcpServer(outbound(), {
    timeBudgetMs: Number.MAX_VALUE,
    runtime: {
      now: () => 0,
      timer: (milliseconds) => {
        durations.push(milliseconds);

        return () => {};
      },
    },
  });

  await bounded.handle({
    id: 1,
    jsonrpc: "2.0",
    method: "tools/call",
    params: { arguments: {}, name: "campaigns" },
  });

  assert.deepEqual(durations, [2_147_483_647]);

  const unlimited = createMcpServer(outbound(), { timeBudgetMs: Infinity });

  assert.deepEqual(
    await unlimited.handle({
      id: 2,
      jsonrpc: "2.0",
      method: "ping",
    }),
    { id: 2, jsonrpc: "2.0", result: {} }
  );
});
