# Airbnb WebMCP

`airbnb_search` and `airbnb_get_listing` as tools, no screenshots. Same setup as [linkedin](../linkedin/README.md):
install `airbnb-webmcp.user.js` in Tampermonkey and keep an airbnb.ca or airbnb.com tab open. The repo's `.mcp.json`
server (`webmcp`) serves these tools too.

- Search reads the JSON embedded in the results page. `max_price_per_night` is Airbnb's filter; `per_night` in results
  is total / nights and can come out higher (taxes).
- Get-listing renders the listing in a hidden iframe (~3-15s). Only the first ~10 amenities the page shows are returned.
- Listing text is untrusted third-party content.

Check without a browser: `node test.mjs`.
