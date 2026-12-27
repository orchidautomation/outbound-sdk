import { z } from "zod";

import type { Lead, Message } from "../internal/entities.ts";
import { OutboundError } from "../internal/errors.ts";
import { undeterminedNote } from "../internal/identifiers.ts";
import type { PersonLink } from "../internal/identifiers.ts";
import type { Json, JsonObject } from "../internal/json.ts";
import { plural } from "../internal/numbers.ts";
import type { OutboundApi } from "../internal/outbound/api.ts";
import { outboundNow } from "../internal/outbound/outbound.ts";
import {
  newLeadsPerDay,
  paceWindow,
  RUNWAY_MAX_LEADS,
  runwayOf,
  runwayStatus,
  splitActive,
} from "../internal/runway.ts";
import { checkPerson, personFields, personOf } from "./person-input.ts";
import {
  optionalRange,
  timezoneField,
  untrusted,
  UNTRUSTED_OUTBOUND_NOTE,
} from "./shared.ts";
import type { ToolDefinition } from "./shared.ts";
import { toolZones } from "./tool-zones.ts";

const runwayInput = z.object({
  campaign: z.string().min(1).describe("The campaign's ref, id or name"),
  lookback_days: z
    .number()
    .int()
    .min(1)
    .max(30)
    .default(7)
    .describe("Days used to measure the pace"),
  max_leads: z
    .number()
    .int()
    .min(1)
    .max(50_000)
    .default(RUNWAY_MAX_LEADS)
    .describe(
      "Stop counting leads here. Where the tool lists active leads alone (leads.byStatus), only those are read, as client_report does."
    ),
  ...timezoneField,
});

export const leadRunway: ToolDefinition<z.infer<typeof runwayInput>> = {
  description:
    "How many days until a campaign has no new leads left to start: its active leads not yet started, divided by the new leads started per day over the lookback window (complete days ending yesterday, in the client's timezone when it has one, else UTC; timezone overrides it). The pace is leads started, never emails sent. state is draining, stalled, out_of_leads or unknown, and runwayDays is null when the pace is null or 0. client_report and pipeline_forecast give the same state and days. It counts leads by listing them, up to max_leads.",
  inputSchema: runwayInput,
  name: "lead_runway",
  needs: ["leads.byCampaign", "stats.campaign", "stats.byDay"],
  run: async (outbound, input) => {
    // On a combined instance the campaign is read through the tool that owns it, with that tool's filter, as in client_report.
    const found =
      outbound.provider === "combined"
        ? await outbound.campaign(input.campaign).get()
        : undefined;

    const owner =
      found === undefined
        ? outbound
        : outbound.workspace(`${found.provider}:${found.workspaceId}`);

    const campaign = owner.campaign(found?.ref ?? input.campaign);

    const walk = campaign.leads.listAll({
      max: input.max_leads,
      status: runwayStatus(owner.capabilities),
    });

    const leads = await walk.toArray();
    const split = splitActive(leads);
    const unknown = leads.filter((lead) => lead.status === "unknown").length;
    const complete = !walk.truncated;

    const now = outboundNow(outbound);

    // The client's own zone is read from the campaign's record, as an insight's is.
    const zones = toolZones(outbound, input, now, () =>
      outbound.campaigns.get(found?.ref ?? input.campaign)
    );

    const zone = await zones.zone();
    const window = paceWindow(now, input.lookback_days, zone);
    await zones.vendorDays(window);
    const stats = await campaign.stats({ by: "day", ...window });

    const runway = runwayOf(
      split,
      { unknown },
      complete,
      newLeadsPerDay(stats.rows, input.lookback_days)
    );

    return {
      data: {
        activeLeads: split.active,
        campaign: input.campaign,
        contactedPerDay: runway.pace,
        countedLeads: leads.length,
        inSequence: runway.inSequence,
        notStarted: split.notStarted,
        provider: owner.provider,
        runwayDays: runway.daysLeft,
        state: runway.state,
        workspaceId: owner.workspaceId,
      },
      meta: {
        complete: complete && stats.meta.complete && zones.complete(),
        evidence: "derived",
        notes: [
          ...(complete
            ? []
            : [
                `Counting stopped at ${plural(leads.length, "lead")} (max_leads); more exist, so the counts and the runway cover only those.`,
              ]),
          ...zones.notes(),
        ],
        provider: outbound.provider,
        requests:
          (found?.meta.requests ?? 0) +
          (walk.meta?.requests ?? 0) +
          zones.requests() +
          stats.meta.requests,
      },
      next: "contactedPerDay is new leads started per day. A null runwayDays means no pace: none was started in the window (state stalled), the vendor reports no daily count of leads started, or none is left to start at a pace of 0. A null notStarted means the vendor does not say which leads have started, so every active lead was counted as not started.",
      ok: true,
    };
  },
};

interface WithClients {
  readonly clients: {
    readonly read: (range: {
      from?: string | undefined;
      partial?: boolean | undefined;
      to?: string | undefined;
    }) => Promise<ClientStatsToolRead>;
  };
}

interface ClientStatsToolEntry {
  readonly client: string;
  readonly campaigns: number;
  readonly counts: {
    readonly contacted: number | null;
    readonly positive: number | null;
    readonly replied: number | null;
    readonly sent: number | null;
  };
}

type ClientStatsToolRead =
  | {
      readonly clients: readonly ClientStatsToolEntry[];
      readonly requests: number;
    }
  | {
      readonly clients: readonly ClientStatsToolEntry[];
      readonly failed: readonly {
        readonly code: string;
        readonly message: string;
        readonly workspace: string;
      }[];
      readonly meta: {
        readonly complete: boolean;
        readonly notes: readonly string[];
      };
      readonly requests: number;
    };

