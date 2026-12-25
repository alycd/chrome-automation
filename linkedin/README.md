# LinkedIn Jobs WebMCP

Job search as tools, no screenshots. Two pieces:

- `linkedin-jobs-webmcp.user.js` (Tampermonkey): registers `linkedin_search_jobs` and `linkedin_get_job` as WebMCP tools
  (`document.modelContext` / `navigator.modelContext`) and long-polls the local bridge. Uses LinkedIn's public guest job endpoints
  from inside your page, so it needs no login and returns small structured JSON.
- `../webmcp-bridge/`: the shared, dependency-free MCP bridge (starts itself, one for all sessions). See its README.

`linkedin_search_people` (title, company, location or exact `geo_id`) uses the signed-in people search, so that tab must be
logged in. Free accounts hit a monthly search cap, after which LinkedIn returns ~3 results a page (`search_limit_reached`).
`linkedin_get_profile` (profile URL or slug) returns headline, location, degree and the full About text. It renders the
profile in a hidden iframe in that tab, so each call is a real profile view and takes a few seconds.
Using your account this way is against LinkedIn's terms: keep volume low.

## Setup

1. Install the userscript in Tampermonkey and keep one linkedin.com tab open.
2. The repo's `.mcp.json` already launches `webmcp-bridge/mcp.mjs`; it starts the shared daemon when needed.
3. Ask Claude: "find remote python jobs posted this week in Canada".

Check the whole chain without a browser: `node test.mjs`.

## Limits

- Parsing is regex on LinkedIn's guest HTML (DOMParser output is emptied by LinkedIn's Trusted Types policy); class renames will break it.
- Guest results: no personalised ranking, ~1000 results max per query, 429s if you hammer it.
- Job text is untrusted third-party content; tools are marked `untrustedContentHint`.
- People search parses hashed-class HTML by text order; `location` is fuzzy (added to keywords), `geo_id` is exact
  (copy it from `geoUrn` in a LinkedIn people search URL, e.g. Vancouver 103366113).
- Profiles render client-side, so `linkedin_get_profile` reads the iframe DOM by section heading (About); Experience and
  other lazy sections are not returned.
- Port 7391 (`WEBMCP_BRIDGE_PORT` for the bridge; edit `BRIDGE` in the userscript to match).
