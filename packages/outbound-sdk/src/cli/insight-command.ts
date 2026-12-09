// Run one named insight or list those this instance offers.

import { OutboundError } from "../internal/errors.ts";
import { field, toJson } from "../internal/json.ts";
import type { OutboundApi } from "../internal/outbound/api.ts";
import { insightCaps, insightToolCaps } from "./config.ts";
import { drawn, wantsCard } from "./drawn.ts";
import { Answer, coverageOf } from "./envelope.ts";
import type { Printed } from "./envelope.ts";
import { count, insightInputOf, text } from "./inputs.ts";
import type { CommandInput } from "./inputs.ts";
import { listedInsights, offeredTools, refuseLeftOut } from "./offered.ts";

const asJson = toJson;

/** Lists the available insights, or runs the one the first argument names. */
export const runInsight = async (
  outbound: OutboundApi,
  input: CommandInput
): Promise<Printed> => {
  // Loaded on demand, so the other commands do not pay for the insights.
  const { insightTools } = await import("../insights/index.ts");
  const { runPlaced } = await import("../insights/tools.ts");

  const offered = await offeredTools(outbound, input.flags);
  const [name] = input.positionals;

  if (name === undefined) {
    return await listedInsights(offered);
  }

  refuseLeftOut(outbound, offered, name);

  const insightInput = insightInputOf(input);

  const [asTool] = wantsCard(input)
    ? insightTools(outbound, {
        ...insightToolCaps(input.flags, false),
        members: offered.members,
        only: [name],
      })
    : [];

  if (asTool !== undefined) {
    return drawn(name, await asTool.call(insightInput), input);
  }

  return asJson(
    await runPlaced(
      outbound,
      name,
      insightInput,
      offered.members,
      insightCaps(input.flags, false)
    )
  );
};

/**
 * `senders --with-campaigns`: the `sender_campaigns` insight, one record per
 * sender. The map is read from the campaign side, so it has no cursor.
 */
export const sendersWithCampaigns = async (
  outbound: OutboundApi,
  input: CommandInput
): Promise<Printed> => {
  if (text(input, "cursor") !== undefined) {
    throw new OutboundError(
      "Invalid",
      "--cursor cannot be used with --with-campaigns: the senders are mapped to their campaigns in one read, not paged"
    );
  }

  const { runPlaced } = await import("../insights/tools.ts");
  const offered = await offeredTools(outbound, input.flags);
  const limit = text(input, "limit");

  const result = await runPlaced(
    outbound,
    "sender_campaigns",
    limit === undefined ? {} : { max_senders: count(input, "limit", 1000) },
    offered.members,
    insightCaps(input.flags, false)
  );

  const data = asJson(result);
  const senders = field(result.data, "senders");

  // Senders a campaign's own listing added beyond the ones read are cut: the
  // limit counts senders.
  const shown =
    Array.isArray(senders) && limit !== undefined
      ? senders.slice(0, count(input, "limit", 1000))
      : senders;

  return new Answer(shown ?? [], coverageOf(data), true);
};
