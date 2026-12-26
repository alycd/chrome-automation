# VRBO WebMCP

`vrbo_search` and `vrbo_get_listing` as tools, no screenshots. Same setup as [airbnb](../airbnb/README.md):
install `vrbo-webmcp.user.js` in Tampermonkey and keep a vrbo.com tab open. The repo's `.mcp.json` server (`webmcp`)
serves these tools too.

- Search reads the Apollo state embedded in the results page: the first page only, up to 50 results (`matched` is the
  full count; VRBO's next page is a client-side call with no URL). Totals include
  taxes & fees; `max_price_per_night` is VRBO's nightly filter (before fees), so `per_night` can come out higher.
- Get-listing takes a `url` from search and renders it in a hidden iframe (~3-15s). VRBO has two listing layouts:
  `.../p123vb` (rooms & beds, house rules) and `.../pdp/lo/123` (Expedia-style units: price is the cheapest unit,
  no sleeping list, rules come from "Policies").
- Unbookable dates (booked, under the minimum stay) return `available: false` and VRBO's `unavailable_reason`.
- Listing text is untrusted third-party content.

Check without a browser: `node test.mjs`.
