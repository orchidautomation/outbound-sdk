// A card from a merged tool's several checks shows every check (OUT-232).

import assert from "node:assert/strict";
import { test } from "node:test";
import type { TestContext } from "node:test";

import { run } from "../src/cli/index.ts";
import { demoData, memory } from "../src/memory/index.ts";
import { fixtureHandler } from "./helpers/adapter-suite.ts";
import { createClock } from "./helpers/clock.ts";
import { createFetch } from "./helpers/http.ts";
import { suite as instantlySuite } from "./instantly/suite.ts";

const cli = async (...argv: string[]) => {
  const out: string[] = [];

  const code = await run(argv, {
    adapter: memory({
      data: demoData({ now: "2026-10-08T12:00:00.000Z" }),
      workspaceId: "acme",
    }),
    stderr: () => {},
    stdout: (text) => {
      out.push(text);
    },
  });

  return { code, out: out.join("\n") };
};

interface SlackBlocks {
  readonly text: string;
  readonly blocks: readonly { readonly type: string }[];
}

const TWO = JSON.stringify({ checks: ["status", "deliverability"] });

const FIVE = JSON.stringify({
  checks: ["status", "deliverability", "domains", "bounces", "warmup"],
});

const DKIM_ROW = /outreach2@example\.com\s*\| ✓\s*\| ✗/u;

test("--card on two checks draws each check's own card, not the first tool's card over both", async () => {
  const { code, out } = await cli(
    "tool",
    "sender_health",
    "--input",
    TWO,
    "--card"
  );

  assert.equal(code, 0);
  assert.match(out, /^Sender health\n/u);
  assert.match(out, /Senders checked: 2/u);
  assert.match(out, /Deliverability check/u);
  assert.match(out, /DKIM record fails/u);
  assert.match(out, DKIM_ROW);
  assert.doesNotMatch(out, /Nothing had enough data/u);
});

test("--slack-text and --slack show the same checks", async () => {
  const pasted = await cli(
    "tool",
    "sender_health",
    "--input",
    TWO,
    "--slack-text"
  );

  assert.equal(pasted.code, 0);
  assert.match(pasted.out, /\*Deliverability check\*/u);
  assert.match(pasted.out, /DKIM/u);
  assert.doesNotMatch(pasted.out, /Nothing had enough data/u);

  const slack = await cli("tool", "sender_health", "--input", TWO, "--slack");
  const message = JSON.parse(slack.out) as SlackBlocks;
  const text = JSON.stringify(message.blocks);

  assert.equal(slack.code, 0);
  assert.equal(message.blocks[0]?.type, "header");
  assert.match(text, /Sender health/u);
  assert.match(text, /Deliverability check/u);
  assert.match(text, /outreach2@example\.com/u);
});

test("all five sender checks fit one Slack message", async () => {
  const slack = await cli("tool", "sender_health", "--input", FIVE, "--slack");
  const message = JSON.parse(slack.out) as SlackBlocks;
  const text = JSON.stringify(message.blocks);

  assert.equal(slack.code, 0);
  assert.ok(message.blocks.length <= 50, `${message.blocks.length} blocks`);

  for (const title of [
    "Sender health",
    "Deliverability check",
    "Warmup readiness",
    "Domain health",
    "Bounce watch",
  ]) {
    assert.match(text, new RegExp(title, "iu"), title);
  }
});

test("--card on list_hygiene, which runs two checks by default, shows both", async () => {
  const { code, out } = await cli("tool", "list_hygiene", "--card");

  assert.equal(code, 0);
  assert.match(out, /Suppression check/u);
  assert.match(out, /Lead collisions/u);
  assert.match(out, /Leads read: 2/u);
});

test("one check under --card is drawn as before", async () => {
  const { code, out } = await cli(
    "tool",
    "sender_health",
    "--input",
    '{"checks":["deliverability"]}',
    "--card"
  );

  assert.equal(code, 0);
  assert.match(out, /^Deliverability check\n/u);
  assert.match(out, DKIM_ROW);
  assert.doesNotMatch(out, /Sender health/u);
});

const THREE = JSON.stringify({
  checks: ["status", "deliverability", "domains"],
});

