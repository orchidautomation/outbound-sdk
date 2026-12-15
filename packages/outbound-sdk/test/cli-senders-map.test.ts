// `outbound senders --with-campaigns`: one record per sender with the
// campaigns that use it, through the CLI's own run() on the memory adapter.
// Expected values come from the invented campaigns and senders below.

import assert from "node:assert/strict";
import { test } from "node:test";

import { run } from "../src/cli/index.ts";
import { memory } from "../src/memory/index.ts";

const mapped = async (...argv: string[]) => {
  const out: string[] = [];
  const err: string[] = [];

  const code = await run(argv, {
    adapter: memory({
      data: {
        campaigns: [
          { id: "c1", name: "By address", senderAddresses: ["a@example.com"] },
          {
            id: "c2",
            name: "Paused by tag",
            senderTags: ["Pool"],
            status: "paused",
          },
        ],
        senders: [
          { address: "a@example.com", id: "s1" },
          { address: "b@example.com", id: "s2", tags: ["Pool"] },
          { address: "c@example.com", id: "s3" },
        ],
      },
      workspaceId: "acme",
    }),
    stderr: (text) => {
      err.push(text);
    },
    stdout: (text) => {
      out.push(text);
    },
  });

  return { code, err: err.join("\n"), out: out.join("\n") };
};

test("senders --with-campaigns prints one record per sender, with campaign statuses by name", async () => {
  const { code, out } = await mapped("senders", "--with-campaigns");

  assert.equal(code, 0);

  const { items } = (
    JSON.parse(out) as {
      data: {
        items: {
          address: string;
          campaigns: { campaignName: string; status: string; via: string }[];
        }[];
      };
    }
  ).data;

  assert.deepEqual(
    items.map((sender) => [
      sender.address,
      sender.campaigns.map((each) => [
        each.campaignName,
        each.status,
        each.via,
      ]),
    ]),
    [
      ["a@example.com", [["By address", "active", "sender"]]],
      ["b@example.com", [["Paused by tag", "paused", "tag"]]],
      ["c@example.com", []],
    ]
  );
});

test("senders --with-campaigns --jsonl writes one line per sender", async () => {
  const { code, out } = await mapped("senders", "--with-campaigns", "--jsonl");
  assert.equal(code, 0);

  const lines = out.trim().split("\n");
  assert.equal(lines.length, 3);

  assert.deepEqual(
    lines.map((line) => (JSON.parse(line) as { address: string }).address),
    ["a@example.com", "b@example.com", "c@example.com"]
  );
});

test("senders --with-campaigns refuses --cursor before reading anything", async () => {
  const { code, err, out } = await mapped(
    "senders",
    "--with-campaigns",
    "--cursor",
    "x"
  );

  assert.notEqual(code, 0);
  assert.match(err + out, /--cursor does not apply/u);
  assert.match(out, /"requests": 0/u, "no request was made");
});
