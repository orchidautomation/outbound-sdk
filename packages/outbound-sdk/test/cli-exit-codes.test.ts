import assert from "node:assert/strict";
import { test } from "node:test";

import { run } from "../src/cli/index.ts";
import { demoData, memory } from "../src/memory/index.ts";
import { providers } from "../src/providers/index.ts";

const adapter = () =>
  memory({
    data: demoData({ now: "2026-10-08T12:00:00.000Z" }),
    workspaceId: "acme",
  });

const cli = async (...argv: string[]) => {
  const out: string[] = [];
  const err: string[] = [];

  const code = await run(argv, {
    adapter: adapter(),
    stderr: (text) => err.push(text),
    stdout: (text) => out.push(text),
  });

  return {
    code,
    err: err.join("\n"),
    json: () => JSON.parse(out.join("\n")) as never,
    data: () => (JSON.parse(out.join("\n")) as { data: unknown }).data as never,
    out: out.join("\n"),
  };
};

test("campaign search is incomplete and exits 3 when its limit cuts matches", async () => {
  const result = await cli("campaigns", "--search", "a", "--limit", "1");

  const envelope = result.json() as {
    data: { items: unknown[] };
    meta: { complete: boolean; notes: string[] };
  };

  assert.equal(result.code, 3);
  assert.equal(envelope.data.items.length, 1);
  assert.equal(envelope.meta.complete, false);
  assert.match(envelope.meta.notes[0] ?? "", /Stopped at 1 campaign of 2/u);
  assert.match(result.err, /Stopped at 1 campaign of 2/u);

  const whole = await cli("campaigns", "--search", "not-a-campaign");
  assert.equal(whole.code, 0);
  assert.equal(
    (whole.json() as { meta: { complete: boolean } }).meta.complete,
    true
  );
});

test("incomplete insights exit 3 and fail-on-findings exits 4 only for findings", async () => {
  const partial = await cli(
    "insight",
    "domain_health",
    "--input",
    '{"max_senders":1}'
  );

  assert.equal(partial.code, 3);
  assert.equal(
    (partial.json() as { meta: { complete: boolean } }).meta.complete,
    false
  );

  const complete = await cli(
    "insight",
    "domain_health",
    "--input",
    '{"max_senders":10}'
  );

  assert.equal(complete.code, 0);
  assert.equal(
    (complete.json() as { meta: { complete: boolean } }).meta.complete,
    true
  );

  const bounce = await cli(
    "insight",
    "bounce_watch",
    "--input",
    '{"max_bounce_rate":0.001,"min_sent":1}',
    "--fail-on-findings"
  );

  assert.equal(bounce.code, 4);
  assert.ok(
    (bounce.data() as { over: unknown[] }).over.length > 0,
    "the positive control has a bounce finding"
  );

  const diagnosis = await cli(
    "insight",
    "campaign_diagnosis",
    "--input",
    '{"campaign":"cmp_founders"}',
    "--fail-on-findings"
  );

  assert.equal(diagnosis.code, 4);
  assert.ok(
    (diagnosis.data() as { findings: unknown[] }).findings.length > 0,
    "the positive control has structured findings"
  );

  const noBounce = await cli(
    "insight",
    "bounce_watch",
    "--input",
    '{"max_bounce_rate":1,"min_sent":1}',
    "--fail-on-findings"
  );

  assert.equal(noBounce.code, 0);

  const droppedOutput: string[] = [];
  const now = Date.now();

  const dropped = await run(
    [
      "insight",
      "dropped_replies",
      "--input",
      '{"older_than_hours":1}',
      "--fail-on-findings",
      "--compact",
    ],
    {
      adapter: memory({
        data: {
          campaigns: [{ id: "c1", name: "Campaign" }],
          leads: [{ campaignId: "c1", email: "person@example.com", id: "l1" }],
          messages: [
            {
              campaignId: "c1",
              category: "positive",
              direction: "in",
              id: "m1",
              leadId: "l1",
              sentAt: new Date(now - 24 * 60 * 60 * 1000).toISOString(),
              threadId: "t1",
            },
          ],
        },
        workspaceId: "acme",
      }),
      runtime: { now: () => now },
      stderr: () => {},
      stdout: (text) => droppedOutput.push(text),
    }
  );

  assert.equal(dropped, 4);
  assert.ok(
    (JSON.parse(droppedOutput.join("")) as { data: { dropped: unknown[] } })
      .data.dropped.length > 0,
    "the positive control has a dropped reply"
  );

  const failed = await cli("insight", "step_funnel", "--fail-on-findings");

  assert.equal(failed.code, 1, "errors keep their existing exit code");
});

test("failed card and Slack renderers retain the failure exit and stderr reason", async () => {
  for (const flag of ["--card", "--slack-text", "--slack"]) {
    const result = await cli("insight", "step_funnel", flag);

    assert.equal(result.code, 1, flag);
    assert.match(result.out, /Failed/u, flag);
    assert.match(result.err, /^Invalid:.*campaign.*required$/u, flag);
  }

  const tool = await cli("tool", "copy_review", "--input", "{}", "--card");

  assert.equal(tool.code, 1);
  assert.match(tool.out, /Failed/u);
  assert.match(tool.err, /^Invalid:/u);
});

test("person rejects a limit above its 50-campaign maximum by naming the flag", async () => {
  const result = await cli("person", "person1@example.com", "--limit", "51");

  assert.equal(result.code, 1);
  assert.match(result.err, /--limit/u);
  assert.doesNotMatch(result.err, /max_campaigns/u);
});

test("providers exits 0 with no key and no adapter", async () => {
  const names = providers.flatMap((provider) =>
    provider.envVars.map((variable) => variable.name)
  );

  const saved = new Map(
    [...names, "OUTBOUND_SDK_PROVIDER"].map(
      (name) => [name, process.env[name]] as const
    )
  );

  for (const name of saved.keys()) {
    Reflect.deleteProperty(process.env, name);
  }

  try {
    for (const selected of [undefined, "nope"]) {
      if (selected !== undefined) {
        process.env.OUTBOUND_SDK_PROVIDER = selected;
      }

      const out: string[] = [];

      // No `adapter`: the command must not need one.
      const code = await run(["providers"], {
        stderr: () => {},
        stdout: (text) => {
          out.push(text);
        },
      });

      const answer = JSON.parse(out.join("\n")) as {
        data: { items: unknown[] };
        meta: { requests: number };
        ok: boolean;
      };

      assert.equal(code, 0);
      assert.equal(answer.ok, true);
      assert.equal(answer.data.items.length, providers.length);
      assert.equal(answer.meta.requests, 0);
    }
  } finally {
    for (const [name, value] of saved) {
      if (value === undefined) {
        Reflect.deleteProperty(process.env, name);
      } else {
        process.env[name] = value;
      }
    }
  }
});
