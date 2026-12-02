// The documented Node resolver (OUT-254), run against a fake DNS.

import assert from "node:assert/strict";
import { test } from "node:test";

import { nodeResolveMx } from "../content/_examples/insights-senders/mx-resolver.ts";

const failing = (code: string) =>
  nodeResolveMx(() =>
    Promise.reject(Object.assign(new Error(`queryMx ${code}`), { code }))
  );

test("passes records through, reads ENODATA as no records, and throws other failures", async () => {
  const records = [{ exchange: "aspmx.l.google.com", priority: 1 }];

  assert.deepEqual(
    await nodeResolveMx(() => Promise.resolve(records))("a.example"),
    records
  );
  assert.deepEqual(await failing("ENODATA")("a.example"), []);
  await assert.rejects(failing("ENOTFOUND")("a.example"), /ENOTFOUND/u);
  await assert.rejects(failing("ESERVFAIL")("a.example"), /ESERVFAIL/u);
});
