import { createOutbound } from "outbound-sdk";
import { insights } from "outbound-sdk/insights";
import { memory } from "outbound-sdk/memory";
import type { MemoryMessage, MemoryStats } from "outbound-sdk/memory";

// Step 0 has two variants, and variant A has the higher reply rate (60 of
// 1,000 against 30 of 1,000). Both went out in the same 100-send sample, but
// A mostly through one domain.
const stats = (variantKey: string, replied: number): MemoryStats => ({
  campaignId: "founders",
  counts: { replied, sent: 1000 },
  date: "2026-11-13",
  stepIndex: 0,
  variantKey,
});

/** `count` sends of a variant through one sending address. */
const sends = (
  variantKey: string,
  senderId: string,
  count: number
): MemoryMessage[] =>
  Array.from({ length: count }, (_, index) => ({
    campaignId: "founders",
    direction: "out" as const,
    id: `${variantKey}-${senderId}-${index}`,
    senderId,
    sentAt: "2026-11-10T09:00:00.000Z",
    stepIndex: 0,
    variantKey,
  }));

const outbound = createOutbound({
  adapter: memory({
    data: {
      campaigns: [{ id: "founders" }],
      messages: [
        ...sends("A", "ana@d1.example", 82),
        ...sends("A", "bo@d2.example", 18),
        ...sends("B", "ana@d1.example", 31),
        ...sends("B", "bo@d2.example", 69),
      ],
      stats: [stats("A", 60), stats("B", 30)],
    },
    workspaceId: "acme",
  }),
  plugins: [insights()],
});

const { data } = await outbound.insights.variantTest({
  campaign: "memory:acme:founders",
});

const [step] = data.steps;

console.log(`verdict: ${step?.verdict}, comparability: ${step?.comparability}`);

console.log(`reasons: ${step?.comparabilityReasons.join(" ")}`);

console.log(`reason: ${step?.reason}`);

console.log("winners in doubt:", data.totals.winnersInDoubt);

console.log(`finding: ${data.finding}`);