// No answer a tool gives makes a card builder throw today, so the throw is put
// under the real builder: making this one DKIM problem inert fails.
const breakDeliverabilityCard = (t: TestContext) => {
  const real = String.prototype.replaceAll;
  let thrown = 0;

  t.mock.method(
    String.prototype,
    "replaceAll",
    function replaceAll(
      this: string,
      ...args: Parameters<typeof real>
    ): string {
      if (this.includes("DKIM record fails")) {
        thrown += 1;
        throw new TypeError("an unexpected data shape");
      }

      return real.apply(this, args);
    }
  );

  return () => thrown;
};

test("a check whose card cannot be drawn says so, and the others still draw", async (t) => {
  const thrown = breakDeliverabilityCard(t);

  const { code, out } = await cli(
    "tool",
    "sender_health",
    "--input",
    THREE,
    "--card"
  );

  assert.equal(thrown(), 1);
  assert.equal(code, 0);
  assert.match(
    out,
    /^Sender health\n\nSender health\n[\s\S]*Senders checked: 2[\s\S]*\nDeliverability check\n\n⚪ Nothing to show: this check's answer couldn't be drawn\.\n[\s\S]*\nDomain health\n[\s\S]*Domains: \d/u
  );
  assert.doesNotMatch(out, /not a tool result/u);

  const slack = await cli("tool", "sender_health", "--input", THREE, "--slack");

  assert.equal(thrown(), 2);
  assert.equal(slack.code, 0);
  assert.match(
    slack.out,
    /Senders checked[\s\S]*Deliverability check[\s\S]*couldn't be drawn[\s\S]*Domain health[\s\S]*High risk/u
  );
});

const cardOfChecks = async (checks: string[] | null, tool = "sender_health") =>
  await cli("tool", tool, "--input", JSON.stringify({ checks }), "--card");

test("a check named twice is drawn once, by its own card", async () => {
  const twice = await cardOfChecks(["domains", "domains"]);
  const once = await cardOfChecks(["domains"]);

  assert.equal(twice.code, 0);
  assert.match(twice.out, /^Domain health\n/u);
  assert.equal(twice.out, once.out);
});

test("checks: null draws the default checks, which are the ones that ran", async () => {
  const { code, out } = await cardOfChecks(null, "list_hygiene");

  assert.equal(code, 0);
  assert.match(out, /Suppression check/u);
  assert.match(out, /Lead collisions/u);
});

test("an empty list of checks is refused, and the card says so", async () => {
  const { code, out } = await cardOfChecks([]);

  assert.equal(code, 1);
  assert.match(out, /Failed: sender_health: checks must be a list of/u);
});

// Instantly's fixtures, so a check can be stopped by the call's request cap.
const onInstantly = async (...argv: string[]) => {
  const http = createFetch(fixtureHandler([instantlySuite]));
  const clock = createClock();
  const out: string[] = [];

  const code = await clock.settle(
    run(argv, {
      adapter: instantlySuite.make(),
      fetch: http.fetch,
      runtime: clock.runtime,
      stderr: () => {},
      stdout: (text) => {
        out.push(text);
      },
    })
  );

  return { code, out: out.join("\n") };
};

test("a check the call's cap stopped has its own section, and the others still draw", async () => {
  const input = JSON.stringify({
    checks: ["status", "deliverability"],
    impact: false,
  });

  const alone = await onInstantly(
    "tool",
    "sender_health",
    "--input",
    '{"checks":["status"],"impact":false}',
    "--compact"
  );

  const cap = (JSON.parse(alone.out) as { meta: { requests: number } }).meta
    .requests;

  assert.ok(cap > 0);

  const { code, out } = await onInstantly(
    "tool",
    "sender_health",
    "--input",
    input,
    "--max-requests",
    String(cap),
    "--card"
  );

  // A stopped check makes the answer incomplete, which exits 3 as the JSON does.
  assert.equal(code, 3);
  assert.match(out, /^Sender health\n/u);
  assert.match(
    out,
    /Deliverability check\n\n🔴 Failed: deliverability was not run: the checks before it spent the call's cap of \d+ requests\./u
  );
  assert.match(out, /Senders checked: \d+/u);
  assert.match(out, /Note: deliverability failed:/u);
});
