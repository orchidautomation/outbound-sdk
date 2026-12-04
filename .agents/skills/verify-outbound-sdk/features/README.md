# Feature map

Each feature names the code it covers, the file with its drive command, and where its proof stops. `B` is `packages/outbound-sdk/dist/cli/bin.js` after `npm run build`.

| Feature | Source | Drive | Boundary |
| --- | --- | --- | --- |
| CLI reads | `packages/outbound-sdk/src/cli/`, `src/memory/` | [cli-reads.md](cli-reads.md) | Proves the CLI, argument checks and the record envelope on demo data. Not vendor mapping |
| MCP server | `packages/outbound-sdk/src/cli/mcp*.ts`, `src/tools/` | [mcp-stdio.md](mcp-stdio.md) | Proves the stdio protocol, the tool list and tool errors. Not a host's own MCP client |
| Insights | `packages/outbound-sdk/src/insights/` | [insights.md](insights.md) | Proves an insight computes and renders on demo data. Numbers depend on today's date |
| Built package on runtimes | `scripts/build.mjs`, `scripts/smoke-dist.mjs`, `scripts/workers-tests.mjs` | [runtimes.md](runtimes.md) | Proves the package loads on Node 22, Bun and the Workers runtime. Not a consumer's bundler |

Vendor adapters (`src/<vendor>/`) are proved by their fixture tests and, with a key, by `npm run test:live`; see SKILL.md.
