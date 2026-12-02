import { defineConfig } from "outbound-sdk/cli";
import { clients } from "outbound-sdk/clients";
import { demoData, memory } from "outbound-sdk/memory";

// What `outbound mcp --config outbound.config.ts` loads. The CLI puts redact
// in front of these plugins, so it is the outermost layer.
export default defineConfig({
  adapters: [
    memory({ data: demoData(), workspaceId: "acme" }),
    memory({ data: demoData(), workspaceId: "globex" }),
  ],
  plugins: [clients({ rules: [{ campaignTag: "acme", client: "Acme" }] })],
});
