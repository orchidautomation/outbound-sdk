import { OutboundError } from "../internal/errors.ts";
import type { OutboundErrorCode } from "../internal/errors.ts";
import { sumMeasured } from "../internal/metrics.ts";
import type { MetricCounts } from "../internal/metrics.ts";
import type { OutboundApi } from "../internal/outbound/api.ts";

interface ClientStatsRow {
  readonly client: string;
  readonly campaigns: number;
  readonly counts: MetricCounts;
}

interface ClientStatsRead {
  readonly clients: readonly ClientStatsRow[];
  readonly requests: number;
}

export interface ClientStatsFailure {
  readonly workspace: string;
  readonly code: OutboundErrorCode;
  readonly message: string;
}

export interface PartialClientStatsRead<Row> {
  readonly clients: Row[];
  readonly failed: readonly ClientStatsFailure[];
  readonly meta: {
    readonly complete: boolean;
    readonly notes: readonly string[];
  };
  /** Requests made by successful members and any failed member's reported requests. */
  readonly requests: number;
}

interface FailedMember {
  readonly failure: ClientStatsFailure;
  readonly requests: number;
  readonly requestCountIsLowerBound: boolean;
}

export const partialClientStats = async <Options extends object>(
  outbound: OutboundApi,
  options: Options,
  readWhole: (
    outbound: OutboundApi,
    options: Options,
    reportRequests?: (requests: number) => void
  ) => Promise<ClientStatsRead>
): Promise<PartialClientStatsRead<ClientStatsRow>> => {
  if (outbound.provider !== "combined") {
    const read = await readWhole(outbound, options);

    return {
      ...read,
      clients: [...read.clients],
      failed: [],
      meta: { complete: true, notes: [] },
    };
  }

  const workspaces = await outbound.workspaces.list();

  const results = await Promise.all(
    workspaces.items.map(async (workspace) => {
      const name = `${workspace.provider}:${workspace.workspaceId}`;
      let knownRequests = 0;

      try {
        return {
          read: await readWhole(
            outbound.workspace(name),
            options,
            (requests) => {
              knownRequests = requests;
            }
          ),
          workspace: name,
        } as const;
      } catch (error) {
        if (!OutboundError.is(error)) {
          throw error;
        }

        return {
          failure: {
            code: error.code,
            message: error.message,
            workspace: name,
          },
          requests: knownRequests + (error.partial?.requests ?? 0),
          requestCountIsLowerBound: error.partial?.requests === undefined,
        } as const;
      }
    })
  );

  const reads: ClientStatsRead[] = [];
  const failedMembers: FailedMember[] = [];

  for (const result of results) {
    if ("read" in result) {
      reads.push(result.read);
    } else {
      failedMembers.push(result);
    }
  }

  const byClient = new Map<string, ClientStatsRow[]>();

  for (const read of reads) {
    for (const client of read.clients) {
      byClient.set(client.client, [
        ...(byClient.get(client.client) ?? []),
        client,
      ]);
    }
  }

  const clients = [...byClient.entries()]
    .map(([client, rows]) => ({
      campaigns: rows.reduce((total, row) => total + row.campaigns, 0),
      client,
      counts: sumMeasured(rows.map((row) => row.counts)),
    }))
    .toSorted((left, right) => left.client.localeCompare(right.client));

  const failed = failedMembers.map(({ failure }) => failure);

  const notes = failed.map(
    ({ code, workspace }) =>
      `${workspace} was left out of the client rollup (${code}).`
  );

  const requestCountIsLowerBound = failedMembers.some(
    ({ requestCountIsLowerBound: isLowerBound }) => isLowerBound
  );

  if (requestCountIsLowerBound) {
    notes.push(
      "The vendor request count is a lower bound because failed workspaces may have made additional requests."
    );
  }

  return {
    clients,
    failed,
    meta: { complete: failed.length === 0, notes },
    requests:
      reads.reduce((total, read) => total + read.requests, 0) +
      failedMembers.reduce((total, member) => total + member.requests, 0),
  };
};
