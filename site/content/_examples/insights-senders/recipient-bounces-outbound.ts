// Made-up leads for one tool: 100 at a domain behind a mail gateway that
// rejects most of what is sent to it, 100 at a domain that rarely does, and
// a few at small domains. The tool marks every lead bounced or not.
import { createOutbound } from "outbound-sdk";
import { insights } from "outbound-sdk/insights";
import { memory } from "outbound-sdk/memory";
import type { MemoryLead } from "outbound-sdk/memory";

const leadsAt = (
  domain: string,
  count: number,
  bounced: number
): MemoryLead[] =>
  Array.from({ length: count }, (_, index) => ({
    bounced: index < bounced,
    campaignId: "founders",
    email: `person${index}@${domain}`,
    id: `${domain}-${index}`,
  }));

export const outbound = createOutbound({
  adapter: memory({
    data: {
      campaigns: [{ id: "founders", name: "SaaS founders" }],
      leads: [
        ...leadsAt("shielded.example.com", 100, 80),
        ...leadsAt("plain.example.com", 100, 1),
        ...leadsAt("tiny.example.com", 6, 3),
        {
          campaignId: "founders",
          id: "linkedin-only",
          linkedinUrl: "https://www.linkedin.com/in/example-person",
        },
      ],
    },
    workspaceId: "acme",
  }),
  plugins: [insights()],
});
