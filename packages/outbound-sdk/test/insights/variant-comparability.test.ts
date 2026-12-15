// variant_test's sender check: whether a step's variants went out through the
// same senders and domains. The in-memory tool is the real adapter; its
// messages are seeded by hand, so each expected share is the fixture's own count.

import assert from "node:assert/strict";
import { test } from "node:test";

import { createOutbound } from "../../src/index.ts";
import { insights } from "../../src/insights/index.ts";
import type { MemoryData, MemoryMessage } from "../../src/memory/index.ts";
import { must, toolWithRows, withRows } from "./copy-helpers.ts";
import type { StepRow } from "./copy-helpers.ts";

/** Step 0 where A clearly beats B: 60 of 1000 against 30 of 1000. */
const ROWS: readonly StepRow[] = [
  {
    campaignId: "c1",
    counts: { replied: 60, sent: 1000 },
    step: 0,
    variant: "A",
  },
  {
    campaignId: "c1",
    counts: { replied: 30, sent: 1000 },
    step: 0,
    variant: "B",
  },
];

/** `count` sends of `variant` from each of the senders, in order. */
const sends = (
  variant: string,
  counts: Readonly<Record<string, number>>
): MemoryMessage[] =>
  Object.entries(counts).flatMap(([sender, count]) =>
    Array.from({ length: count }, (_, index) => ({
      campaignId: "c1",
      direction: "out" as const,
      id: `${variant}-${sender}-${index}`,
      sentAt: "2026-11-01T09:00:00.000Z",
      senderId: sender,
      stepIndex: 0,
      variantKey: variant,
    }))
  );

const dataOf = (messages: readonly MemoryMessage[]): MemoryData => ({
  campaigns: [{ id: "c1" }],
  messages,
});

/** An instance over the seeded messages that counts the message listings it serves. */
const counting = (
  messages: readonly MemoryMessage[],
  options: Parameters<typeof withRows>[2] = {}
) => {
  const base = toolWithRows(dataOf(messages), ROWS, "memory", options);
  let reads = 0;

  const adapter = {
    ...base,
    listMessages: (
      ...args: Parameters<NonNullable<typeof base.listMessages>>
    ) => {
      reads += 1;

      return must(base.listMessages)(...args);
    },
  };

  return {
    outbound: createOutbound({ adapter, plugins: [insights()] }),
    reads: () => reads,
  };
};

const run = async (
  messages: readonly MemoryMessage[],
  input: { readonly max_messages?: number } = {},
  options: Parameters<typeof withRows>[2] = {}
) => {
  const outbound = withRows(dataOf(messages), ROWS, options);

  return await outbound.insights.variantTest({ campaign: "c1", ...input });
};

test("same senders in similar proportions are comparable", async () => {
  const mix = {
    "s1@d1.example": 50,
    "s2@d1.example": 50,
    "s3@d2.example": 50,
    "s4@d2.example": 50,
  };

  const { data } = await run([...sends("A", mix), ...sends("B", mix)]);
  const [step] = data.steps;

  assert.equal(step?.comparability, "comparable");
  assert.deepEqual(step?.comparabilityReasons, []);
  assert.equal(step?.verdict, "winner");
  assert.match(step?.reason ?? "", /beats every other variant/u);
  assert.equal(data.totals.winnersInDoubt, 0);

  const mixA = must(step?.variants[0]?.senderMix);
  assert.equal(mixA.sendsRead, 200);
  assert.equal(mixA.senderCount, 4);
  assert.deepEqual(
    mixA.domains.map((each) => [each.key, each.share]),
    [
      ["d1.example", 0.5],
      ["d2.example", 0.5],
    ]
  );
  assert.deepEqual(data.senderSample, {
    complete: true,
    messagesRead: 400,
    oldestSentAt: "2026-11-01T09:00:00.000Z",
    sendsMatched: 400,
  });
});

test("a gap under 20 points stays comparable", async () => {
  const { data } = await run([
    ...sends("A", { "s1@d1.example": 60, "s2@d2.example": 40 }),
    ...sends("B", { "s1@d1.example": 45, "s2@d2.example": 55 }),
  ]);

  assert.equal(data.steps[0]?.comparability, "comparable");
});

