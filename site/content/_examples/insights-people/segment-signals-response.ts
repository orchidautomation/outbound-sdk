import { outbound } from "./segment-outbound.ts";

const response = await outbound.insights.segmentSignals({
  campaign: "mailtool:acme:segments",
  max_values: 5,
  min_group_size: 3,
});

console.log(JSON.stringify(response, null, 2));
