// `runtime.now` replaces the clock for the whole instance, and a timestamp
// whose calendar day does not exist is refused rather than rolled over.

import assert from "node:assert/strict";
import { test } from "node:test";

import { createOutbound, OutboundError } from "../src/index.ts";
import { insights } from "../src/insights/index.ts";
import { timestamp } from "../src/internal/index.ts";
import { demoData, memory } from "../src/memory/index.ts";
import { createTools } from "../src/tools/index.ts";

const NOW = Date.parse("2031-01-15T12:00:00.000Z");

const instance = () =>
  createOutbound({
    adapter: memory({ data: demoData(), workspaceId: "acme" }),
    plugins: [insights()],
    runtime: { now: () => NOW },
  });

test("tools read today and default date ranges from runtime.now", async () => {
  const outbound = instance();
  const tools = createTools(outbound);
  const trend = tools.find((tool) => tool.name === "campaign_trend");
  assert.ok(trend);

  const result = await trend.call({ campaign: "memory:acme:cmp_founders" });
  assert.ok(result.ok, JSON.stringify(result));
  const data = result.data as { readonly from: string; readonly to: string };
  assert.equal(result.meta.today, "2031-01-15");
  assert.equal(result.meta.computedAt, "2031-01-15T12:00:00.000Z");
  assert.equal(data.to, "2031-01-15");
  assert.equal(data.from, "2030-12-16");
});

test("insights read the runtime clock when no now option is given", async () => {
  const result = await instance().insights.clientReport({});
  assert.equal(result.meta.computedAt, "2031-01-15T12:00:00.000Z");
  assert.deepEqual(result.data.period, {
    from: "2031-01-08",
    to: "2031-01-14",
  });
});

test("a timestamp with a nonexistent calendar day is refused before any read", async () => {
  const outbound = instance();

  await assert.rejects(
    () => outbound.leads.list({ since: "2026-02-30T00:00:00Z" }),
    (error: unknown) =>
      OutboundError.is(error) &&
      error.code === "Invalid" &&
      /real ISO 8601 date/u.test(error.message)
  );

  const valid = await outbound.leads.list({
    since: "2026-03-01T00:00:00+02:00",
  });

  assert.equal(valid.items.length > 0, true);
});

test("timestamp maps a nonexistent ISO day to null and keeps valid dates", () => {
  assert.equal(timestamp("2026-02-30T00:00:00Z"), null);
  assert.equal(timestamp("2026-02-29T00:00:00Z"), null);
  assert.equal(timestamp("2028-02-29T00:00:00Z"), "2028-02-29T00:00:00.000Z");
});
