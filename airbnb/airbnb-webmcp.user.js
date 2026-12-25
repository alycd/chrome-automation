// ==UserScript==
// @name         Airbnb WebMCP
// @version      0.1
// @description  Airbnb search and listing details as WebMCP tools, relayed to the local bridge (webmcp-bridge/).
// @match        https://www.airbnb.ca/*
// @match        https://www.airbnb.com/*
// @grant        GM_xmlhttpRequest
// @connect      127.0.0.1
// @run-at       document-start
// @noframes
// ==/UserScript==

(function () {
  'use strict';
  const BRIDGE = 'http://127.0.0.1:7391'; // keep in sync with webmcp-bridge/daemon.mjs
  const CLIENT = 'airbnb';
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const DATE = /^\d{4}-\d\d-\d\d$/;
  const TAGS = { beachfront: 'Tag:789', waterfront: 'Tag:686' }; // Airbnb's own filter pills

  function stay(a) {
    if (!DATE.test(a.check_in) || !DATE.test(a.check_out) || !(a.check_out > a.check_in)) throw new Error('check_in and check_out must be YYYY-MM-DD, check_out after check_in');
    const adults = a.adults || 2;
    if (!Number.isInteger(adults) || adults < 1) throw new Error('adults must be a positive integer');
    return { adults, nights: Math.round((Date.parse(a.check_out) - Date.parse(a.check_in)) / 864e5) };
  }
  const roomUrl = (id, a, adults) => location.origin + '/rooms/' + id + '?check_in=' + a.check_in + '&check_out=' + a.check_out + '&adults=' + adults;
  const deferred = json => JSON.parse(json).niobeClientData[0][1].data.presentation;

  function row(r, a, adults, nights) {
    const id = atob(r.demandStayListing.id).split(':')[1]; // a string: ids exceed Number.MAX_SAFE_INTEGER
    const p = r.structuredDisplayPrice?.primaryLine;
    const price = p?.discountedPrice || p?.price || null;
    const total = price && p.qualifier === 'total' ? Number(price.replace(/[^\d.]/g, '')) : null;
    const [, rating, reviews] = (r.avgRatingLocalized || '').match(/^([\d.]+) \((\d[\d,]*)\)/) || [];
    return {
      id,
      name: r.nameLocalized?.localizedStringWithTranslationPreference || r.subtitle || null,
      type: r.title || null, // e.g. "Room in Garden Bay" vs "Home in Gibsons"
      total_price: price, total,
      per_night: total && Math.round(total / nights),
      rating: rating ? Number(rating) : null,
      reviews: reviews ? Number(reviews.replace(/,/g, '')) : null,
      beds: (r.structuredContent?.primaryLine || []).map(x => x.body).join(', ') || null,
      badges: (r.badges || []).map(b => b.text),
      url: roomUrl(id, a, adults),
    };
  }

  async function search(a) {
    const { adults, nights } = stay(a);
    const slug = String(a.location || '').split(',').map(s => encodeURIComponent(s.trim().replace(/\s+/g, '-'))).filter(Boolean).join('--');
    if (!slug) throw new Error('location is required');
    const q = new URLSearchParams({ checkin: a.check_in, checkout: a.check_out, adults });
    if (a.max_price_per_night) q.set('price_max', a.max_price_per_night);
    for (const [k, tag] of Object.entries(TAGS)) if (a[k]) q.append('kg_and_tags[]', tag);
    if (a.cursor) q.set('cursor', a.cursor);
    const res = await fetch('/s/' + slug + '/homes?' + q, { credentials: 'include' });
    if (!res.ok) throw new Error('Airbnb returned HTTP ' + res.status);
    const html = await res.text();
    let s;
    try { s = deferred(html.match(/<script id="data-deferred-state-0"[^>]*>([\s\S]*?)<\/script>/)[1]).staysSearch.results; }
    catch { /* handled below */ }
    if (!Array.isArray(s?.searchResults)) throw new Error('No search data in Airbnb\'s page (bot check, or Airbnb changed its layout). Open airbnb in this browser and check.');
    const results = s.searchResults.filter(r => r.demandStayListing).map(r => row(r, a, adults, nights));
    const cursors = s.paginationInfo?.pageCursors || [];
    const at = a.cursor ? cursors.indexOf(a.cursor) : 0;
    const next = at < 0 ? null : cursors[at + 1]; // unknown cursor: stop, don't restart at page 1
    return { count: results.length, nights, next_cursor: (results.length && next) || null, results };
  }

  // Most of a listing page renders client-side, so load it in a hidden same-origin iframe and read its sections.
  // shortcut: keyed on Airbnb's data-section-id names; revisit if fields come back null.
  async function listing(a) {
    const id = String(a.id || '');
    if (!/^\d+$/.test(id)) throw new Error('id must be a numeric string from airbnb_search');
    const { adults, nights } = stay(a);
    const url = roomUrl(id, a, adults);
    const f = document.createElement('iframe');
    f.style.cssText = 'position:fixed;left:0;top:0;width:1280px;height:900px;opacity:0;pointer-events:none;z-index:-1';
    f.src = url;
    document.body.appendChild(f);
    try {
      const sec = k => f.contentDocument?.querySelector('[data-section-id="' + k + '"]')?.innerText.trim() || null;
      const PRICE = /\$[\d,.]+(?:\s[A-Z]{3})?\stotal/; // Airbnb puts non-breaking spaces in prices
      for (const end = Date.now() + 30000; Date.now() < end;) { // wall clock: background tabs throttle timers; bridge allows 60s
        await sleep(500);
        const book = sec('BOOK_IT_SIDEBAR') || '';
        if (sec('TITLE_DEFAULT') && sec('AMENITIES_DEFAULT') && sec('POLICIES_DEFAULT') && (PRICE.test(book) || /not available|Add dates|minimum stay/i.test(book))) break;
      }
      if (!sec('TITLE_DEFAULT')) throw new Error('Listing did not load: removed listing, bot check, or Airbnb changed its layout (' + url + ')');
      let description = null;
      try {
        const s = deferred(f.contentDocument.getElementById('data-deferred-state-0').textContent).stayProductDetailPage.sections.sections;
        description = s.find(x => x.sectionId === 'DESCRIPTION_MODAL').section.items.map(x => x.html.htmlText).join('\n\n')
          .replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '');
      } catch { description = sec('DESCRIPTION_DEFAULT'); }
      const max = a.max_chars || 3000;
      const lines = k => sec(k)?.split('\n').map(x => x.trim()).filter(Boolean) || [];
      const book = sec('BOOK_IT_SIDEBAR') || '';
      return {
        id, url,
        name: lines('TITLE_DEFAULT')[0],
        overview: lines('OVERVIEW_DEFAULT_V2').join(' · ') || null, // "Entire guest suite in …" or "Room in …" + beds/baths
        total_price: book.match(PRICE)?.[0].replace(/\stotal$/, '') || null,
        available: /not available/i.test(book) ? false : PRICE.test(book) ? true : null,
        nights,
        highlights: lines('HIGHLIGHTS_DEFAULT').filter(x => !/^(Listing highlights|Learn more)/.test(x)),
        // the first ~10 the page shows; a crossed-out one appears as both "Unavailable: X" and "X"
        amenities: lines('AMENITIES_DEFAULT').filter((x, _, all) => !/^(What this place offers|Show all)/.test(x) && !all.includes('Unavailable: ' + x)),
        sleeping: lines('SLEEPING_ARRANGEMENT_WITH_IMAGES').slice(1),
        house_rules: lines('POLICIES_DEFAULT').filter(x => !/^(Things to know|Show more|Review these|Learn more|Review this|House rules|Safety & property)/.test(x)).slice(0, 15),
        description: description?.slice(0, max) ?? null,
        truncated: (description?.length || 0) > max,
      };
    } finally { f.remove(); }
  }

  const date = { type: 'string', description: 'YYYY-MM-DD' };
  const adults = { type: 'integer', minimum: 1, description: 'Default 2' };
  const annotations = { readOnlyHint: true, untrustedContentHint: true };
  const tools = [
    {
      name: 'airbnb_search',
      description: 'Search Airbnb stays for exact dates. About 18 results per page with total price (as Airbnb shows it), per-night average, rating and dated URL. Page with next_cursor. Currency follows the signed-in browser.',
      inputSchema: {
        type: 'object',
        properties: {
          location: { type: 'string', description: 'e.g. "Sunshine Coast, British Columbia, Canada"' },
          check_in: date, check_out: date, adults,
          max_price_per_night: { type: 'integer', minimum: 1, description: 'Airbnb\'s nightly price filter; taxes can push per_night above it' },
          beachfront: { type: 'boolean' }, waterfront: { type: 'boolean' },
          cursor: { type: 'string', description: 'next_cursor of the previous call' },
        },
        required: ['location', 'check_in', 'check_out'],
      },
      annotations, execute: search,
    },
    {
      name: 'airbnb_get_listing',
      description: 'One Airbnb listing for given dates: room type, price, availability, highlights, top amenities, sleeping arrangement, house rules and full description. Takes ~3-15s.',
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Listing id from airbnb_search, as a string' },
          check_in: date, check_out: date, adults,
          max_chars: { type: 'integer', description: 'Truncate the description (default 3000)' },
        },
        required: ['id', 'check_in', 'check_out'],
      },
      annotations, execute: listing,
    },
  ];

  // 1) WebMCP: in-browser agents see the same tools.
  const mc = document.modelContext || navigator.modelContext;
  for (const t of tools) {
    try { Promise.resolve(mc?.registerTool(t)).catch(e => console.warn('[webmcp]', t.name, e)); }
    catch (e) { console.warn('[webmcp]', t.name, e); }
  }

  // 2) Local bridge: long-poll for calls from webmcp-bridge/daemon.mjs (same block as linkedin/).
  if (typeof GM_xmlhttpRequest !== 'function') return;
  const call = (method, path, body, timeout = 10000) => new Promise((resolve, reject) => GM_xmlhttpRequest({
    method, url: BRIDGE + path + '?c=' + CLIENT, timeout, headers: { 'X-Bridge': '1', 'Content-Type': 'application/json' },
    data: body && JSON.stringify(body),
    onload: r => resolve(r.status === 200 && r.responseText ? JSON.parse(r.responseText) : null),
    onerror: () => reject(new Error('bridge down')), ontimeout: () => reject(new Error('bridge timeout')),
  }));
  const manifest = tools.map(({ name, description, inputSchema, annotations }) => ({ name, description, inputSchema, annotations }));

  (async function loop() {
    for (;;) {
      try {
        await call('POST', '/hello', { tools: manifest });
        for (;;) {
          const job = await call('GET', '/poll', null, 35000);
          if (!job) continue;
          const tool = tools.find(t => t.name === job.name);
          let out;
          try { out = { result: await (tool ? tool.execute(job.args || {}) : Promise.reject(new Error('unknown tool'))) }; }
          catch (e) { out = { error: String(e.message || e) }; }
          await call('POST', '/result', { id: job.id, ...out });
        }
      } catch (e) { await sleep(2000); }
    }
  })();
})();
