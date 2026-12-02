// A morning digest a scheduler runs: the four reads of the daily triage in
// one Slack message. It reads and formats; posting is one fetch to a Slack
// incoming webhook that the caller owns, and the SDK sends nothing itself.
import { createOutbound } from "outbound-sdk";
import { cardFor, digest, toSlackMessage } from "outbound-sdk/cards";
import { insights, insightTools } from "outbound-sdk/insights";
import { demoData, memory } from "outbound-sdk/memory";
import { createTools } from "outbound-sdk/tools";

const outbound = createOutbound({
  // For real data: instantly(), smartlead(), heyreach() or emailbison()
  // from their own entry points, or await fromEnv() from "outbound-sdk/loader".
  adapter: memory({ data: demoData(), workspaceId: "acme" }),
  // The most vendor requests one call may make, so a big workspace fails
  // fast with RateLimited instead of spending the vendor's quota.
  maxRequestsPerCall: 500,
  plugins: [insights()],
});

const tools = [
  ...createTools(outbound, { only: ["sender_health"] }),
  ...insightTools(outbound, {
    only: ["client_report", "dropped_replies", "hot_leads"],
  }),
];

// A tool never throws: a failure is { ok: false, error }, and the digest
// shows it as a section that could not be read.
const sections = await Promise.all(
  tools.map(async (tool) => ({ name: tool.name, result: await tool.call({}) }))
);

// Each answer as a person reads it. A count the vendor does not report is a
// dash, and a capped read says so: check meta.complete before acting on it.
for (const { name, result } of sections) {
  const coverage = result.ok
    ? `complete ${String(result.meta.complete)}`
    : `failed, ${result.error.code}`;

  console.log(`--- ${name}: ${coverage}`);
  console.log(toSlackMessage(cardFor(name, result), { style: "plain" }).text);
}

const card = digest({
  sections,
  subtitle: "acme",
  title: "Outbound this morning",
});

// One message for all four: { text, blocks } for chat.postMessage or a webhook.
const message = toSlackMessage(card);

console.log(`--- digest: "${message.text}", ${message.blocks.length} blocks`);

// To post it: await fetch(webhookUrl, { body: JSON.stringify(message),
// headers: { "content-type": "application/json" }, method: "POST" })
