# MCP server over stdio

Drive: send initialize, tools/list and two tool calls, one line each, and read one JSON-RPC answer per line.

```sh
printf '%s\n' \
  '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"verify","version":"0"}}}' \
  '{"jsonrpc":"2.0","method":"notifications/initialized"}' \
  '{"jsonrpc":"2.0","id":2,"method":"tools/list"}' \
  '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"campaigns","arguments":{}}}' \
  '{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"person","arguments":{}}}' \
  | OUTBOUND_SDK_PROVIDER=memory node $B mcp
```

Expect:

- id 1: `result.instructions` says every tool only reads and names `memory:default`.
- id 2: `result.tools` lists the tools (`campaigns` first). Compare the count with `node $B tools --provider memory`; MCP may offer one fewer.
- id 3: `result.content[0].text` starts `campaigns: complete answer from memory, 0 vendor requests`.

Failure controls:

- id 4: a tool result whose text starts `person failed (Invalid)` and says which input it needs. The server keeps running.
- Calling a tool that does not exist (`"name":"no_such_tool"`) answers a JSON-RPC error, code `-32602`, `Unknown tool`.
