// ==UserScript==
// @name         LinkedIn Jobs WebMCP
// @version      0.4
// @description  Exposes LinkedIn job search as WebMCP tools, and relays them to a local MCP bridge (webmcp-bridge/) so Claude Code or any CLI can call them without screenshots.
// @match        https://www.linkedin.com/*
// @grant        GM_xmlhttpRequest
// @connect      127.0.0.1
// @run-at       document-start
// @noframes
// ==/UserScript==

(function () {
  'use strict';
  const BRIDGE = 'http://127.0.0.1:7391'; // keep in sync with webmcp-bridge/daemon.mjs
  const CLIENT = 'linkedin-jobs'; // unique per userscript: the daemon keeps one tool list and call queue per name
  const sleep = ms => new Promise(r => setTimeout(r, ms));

  // LinkedIn's Trusted Types default policy empties DOMParser output, so the guest
  // HTML endpoints are parsed with regexes. shortcut: breaks if LinkedIn renames these classes.
  const text = s => s == null ? null : s.replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|li|ul|div|h\d)>/gi, '\n')
    .replace(/<li[^>]*>/gi, '- ').replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/&nbsp;/g, ' ')
    .replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim() || null;
  const pick = (s, re) => (s.match(re) || [])[1];

  async function guest(path) {
    const r = await fetch('/jobs-guest/jobs/api/' + path, { credentials: 'include' });
    if (r.status === 429) throw new Error('LinkedIn rate limited this session (429); wait a few minutes');
    if (!r.ok) throw new Error('LinkedIn returned HTTP ' + r.status);
    return r.text();
  }

  // Signed-in people search: server-rendered HTML with hashed class names, so parse by role="listitem" and text order.
  // shortcut: depends on card text order (name, degree, headline, location); revisit if fields come back shuffled.
  async function people(qs) {
    const r = await fetch('/search/results/people/?' + qs, { credentials: 'include' });
    if (r.status === 429) throw new Error('LinkedIn rate limited this session (429); wait a few minutes');
    if (!r.ok) throw new Error('LinkedIn returned HTTP ' + r.status + (r.status === 401 || r.status === 403 ? ' (sign in to linkedin.com in this tab)' : ''));
    const html = await r.text();
    if (/authwall|login-form/.test(r.url + html.slice(0, 3000))) throw new Error('Not signed in to LinkedIn in this browser');
    const results = html.split('role="listitem"').slice(1).map(c => {
      const slug = pick(c, /href="https:\/\/www\.linkedin\.com\/in\/([^/"?]+)/);
      if (!slug) return null;
      const t = c.slice(0, 6000).replace(/<\/?(p|div|span)[^>]*>/g, '\u0001').split('\u0001').map(x => text(x)).filter(x => x && x !== '>' && !/^is open to work$/i.test(x));
      const name = t[0], d = t.findIndex(x => /^•\s*(1st|2nd|3rd)/.test(x));
      const rest = t.slice(d >= 0 ? d + 1 : 1).filter(x => x !== name);
      return { name, degree: d >= 0 ? t[d].replace(/^•\s*/, '') : null, headline: rest[0] || null, location: rest[1] || null,
        url: 'https://www.linkedin.com/in/' + slug + '/' };
    }).filter(Boolean);
    return { results, search_limit_reached: /monthly search limit/i.test(html) };
  }

  // Profile sections arrive through lazy React Server Component calls, not in the page HTML, so render the profile in a
  // hidden same-origin iframe and read its DOM. shortcut: finds sections by their h2 text; breaks if LinkedIn renames them.
  async function profile(slug) {
    const f = document.createElement('iframe');
    f.style.cssText = 'position:fixed;left:0;top:0;width:1200px;height:900px;opacity:0;pointer-events:none;z-index:-1';
    f.src = '/in/' + slug + '/';
    document.body.appendChild(f);
    try {
      for (let i = 0, still = 0, last = -1; i < 40 && still < 3; i++) { // scroll until the page stops growing, ~20s cap
        await sleep(500);
        const d = f.contentDocument, w = f.contentWindow;
        if (!d?.body) continue;
        if (/authwall|login|checkpoint/.test(w.location.pathname)) throw new Error('Not signed in to LinkedIn in this browser');
        w.scrollBy(0, 600);
        const n = d.querySelectorAll('section').length;
        still = w.scrollY + w.innerHeight >= d.documentElement.scrollHeight - 10 && n === last ? still + 1 : 0;
        last = n;
      }
      const d = f.contentDocument;
      const name = d.title.replace(/\s*\|\s*LinkedIn\s*$/, '').trim();
      const h2 = t => [...d.querySelectorAll('section h2')].find(h => h.innerText.trim() === t)?.closest('section');
      const top = h2(name);
      if (!top) throw new Error('Profile not found or not visible to this account: ' + slug);
      const lines = top.innerText.split('\n').map(s => s.trim()).filter(Boolean);
      const deg = lines.findIndex(s => /^·\s*(1st|2nd|3rd)/.test(s));
      const about = h2('About');
      [...about?.querySelectorAll('button') || []].find(b => /more$/.test(b.innerText.trim()))?.click(); // "… more": the text is CSS-clamped, clicking also drops the label
      await sleep(300);
      return {
        name, url: 'https://www.linkedin.com/in/' + slug + '/',
        degree: deg >= 0 ? lines[deg].replace(/^·\s*/, '') : null,
        headline: lines[deg >= 0 ? deg + 1 : 1] || null,
        location: lines[deg >= 0 ? deg + 2 : 2] || null,
        about: about ? about.innerText.trim().replace(/^About\s*/, '').replace(/\s*…\s*more$/, '') || null : null,
        sections: [...d.querySelectorAll('section h2')].map(h => h.innerText.trim()).filter(t => t && t !== name && !/notifications|Ad Options|Don’t want|People you may know|You might like|search limit/.test(t)),
        profile_limit_warning: !!h2('You’ve approached your profile search limit'),
      };
    } finally { f.remove(); }
  }

  const WORK = { onsite: 1, remote: 2, hybrid: 3 };
  const POSTED = { day: 'r86400', week: 'r604800', month: 'r2592000' };
  const TYPE = { 'full-time': 'F', 'part-time': 'P', contract: 'C', temporary: 'T', internship: 'I' };
  const LEVEL = { internship: 1, entry: 2, associate: 3, 'mid-senior': 4, director: 5, executive: 6 };
  const enumOf = o => ({ type: 'string', enum: Object.keys(o) });

  const tools = [
    {
      name: 'linkedin_search_jobs',
      description: 'Search public LinkedIn job postings. Returns up to ~10 jobs per page; use next_start to page. Use linkedin_get_job for the full description.',
      inputSchema: {
        type: 'object',
        properties: {
          keywords: { type: 'string', description: 'Job title or skills, e.g. "python backend engineer"' },
          location: { type: 'string', description: 'City, region or country, e.g. "Toronto, Canada"' },
          remote: { ...enumOf(WORK), description: 'Work arrangement filter' },
          posted_within: { ...enumOf(POSTED), description: 'Only jobs posted within this window' },
          job_type: enumOf(TYPE),
          experience: enumOf(LEVEL),
          start: { type: 'integer', minimum: 0, description: 'Pagination offset, from next_start of the previous call' },
        },
        required: ['keywords'],
      },
      annotations: { readOnlyHint: true, untrustedContentHint: true },
      async execute(a) {
        const p = new URLSearchParams({ keywords: a.keywords, start: a.start || 0 });
        if (a.location) p.set('location', a.location);
        if (a.remote) p.set('f_WT', WORK[a.remote]);
        if (a.posted_within) p.set('f_TPR', POSTED[a.posted_within]);
        if (a.job_type) p.set('f_JT', TYPE[a.job_type]);
        if (a.experience) p.set('f_E', LEVEL[a.experience]);
        const html = await guest('seeMoreJobPostings/search?' + p);
        const jobs = html.split(/(?=<li>)/).filter(c => c.includes('base-search-card')).map(c => {
          const id = pick(c, /jobPosting:(\d+)/);
          return {
            id,
            title: text(pick(c, /base-search-card__title[^>]*>([\s\S]*?)<\/h3>/)),
            company: text(pick(c, /base-search-card__subtitle[^>]*>([\s\S]*?)<\/h4>/)),
            location: text(pick(c, /job-search-card__location[^>]*>([\s\S]*?)<\/span>/)),
            listed: pick(c, /<time[^>]*datetime="([^"]*)"/),
            url: 'https://www.linkedin.com/jobs/view/' + id,
          };
        });
        return { count: jobs.length, next_start: jobs.length ? (a.start || 0) + jobs.length : null, jobs };
      },
    },
    {
      name: 'linkedin_get_job',
      description: 'Get one LinkedIn job posting (description, criteria, applicant count) by id from linkedin_search_jobs.',
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Numeric job id' },
          max_chars: { type: 'integer', description: 'Truncate the description to this many characters (default 6000)' },
        },
        required: ['id'],
      },
      annotations: { readOnlyHint: true, untrustedContentHint: true },
      async execute({ id, max_chars = 6000 }) {
        if (!/^\d+$/.test(id)) throw new Error('id must be numeric');
        const t = await guest('jobPosting/' + id);
        const criteria = {};
        for (const [, k, v] of t.matchAll(/description__job-criteria-subheader[^>]*>([\s\S]*?)<\/h3>\s*<span[^>]*>([\s\S]*?)<\/span>/g)) criteria[text(k)] = text(v);
        const description = text(pick(t, /show-more-less-html__markup[^>]*>([\s\S]*?)<\/div>/)) || '';
        return {
          id,
          url: 'https://www.linkedin.com/jobs/view/' + id,
          title: text(pick(t, /top-card-layout__title[^>]*>([\s\S]*?)<\/h\d>/)),
          company: text(pick(t, /topcard__org-name-link[^>]*>([\s\S]*?)<\/a>/)),
          location: text(pick(t, /topcard__flavor topcard__flavor--bullet[^>]*>([\s\S]*?)<\/span>/)),
          posted: text(pick(t, /posted-time-ago__text[^>]*>([\s\S]*?)<\//)),
          applicants: text(pick(t, /num-applicants__caption[^>]*>([\s\S]*?)<\//)),
          criteria,
          description: description.slice(0, max_chars),
          truncated: description.length > max_chars,
        };
      },
    },
    {
      name: 'linkedin_search_people',
      description: 'Search LinkedIn people (e.g. recruiters) by title, company and location. Needs the browser signed in to LinkedIn; free accounts get a monthly search cap, after which LinkedIn returns ~3 results per page (search_limit_reached: true).',
      inputSchema: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'Current title words, e.g. "technical recruiter" or "talent acquisition"' },
          company: { type: 'string', description: 'Current company name, e.g. "Shopify"' },
          keywords: { type: 'string', description: 'Free-text keywords' },
          location: { type: 'string', description: 'City or region, e.g. "Dallas". Fuzzy: added to keywords. Use geo_id for an exact filter.' },
          geo_id: { type: 'string', description: 'Exact LinkedIn location id, e.g. 103366113 (Vancouver). Copy it from geoUrn in a LinkedIn people search URL.' },
          page: { type: 'integer', minimum: 1, description: 'Result page, starting at 1' },
        },
      },
      annotations: { readOnlyHint: true, untrustedContentHint: true },
      async execute(a) {
        if (!a.title && !a.company && !a.keywords && !a.location) throw new Error('give at least one of title, company, keywords, location');
        if (a.geo_id && !/^\d+$/.test(a.geo_id)) throw new Error('geo_id must be numeric');
        const p = new URLSearchParams({ origin: 'FACETED_SEARCH' });
        const kw = [a.keywords, a.geo_id ? null : a.location].filter(Boolean).join(' ');
        if (kw) p.set('keywords', kw);
        if (a.title) p.set('title', a.title);
        if (a.company) p.set('company', a.company);
        if (a.geo_id) p.set('geoUrn', JSON.stringify([a.geo_id]));
        const page = a.page || 1;
        if (page > 1) p.set('page', page);
        const out = await people(p);
        return { count: out.results.length, page, next_page: out.results.length ? page + 1 : null, search_limit_reached: out.search_limit_reached, people: out.results };
      },
    },
    {
      name: 'linkedin_get_profile',
      description: 'Read one LinkedIn profile: headline, location, connection degree and full About text. Takes a profile URL from linkedin_search_people or a bare slug. Needs the browser signed in; each call counts as a profile view (takes ~3-10s).',
      inputSchema: {
        type: 'object',
        properties: { profile: { type: 'string', description: 'Profile URL (https://www.linkedin.com/in/jane-doe/) or slug (jane-doe)' } },
        required: ['profile'],
      },
      annotations: { readOnlyHint: true, untrustedContentHint: true },
      async execute({ profile: p }) {
        const slug = (String(p || '').match(/^(?:https?:\/\/(?:[\w-]+\.)?linkedin\.com)?\/?(?:in\/)?([\w%-]+)\/?(?:[?#].*)?$/) || [])[1];
        if (!slug) throw new Error('profile must be a linkedin.com/in/ URL or a slug');
        return profile(slug);
      },
    },
  ];

  // 1) WebMCP: in-browser agents see the same tools. document.modelContext is Chrome's name, navigator.modelContext the spec's.
  const mc = document.modelContext || navigator.modelContext;
  for (const t of tools) {
    try { Promise.resolve(mc?.registerTool(t)).catch(e => console.warn('[webmcp]', t.name, e)); }
    catch (e) { console.warn('[webmcp]', t.name, e); }
  }

  // 2) Local bridge: long-poll for calls from webmcp-bridge/daemon.mjs (GM_xmlhttpRequest is exempt from LinkedIn's CSP).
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
