import { createOutbound } from "outbound-sdk";
import { insights } from "outbound-sdk/insights";
import { memory } from "outbound-sdk/memory";

import { SEGMENTS } from "./segment-data.ts";

export const outbound = createOutbound({
  adapter: memory({ data: SEGMENTS, name: "mailtool", workspaceId: "acme" }),
  plugins: [insights()],
});
