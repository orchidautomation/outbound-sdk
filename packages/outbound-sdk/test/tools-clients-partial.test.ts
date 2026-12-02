import assert from "node:assert/strict";
import { test } from "node:test";

import { clients } from "../src/clients/index.ts";
import { combine } from "../src/combine/index.ts";
import { createOutbound } from "../src/index.ts";
import { instantly } from "../src/instantly/index.ts";
import { memory } from "../src/memory/index.ts";
import { createTools } from "../src/tools/index.ts";
import type { ToolResult } from "../src/tools/index.ts";
import { createFetch, json } from "./helpers/http.ts";

const call = async (
  outbound: ReturnType<typeof createOutbound>,
  input?: unknown
): Promise<ToolResult> => {
  const tool = createTools(outbound).find(
    (candidate) => candidate.name === "compare_clients"
  );

  assert.ok(tool, "compare_clients is offered");

  return await tool.call(input as never);
};

const data = (result: ToolResult): Record<string, unknown> => {
  assert.equal(result.ok, true, JSON.stringify(result));

  return (result as { data: Record<string, unknown> }).data;
};

test("compare_clients keeps default failure and reports opt-in partial workspaces", async () => {
  const http = createFetch((request) => {
    const path = new URL(request.url).pathname;

    if (path === "/api/v2/campaigns") {
      return json({ items: [{ id: "cmp-1", name: "Campaign", status: 1 }] });
    }

    if (
      path === "/api/v2/custom-tag-mappings" ||
      path === "/api/v2/custom-tags"
    ) {
      return json({ items: [] });
    }

    return json({ message: "account access revoked" }, 401);
  });

  const outbound = createOutbound({
    adapter: combine([
      memory({
        data: {
          campaigns: [{ id: "c1" }],
          stats: [
            {
              campaignId: "c1",
              counts: { replied: 2, sent: 40 },
              date: "2026-10-05",
            },
          ],
        },
        name: "mailtool",
        workspaceId: "acme",
      }),
      instantly({
        apiKey: "inst_key_compare_clients_test",
        workspaceId: "globex",
      }),
    ]),
    fetch: http.fetch,
    plugins: [clients()],
  });

  const defaultResult = await call(outbound);

  assert.equal(defaultResult.ok, false);

  if (defaultResult.ok) {
    throw new Error("expected the default rollup to fail");
  }

  assert.equal(defaultResult.error.code, "Unauthorized");

  const partial = await call(outbound, { partial: true });

  assert.equal(partial.ok, true);
  assert.equal(partial.meta.complete, false);
  assert.equal(partial.meta.requests, 2);
  assert.ok(
    partial.meta.notes.some((note) =>
      /request count is a lower bound/u.test(note)
    )
  );
  assert.deepEqual(data(partial).clients, [
    {
      campaigns: 1,
      client: "acme",
      contacted: null,
      positive: null,
      replied: 2,
      replyRate: 0.05,
      sent: 40,
    },
  ]);
  assert.deepEqual(data(partial).failed, [
    {
      code: "Unauthorized",
      message: "instantly responded 401: account access revoked",
      workspace: "instantly:globex",
    },
  ]);
});
