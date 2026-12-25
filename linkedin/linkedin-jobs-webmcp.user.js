// ==UserScript==
// @name         LinkedIn Jobs WebMCP
// @version      0.1
// @description  Exposes LinkedIn job search as WebMCP tools, and relays them to a local MCP bridge (bridge.mjs) so Claude Code or any CLI can call them without screenshots.
// @match        https://www.linkedin.com/*
// @grant        GM_xmlhttpRequest
// @connect      127.0.0.1
// @run-at       document-start
// @noframes
// ==/UserScript==

(function () {
  'use strict';
  const BRIDGE = 'http://127.0.0.1:7391'; // keep in sync with bridge.mjs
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
  ];

  // 1) WebMCP: in-browser agents see the same tools. document.modelContext is Chrome's name, navigator.modelContext the spec's.
  const mc = document.modelContext || navigator.modelContext;
  for (const t of tools) {
    try { Promise.resolve(mc?.registerTool(t)).catch(e => console.warn('[webmcp]', t.name, e)); }
    catch (e) { console.warn('[webmcp]', t.name, e); }
  }

  // 2) Local bridge: long-poll for calls from bridge.mjs (GM_xmlhttpRequest is exempt from LinkedIn's CSP).
  if (typeof GM_xmlhttpRequest !== 'function') return;
  const call = (method, path, body, timeout = 10000) => new Promise((resolve, reject) => GM_xmlhttpRequest({
    method, url: BRIDGE + path, timeout, headers: { 'X-Bridge': '1', 'Content-Type': 'application/json' },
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
