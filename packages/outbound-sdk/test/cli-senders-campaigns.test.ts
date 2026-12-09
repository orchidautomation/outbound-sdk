import assert from "node:assert/strict";
import { test } from "node:test";

import { run } from "../src/cli/index.ts";
import { demoData, memory } from "../src/memory/index.ts";

const cli = async (...argv: string[]) => {
  const out: string[] = [];
  const err: string[] = [];

  const code = await run(argv, {
    adapter: memory({
      data: demoData({ now: "2026-10-08T12:00:00.000Z" }),
      workspaceId: "acme",
    }),
    stderr: (text) => {
      err.push(text);
    },
    stdout: (text) => {
      out.push(text);
    },
  });

  return {
    code,
    err: err.join("\n"),
    json: () => JSON.parse(out.join("\n")) as never,
    items: () =>
      (JSON.parse(out.join("\n")) as { data: { items: unknown } }).data
        .items as never,
    out: out.join("\n"),
  };
};

test("senders --with-campaigns prints one record per sender with its campaigns by status name", async () => {
  const all = await cli("senders", "--with-campaigns");
  assert.equal(all.code, 0);

  const items = all.items() as {
    address: string;
    campaigns: { campaignName: string; status: string }[];
  }[];

  assert.equal(items[0]?.address, "outreach1@example.com");
  assert.deepEqual(
    items[1]?.campaigns.map((campaign) => [
      campaign.campaignName,
      campaign.status,
    ]),
    [
      ["Q4 SaaS founders", "active"],
      ["Agency owners", "paused"],
    ]
  );

  const two = await cli("senders", "--with-campaigns", "--limit", "2");
  assert.equal((two.items() as unknown[]).length, 2);

  const jsonl = await cli("senders", "--with-campaigns", "--jsonl");
  const lines = jsonl.out.split("\n").filter((line) => line !== "");

  assert.equal(
    (JSON.parse(lines[0] ?? "") as { sender: string }).sender,
    "memory:acme:mbx_1"
  );

  // The answer's envelope is the last line on stderr, as for native --all.
  const trailer = jsonl.err.trimEnd().split("\n").at(-1);

  assert.equal(
    (JSON.parse(trailer ?? "") as { meta: { records: number } }).meta.records,
    lines.length
  );
});

test("senders --with-campaigns refuses --cursor before any request", async () => {
  const refused = await cli("senders", "--with-campaigns", "--cursor", "x");

  assert.equal(refused.code, 1);
  assert.match(refused.err, /Invalid: --cursor cannot be used/u);
  assert.equal(
    (refused.json() as { meta: { requests: number } }).meta.requests,
    0
  );
});