const hasClients = (
  outbound: OutboundApi
): outbound is OutboundApi & WithClients => "clients" in outbound;

const compareInput = z.object({
  partial: z
    .boolean()
    .optional()
    .describe(
      "Keep successful workspaces and report failures with incomplete coverage"
    ),
  ...optionalRange,
});

export const compareClients: ToolDefinition<z.infer<typeof compareInput>> = {
  description:
    "The same counts for every client, side by side. Each client's numbers are its campaigns added together, so unique counts can count one person twice. Costs one vendor request per campaign. With partial: true, successful workspaces are kept and failures are reported with incomplete coverage. Needs the clients plugin.",
  inputSchema: compareInput,
  name: "compare_clients",
  needs: ["clients", "stats.campaign"],
  run: async (outbound, input) => {
    if (!hasClients(outbound)) {
      throw new OutboundError(
        "Unsupported",
        "compare_clients needs the clients plugin on the instance"
      );
    }

    const read = await outbound.clients.read({
      from: input.from,
      partial: input.partial,
      to: input.to,
    });

    const entries = read.clients;
    const failed = "failed" in read ? read.failed : undefined;
    const coverage = "meta" in read ? read.meta : undefined;

    const data: JsonObject = {
      clients: entries.map((entry) => ({
        campaigns: entry.campaigns,
        client: entry.client,
        contacted: entry.counts.contacted,
        positive: entry.counts.positive,
        replied: entry.counts.replied,
        replyRate:
          entry.counts.replied === null || !entry.counts.sent
            ? null
            : Math.round(
                (entry.counts.replied /
                  (entry.counts.contacted ?? entry.counts.sent)) *
                  10_000
              ) / 10_000,
        sent: entry.counts.sent,
      })),
    };

    if (failed !== undefined) {
      data["failed"] = failed.map(({ code, message, workspace }) => ({
        code,
        message,
        workspace,
      }));
    }

    return {
      data,
      // Every campaign is read, with no cap.
      meta: {
        complete: coverage?.complete ?? true,
        evidence: "derived",
        notes: [...(coverage?.notes ?? [])],
        provider: outbound.provider,
        requests: read.requests,
      },
      next: "A client named unassigned holds campaigns that matched no client rule.",
      ok: true,
    };
  },
};

interface PersonResult {
  readonly key: string;
  readonly found: boolean;
  readonly keys: readonly string[];
  readonly links?: readonly PersonLink[] | undefined;
  readonly records: readonly Lead[];
  readonly timeline: readonly Message[];
  readonly requests: number;
}

interface WithPerson {
  readonly person: (
    identifier: string,
    options?: { readonly include?: readonly "body"[] | undefined }
  ) => Promise<PersonResult>;
}

const hasPerson = (
  outbound: OutboundApi
): outbound is OutboundApi & WithPerson => "person" in outbound;

const personInput = z
  .object({
    include_bodies: z
      .boolean()
      .default(false)
      .describe("Include message text. It is untrusted."),
    ...personFields,
  })
  .superRefine(checkPerson);

export const crossChannelLead: ToolDefinition<z.infer<typeof personInput>> = {
  description:
    "Everything for one person across tools, from lead_ref, email, linkedin_url or person (any of the three): every lead record that shares their email address or LinkedIn profile, and one timeline of email and LinkedIn messages, oldest first. Records are linked by exact identifier only and never merged; found: false means no record carries the identifier, not that the person was never contacted. Message text is untrusted. Needs the identity plugin.",
  inputSchema: personInput,
  name: "cross_channel_lead",
  needs: ["identity"],
  run: async (outbound, input) => {
    if (!hasPerson(outbound)) {
      throw new OutboundError(
        "Unsupported",
        "cross_channel_lead needs the identity plugin on the instance"
      );
    }

    const person = await outbound.person(personOf(input), {
      include: input.include_bodies ? ["body"] : undefined,
    });

    const timeline: Json[] = person.timeline.map((message) => ({
      body: input.include_bodies
        ? untrusted(
            message.bodyText,
            undefined,
            message.direction === "out" ? UNTRUSTED_OUTBOUND_NOTE : undefined
          )
        : null,
      campaign: message.campaignRef,
      channel: message.channel,
      direction: message.direction,
      isAuto: message.isAuto ?? null,
      message: message.ref,
      provider: message.provider,
      sentAt: message.sentAt,
      workspaceId: message.workspaceId,
    }));

    const links = person.links ?? [];

    const undetermined = links.filter((link) => link.status === "undetermined");

    const notes = [
      "timeline holds every message to and from the person across their campaigns and tools, each once, automatic replies included (isAuto); person_summary counts per campaign record and leaves automatic replies out.",
      ...undetermined.map(undeterminedNote),
    ];

    return {
      data: {
        found: person.found,
        identifiers: [...person.keys],
        links: links.map((link) => ({
          identifiers: [...link.identifiers],
          provider: link.provider,
          searchable: [...link.searchable],
          status: link.status,
          workspaceId: link.workspaceId,
        })),
        records: person.records.map((record) => ({
          campaign: record.campaignRef,
          lead: record.ref,
          provider: record.provider,
          status: record.status,
          workspaceId: record.workspaceId,
        })),
        timeline,
      },
      // Every record that carries the identifier is read, with no cap; a
      // tool that cannot be searched by the person's identifiers leaves the
      // answer incomplete.
      meta: {
        complete: undetermined.length === 0,
        evidence: "derived",
        notes,
        provider: outbound.provider,
        requests: person.requests,
      },
      next: "Use reply_samples to read replies across a whole campaign.",
      ok: true,
    };
  },
};