test("one variant mostly through one domain is spillover, and no longer a clear winner", async () => {
  const { data } = await run([
    ...sends("A", { "s1@d1.example": 82, "s2@d2.example": 18 }),
    ...sends("B", { "s1@d1.example": 31, "s2@d2.example": 69 }),
  ]);

  const step = must(data.steps[0]);
  const reasons = step.comparabilityReasons.join(" ");

  assert.equal(step.comparability, "spillover");
  assert.equal(step.verdict, "winner");
  assert.match(reasons, /d1\.example/u);
  assert.match(reasons, /82%/u);
  assert.match(reasons, /31%/u);
  assert.doesNotMatch(step.reason, /beats every other variant/u);
  assert.match(step.reason, /not a clear winner/u);
  assert.match(
    step.reason,
    /82% of A's sends went through d1\.example against 31%/u
  );
  assert.equal(data.totals.winners, 1);
  assert.equal(data.totals.winnersInDoubt, 1);
  assert.match(data.finding, /uneven senders/u);
  assert.match(data.finding, /not a clear winner/u);
});

test("variants on disjoint domains are not_comparable", async () => {
  const { data } = await run([
    ...sends("A", { "s1@d1.example": 50 }),
    ...sends("B", { "s2@d2.example": 50 }),
  ]);

  const step = must(data.steps[0]);

  assert.equal(step.comparability, "not_comparable");
  assert.match(
    step.comparabilityReasons.join(" "),
    /share 0% of their sending domains/u
  );
  assert.equal(data.totals.winnersInDoubt, 1);
});

test("a tool that does not name the sender per message gives null, with no message request", async () => {
  const mix = { "s1@d1.example": 50 };
  const messages = [...sends("A", mix), ...sends("B", mix)];

  const { outbound, reads } = counting(messages, {
    fields: { message: { variantKey: false } },
  });

  const { data, meta } = await outbound.insights.variantTest({
    campaign: "c1",
  });

  const step = must(data.steps[0]);

  assert.equal(step.comparability, null);
  assert.match(step.comparabilityReasons.join(" "), /variantKey/u);
  assert.equal(data.senderSample, null);
  assert.equal(reads(), 0);
  assert.ok(meta.notes.some((note) => /variantKey/u.test(note)));
  assert.match(step.reason, /beats every other variant/u);
  assert.equal(data.totals.winnersInDoubt, 0);
});

test("messages that name no variant give null, naming the sends matched", async () => {
  const { data } = await run(
    sends("A", { "s1@d1.example": 40 }).map(
      ({ variantKey: _, ...rest }) => rest
    )
  );

  const step = must(data.steps[0]);

  assert.equal(step.comparability, null);
  assert.match(step.comparabilityReasons.join(" "), /0 sends matched/u);
  assert.equal(data.senderSample?.sendsMatched, 0);
});

test("under 30 sampled sends gives null, naming the variant and its count", async () => {
  const { data } = await run([
    ...sends("A", { "s1@d1.example": 100 }),
    ...sends("B", { "s1@d1.example": 12 }),
  ]);

  const step = must(data.steps[0]);

  assert.equal(step.comparability, null);
  assert.match(
    step.comparabilityReasons.join(" "),
    /Variant B has 12 sampled sends/u
  );
  assert.match(step.comparabilityReasons.join(" "), /max_messages/u);
});

test("a capped sample marks the answer incomplete and names max_messages", async () => {
  const mix = { "s1@d1.example": 150 };

  const { data, meta } = await run(
    [...sends("A", mix), ...sends("B", mix)],
    { max_messages: 100 },
    { pageSize: 50 }
  );

  assert.equal(meta.complete, false);
  assert.ok(meta.notes.some((note) => /max_messages/u.test(note)));
  assert.equal(data.senderSample?.complete, false);
  assert.equal(data.senderSample?.messagesRead, 100);
});

test("max_messages 0 skips the read", async () => {
  const mix = { "s1@d1.example": 50 };

  const { outbound, reads } = counting([
    ...sends("A", mix),
    ...sends("B", mix),
  ]);

  const { data } = await outbound.insights.variantTest({
    campaign: "c1",
    max_messages: 0,
  });

  assert.equal(data.steps[0]?.comparability, null);
  assert.match(
    data.steps[0]?.comparabilityReasons.join(" ") ?? "",
    /not checked/u
  );
  assert.equal(data.senderSample, null);
  assert.equal(reads(), 0);
});

test("a big balanced pool does not flag noise", async () => {
  // A fixed-seed generator: the same draw every run.
  let seed = 12_345;

  const next = (): number => {
    seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;

    return seed / 2_147_483_648;
  };

  const draw = (variant: string): MemoryMessage[] =>
    Array.from({ length: 150 }, (_, index) => {
      const sender = Math.floor(next() * 20);

      return {
        campaignId: "c1",
        direction: "out" as const,
        id: `${variant}-${index}`,
        sentAt: "2026-11-01T09:00:00.000Z",
        senderId: `s${sender}@d${sender % 5}.example`,
        stepIndex: 0,
        variantKey: variant,
      };
    });

  const { data } = await run([...draw("A"), ...draw("B")]);

  assert.equal(data.steps[0]?.comparability, "comparable");
});
