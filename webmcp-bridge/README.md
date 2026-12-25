# WebMCP bridge

Lets Tampermonkey userscripts expose tools to Claude Code (or any MCP client) with no screenshots.

- `mcp.mjs`: the stdio MCP server `.mcp.json` launches, one per session. It starts `daemon.mjs` if it isn't running; if it is, it just uses it.
- `daemon.mjs`: one per machine, port 7391 (`WEBMCP_BRIDGE_PORT`). Userscripts long-poll it; every session shares it.
  Logs one line per call (tool, args, result, ms) to `~/.webmcp-bridge.log` (`WEBMCP_BRIDGE_LOG`).

```
Claude session A ─ mcp.mjs ─┐                       ┌─ userscript "linkedin-jobs" (linkedin.com tab)
Claude session B ─ mcp.mjs ─┼─ daemon.mjs :7391 ────┤
                            ┘                       └─ userscript "other" (any site's tab)
```

## Adding another userscript

Copy the `// 2) Local bridge` block at the bottom of `linkedin/linkedin-jobs-webmcp.user.js`, keep `@grant GM_xmlhttpRequest`
and `@connect 127.0.0.1` in the header, give it a unique `CLIENT` name, and define a `tools` array of
`{ name, description, inputSchema, annotations, async execute(args) }`. Tool names must be unique across scripts.
When its tab loads, the script says hello; the daemon merges its tools and every session gets `tools/list_changed`.
No daemon or session restart needed. If your client ignores that notification, the next session picks them up.

## Operations

- Running? `lsof -nP -iTCP:7391 -sTCP:LISTEN` (prints the pid, nothing if stopped). Tools it holds: `curl -s -H 'X-Bridge: 1' 127.0.0.1:7391/tools`
- It exits by itself 10 minutes after the last session closes (`WEBMCP_BRIDGE_IDLE_MIN`); the next session starts it again.
- Watch calls: `tail -f ~/.webmcp-bridge.log`
- After editing `daemon.mjs`, restart it (the next session starts the new one): `kill $(lsof -ti tcp:7391 -sTCP:LISTEN)`
- Tools stay listed after their tab closes; calling one then says no browser is connected.
- Self-check: `node linkedin/test.mjs`
