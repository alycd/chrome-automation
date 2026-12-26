// ==UserScript==
// @name         VRBO WebMCP
// @version      0.1
// @description  VRBO search and listing details as WebMCP tools, relayed to the local bridge (webmcp-bridge/).
// @match        https://www.vrbo.com/*
// @grant        GM_xmlhttpRequest
// @connect      127.0.0.1
// @run-at       document-start
// @noframes
// ==/UserScript==

(function () {
  'use strict';
  const BRIDGE = 'http://127.0.0.1:7391'; // keep in sync with webmcp-bridge/daemon.mjs
  const CLIENT = 'vrbo';
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const DATE = /^\d{4}-\d\d-\d\d$/;
  const TOTAL = /\$[\d,.]+\stotal$/; // "CA $1,993 total"; VRBO's total includes taxes & fees
  const GONE = 'See available properties for these dates'; // the listing shows this instead of a price when it can't be booked: booked, min stay, ...
  const LISTING = /"https:\/\/www\.vrbo\.com(\/[^"?]*\/(?:p\d+\w*|pdp\/lo\/\d+))[?"]/; // .../cottage-rental/p616475vb or .../pdp/lo/13350296

  function stay(a) {
    if (!DATE.test(a.check_in) || !DATE.test(a.check_out) || !(a.check_out > a.check_in)) throw new Error('check_in and check_out must be YYYY-MM-DD, check_out after check_in');
    const adults = a.adults || 2;
    if (!Number.isInteger(adults) || adults < 1) throw new Error('adults must be a positive integer');
    return { adults, nights: Math.round((Date.parse(a.check_out) - Date.parse(a.check_in)) / 864e5) };
  }
  const dated = (u, a, adults) => {
    u.search = new URLSearchParams({ chkin: a.check_in, chkout: a.check_out, adults });
    return u.href;
  };

  // The search page server-renders its results into window.__APOLLO_STATE__ (Apollo's normalized cache).
  function apollo(html) {
    const m = html.match(/window\.__APOLLO_STATE__ = JSON\.parse\(("(?:[^"\\]|\\.)*")\)/);
    return m && JSON.parse(JSON.parse(m[1]));
  }

  function row(c, st, a, adults, nights) {
    const R = v => (v && v.__ref ? st[v.__ref] : v);
    const texts = [];
    (function walk(o) {
      o = R(o);
      if (o && typeof o === 'object') for (const k in o) {
        if (k === 'text' && typeof o[k] === 'string') texts.push(o[k]);
        else if (typeof o[k] === 'object') walk(o[k]);
      }
    })(c);
    const link = JSON.stringify(c, (k, v) => R(v)).match(LISTING)?.[1];
    const totalText = texts.find(t => TOTAL.test(t));
    const total = totalText ? Number(totalText.replace(/ total$/, '').replace(/[^\d.]/g, '')) : null;
    const [type, ...beds] = (c.headingSection?.messages?.[0]?.text || '').split(/\s·\s/); // VRBO puts non-breaking spaces around the dot
    const rating = texts.find(t => /^\d+(\.\d)?$/.test(t));
    const reviews = texts.map(t => t.match(/^([\d,]+) reviews?$/)?.[1]).find(Boolean);
    return {
      name: c.headingSection?.heading || null,
      type: type || null, // e.g. "Cottage", "House", "Condo"
      beds: beds.join(', ') || null,
      total_price: totalText?.replace(/ total$/, '') || null, total,
      per_night: total && Math.round(total / nights),
      rating: rating ? Number(rating) : null, // out of 10
      reviews: reviews ? Number(reviews.replace(/,/g, '')) : null,
      highlights: (c.headingSection?.featuredMessages || []).map(x => R(x)?.text).filter(Boolean), // "7 min drive to the beach"
      deal: texts.find(t => / off$/.test(t)) || null,
      url: link ? dated(new URL(link, location.origin), a, adults) : null,
    };
  }

  async function search(a) {
    const { adults, nights } = stay(a);
    const destination = String(a.location || '').trim();
    if (!destination) throw new Error('location is required');
    const q = new URLSearchParams({ destination, startDate: a.check_in, endDate: a.check_out, adults });
    if (a.max_price_per_night) q.append('nightly_price', 0), q.append('nightly_price', a.max_price_per_night);
    if (a.waterfront) q.append('location_group', 'waterfront');
    if (a.beachfront) q.append('beach_access_group', 'on_the_beach');
    const res = await fetch('/search?' + q, { credentials: 'include' });
    if (!res.ok) throw new Error('VRBO returned HTTP ' + res.status);
    let st, list, matched;
    try {
      st = apollo(await res.text());
      const rq = st.ROOT_QUERY;
      const ps = Object.keys(rq).filter(k => k.startsWith('propertySearch')).map(k => rq[k]).find(p => Object.keys(p).some(k => k.startsWith('propertySearchListings')));
      matched = Number(ps.summary?.resultMessages?.[0]?.text?.match(/^([\d,]+) propert/)?.[1].replace(/,/g, '')) || null; // "204 properties"; matchedPropertiesSize ignores some filters
      list = ps[Object.keys(ps).find(k => k.startsWith('propertySearchListings'))].map(v => (v && v.__ref ? st[v.__ref] : v));
    } catch { /* handled below */ }
    if (!Array.isArray(list)) throw new Error('No search data in VRBO\'s page (bot check, or VRBO changed its layout). Open vrbo.com in this browser and check.');
    // After the matches VRBO appends "try removing filters" / "no more available" cards, then unfiltered padding: stop there.
    const results = [];
    for (const x of list) {
      if (x?.__typename === 'LodgingCard') results.push(row(x, st, a, adults, nights));
      else if (/FlexibleDateSearchCard|ListingsOverfiltered|LodgingHeading/.test(x?.__typename)) break;
    }
    // shortcut: first page only (≤50); VRBO's Next page is a client-side GraphQL call with no URL to fetch. Add it if 50 isn't enough.
    return { count: results.length, matched, nights, results };
  }

  // Pure, so test.mjs can feed it real page text.
  function parse(text, h2s, name, reviews, { url, nights, max }) {
    const lines = text.split('\n').map(x => x.trim()).filter(Boolean);
    const heads = new Set([...h2s, 'House rules and information', 'Policies']); // house rules is an h3 on the p123vb layout
    const sec = {};
    let cur = null;
    for (const x of lines) {
      if (heads.has(x)) sec[cur = x] ||= [];
      else if (cur) sec[cur].push(x);
    }
    const find = re => Object.keys(sec).find(k => re.test(k));
    const at = lines.indexOf(name);
    const next = lines.findIndex((x, k) => k > at && heads.has(x));
    const overview = at < 0 ? [] : lines.slice(at + 1, next < 0 ? undefined : next);
    const book = sec.Price || sec['Choose your unit'] || [];
    const total = book.find(x => TOTAL.test(x));
    const description = (sec['About this property'] || []).filter(x => x !== name && x !== 'See more').join('\n');
    const gone = lines.indexOf(GONE);
    const reason = gone > 0 ? lines[gone - 1] : null; // "This property requires you to stay at least 2 nights."
    const rules = sec['House rules and information'] || sec.Policies || [];
    const cut = rules.findIndex(x => x === reason || x === GONE); // unavailable: the booking box runs on after the rules
    return {
      url, name,
      overview: overview.filter(x => x !== '•').join(' · ') || null, // "Sleeps 6 · 3 bedrooms · 3 beds"
      rating: Number(reviews.match(/([\d.]+) out of 10/)?.[1]) || null,
      reviews: Number(reviews.match(/See all ([\d,]+) reviews/)?.[1].replace(/,/g, '')) || null,
      total_price: total?.replace(/ total$/, '') || null, // on a pdp/lo listing: the cheapest unit
      available: total ? true : gone >= 0 ? false : null,
      unavailable_reason: total ? null : reason,
      nights,
      highlights: sec[find(/^Highlights for/)] || [],
      amenities: (sec['Popular amenities'] || []).filter(x => !/^See all/.test(x)), // the popular few, not the full list
      sleeping: (sec['Rooms & beds'] || []).filter(x => !/^See all/.test(x)), // empty on pdp/lo listings
      house_rules: rules.slice(0, cut < 0 ? undefined : cut).filter(x => !/^(See more|Tell us how we can improve|Share feedback)/.test(x)).slice(0, 15),
      description: description.slice(0, max) || null,
      truncated: description.length > max,
    };
  }

  // The listing page renders client-side, so load it in a hidden same-origin iframe and read its text by section heading.
  // Two layouts: .../p123vb (vacation rental) and .../pdp/lo/123 (Expedia-style, a list of units). Both use <h2> sections.
  // shortcut: keyed on VRBO's English headings; revisit if fields come back empty.
  async function listing(a) {
    let u;
    try { u = new URL(a.url, location.origin); } catch { /* handled below */ }
    if (!u || u.origin !== location.origin || !LISTING.test('"https://www.vrbo.com' + u.pathname + '"')) throw new Error('url must be a vrbo.com listing url from vrbo_search');
    const { adults, nights } = stay(a);
    const url = dated(u, a, adults);
    const f = document.createElement('iframe');
    f.style.cssText = 'position:fixed;left:0;top:0;width:1280px;height:900px;opacity:0;pointer-events:none;z-index:-1';
    f.src = url;
    document.body.appendChild(f);
    try {
      const read = () => {
        const doc = f.contentDocument;
        const name = doc?.querySelector('[data-stid="content-hotel-title"]')?.innerText.trim();
        const text = doc?.querySelector('main')?.innerText || '';
        return { text, r: name && parse(text, [...doc.querySelectorAll('main h2')].map(h => h.innerText.trim()), name,
          doc.querySelector('[data-stid="content-hotel-reviewsummary"]')?.innerText || '', { url, nights, max: a.max_chars || 3000 }) };
      };
      // Sections stream in: wait until the booking box has a price (or says unavailable) and the text stops changing for ~1.5s.
      let got = read();
      for (let end = Date.now() + 30000, same = 0; Date.now() < end;) { // wall clock: background tabs throttle timers; bridge allows 60s
        await sleep(500);
        const next = read();
        same = next.text === got.text ? same + 1 : 0;
        got = next;
        if (same >= 3 && got.r?.description && (got.r.total_price || got.r.available === false)) break;
      }
      if (!got.r) throw new Error('Listing did not load: removed listing, bot check, or VRBO changed its layout (' + url + ')');
      return got.r;
    } finally { f.remove(); }
  }

  const date = { type: 'string', description: 'YYYY-MM-DD' };
  const adults = { type: 'integer', minimum: 1, description: 'Default 2' };
  const annotations = { readOnlyHint: true, untrustedContentHint: true };
  const tools = [
    {
      name: 'vrbo_search',
      description: 'Search VRBO stays for exact dates. Up to 50 results (first page; matched is the full count) with total price incl. taxes & fees, per-night average, rating /10, deal and dated URL. Currency follows the browser.',
      inputSchema: {
        type: 'object',
        properties: {
          location: { type: 'string', description: 'e.g. "Sunshine Coast, British Columbia, Canada"' },
          check_in: date, check_out: date, adults,
          max_price_per_night: { type: 'integer', minimum: 1, description: 'VRBO\'s nightly price filter (before taxes & fees); per_night can come out higher' },
          beachfront: { type: 'boolean', description: 'VRBO\'s "On the beach" filter' }, waterfront: { type: 'boolean' },
        },
        required: ['location', 'check_in', 'check_out'],
      },
      annotations, execute: search,
    },
    {
      name: 'vrbo_get_listing',
      description: 'One VRBO listing for given dates: overview, rating, price, availability, highlights, popular amenities, rooms & beds, house rules/cancellation and description. Takes ~3-15s.',
      inputSchema: {
        type: 'object',
        properties: {
          url: { type: 'string', description: 'url from vrbo_search' },
          check_in: date, check_out: date, adults,
          max_chars: { type: 'integer', description: 'Truncate the description (default 3000)' },
        },
        required: ['url', 'check_in', 'check_out'],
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

  // 2) Local bridge: long-poll for calls from webmcp-bridge/daemon.mjs (same block as linkedin/ and airbnb/).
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
