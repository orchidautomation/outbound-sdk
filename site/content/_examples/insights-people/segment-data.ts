// Made-up data: one campaign of ten leads, with the fields an agency
// segments by. Industry is on eight, seats on two, and the opener is unique
// to each lead. Four leads came from one list, six from another.
import type { MemoryData, MemoryLead } from "outbound-sdk/memory";

const SENT = "2026-11-01T09:00:00.000Z";

const lead = (n: number, rest: Partial<MemoryLead>): MemoryLead => ({
  campaignId: "segments",
  email: `lead${n}@example.com`,
  id: `lead_${n}`,
  listIds: [n <= 6 ? "founders" : "agencies"],
  website: n <= 6 ? "https://www.northwind.example.com" : "acme.example.com",
  ...rest,
  custom: { opener: `Note ${n}`, ...rest.custom },
  engagement: { lastContactedAt: SENT, ...rest.engagement },
});

export const SEGMENTS: MemoryData = {
  campaigns: [{ id: "segments", name: "Segments", status: "active" }],
  leads: [
    lead(1, {
      custom: { industry: "SaaS", seats: "40" },
      engagement: { replies: 1 },
      interest: "Interested",
    }),
    lead(2, {
      custom: { industry: "SaaS", seats: "12" },
      engagement: { replies: 1 },
      interest: "Wrong Person",
    }),
    lead(3, { custom: { industry: "SaaS" } }),
    lead(4, {
      custom: { industry: "SaaS" },
      engagement: { replies: 1 },
      interest: "Out of Office",
    }),
    lead(5, { custom: { industry: "saas" } }),
    lead(6, { custom: { industry: "Retail" } }),
    lead(7, { custom: { industry: "Retail" }, engagement: { replies: 1 } }),
    lead(8, { custom: { industry: "Retail" } }),
    lead(9, {}),
    lead(10, {}),
  ],
  lists: [
    { id: "founders", name: "Founders" },
    { id: "agencies", name: "Agencies" },
  ],
  messages: [
    {
      campaignId: "segments",
      direction: "in",
      id: "reply_4",
      isAuto: true,
      leadId: "lead_4",
      sentAt: "2026-11-05T10:00:00.000Z",
    },
    {
      campaignId: "segments",
      direction: "in",
      id: "reply_7",
      leftCompany: true,
      leadId: "lead_7",
      sentAt: "2026-11-05T11:00:00.000Z",
    },
  ],
};
