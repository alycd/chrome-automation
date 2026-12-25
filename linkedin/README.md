# LinkedIn Jobs WebMCP

Job search as tools, no screenshots. Two pieces:

- `linkedin-jobs-webmcp.user.js` (Tampermonkey): registers `linkedin_search_jobs` and `linkedin_get_job` as WebMCP tools
  (`document.modelContext` / `navigator.modelContext`) and long-polls the local bridge. Uses LinkedIn's public guest job endpoints
  from inside your page, so it needs no login and returns small structured JSON.
- `bridge.mjs`: dependency-free stdio MCP server. Claude Code (or any MCP client) spawns it; it relays calls to your browser tab.

## Setup

1. Install the userscript in Tampermonkey and keep one linkedin.com tab open.
2. `claude mcp add linkedin-jobs -- node /absolute/path/to/linkedin/bridge.mjs`
3. Ask Claude: "find remote python jobs posted this week in Canada".

Check the whole chain without a browser: `node test.mjs`.

## Limits

- Parsing is regex on LinkedIn's guest HTML (DOMParser output is emptied by LinkedIn's Trusted Types policy); class renames will break it.
- Guest results: no personalised ranking, ~1000 results max per query, 429s if you hammer it.
- Job text is untrusted third-party content; tools are marked `untrustedContentHint`.
- Port 7391 (`LINKEDIN_BRIDGE_PORT` for the bridge; edit `BRIDGE` in the userscript to match).
