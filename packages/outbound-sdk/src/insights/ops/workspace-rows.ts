// The vendor's own workspace totals for period_comparison's two periods.

import type { MetricCounts } from "../../internal/metrics.ts";
import type { InsightContext } from "../define.ts";
import { lastDays } from "./shared.ts";

export interface WorkspaceRows {
  readonly current: readonly MetricCounts[];
  readonly previous: readonly MetricCounts[];
}

export const readWorkspace = async (
  context: InsightContext,
  days: number
): Promise<WorkspaceRows | null> => {
  const { outbound } = context;

  if (outbound.capabilities["stats.workspace"] === false) {
    return null;
  }

  const zone = await context.zone();

  return {
    current: context.rows(
      await outbound.stats(lastDays(context.now, days, 0, zone))
    ),
    previous: context.rows(
      await outbound.stats(lastDays(context.now, days, 1, zone))
    ),
  };
};
