// Run one named insight or list those this instance offers.

import { toJson } from "../internal/json.ts";
import type { OutboundApi } from "../internal/outbound/api.ts";
import { insightCaps, insightToolCaps } from "./config.ts";
import { drawn, wantsCard } from "./drawn.ts";
import type { Printed } from "./envelope.ts";
import { insightInputOf } from "./inputs.ts";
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
    return drawn({ tool: name }, await asTool.call(insightInput), input);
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
