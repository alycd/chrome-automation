// Self-check: runs the real userscript (fake browser APIs + canned LinkedIn HTML) against the real bridge over stdio MCP.
// Usage: node test.mjs
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import http from 'node:http';
import readline from 'node:readline';
import vm from 'node:vm';
import assert from 'node:assert/strict';

const SEARCH = `<!DOCTYPE html>
<li><div class="base-card base-search-card" data-entity-urn="urn:li:jobPosting:111">
<h3 class="base-search-card__title"> Python &amp; Go Engineer </h3>
<h4 class="base-search-card__subtitle"><a>Acme  Corp</a></h4>
<span class="job-search-card__location"> Toronto, ON </span><time datetime="2026-12-20">2 days ago</time></div></li>`;
const JOB = `<h2 class="top-card-layout__title">Python &amp; Go Engineer</h2><a class="topcard__org-name-link">Acme Corp</a>
<span class="topcard__flavor topcard__flavor--bullet"> Toronto, ON </span><span class="posted-time-ago__text">2 days ago</span>
<figcaption class="num-applicants__caption">80 applicants</figcaption>
<h3 class="description__job-criteria-subheader">Seniority level</h3> <span class="description__job-criteria-text">Senior</span>
<div class="show-more-less-html__markup"><p>Build things.</p><ul><li>Python</li><li>Go</li></ul></div>`;

const seen = [];
const fetchStub = async url => ({ ok: true, status: 200, text: async () => (seen.push(url), url.includes('jobPosting/') ? JOB : SEARCH) });
const gm = o => { // GM_xmlhttpRequest on top of node http
  const u = new URL(o.url);
  const req = http.request({ host: u.hostname, port: u.port, path: u.pathname, method: o.method, headers: o.headers, timeout: o.timeout }, res => {
    let s = ''; res.on('data', d => s += d); res.on('end', () => o.onload({ status: res.statusCode, responseText: s }));
  });
  req.on('error', o.onerror).on('timeout', () => { req.destroy(); o.ontimeout(); });
  req.end(o.data);
};
const registered = [];
vm.runInNewContext(readFileSync(new URL('./linkedin-jobs-webmcp.user.js', import.meta.url), 'utf8'), {
  document: { modelContext: { registerTool: t => registered.push(t.name) } }, navigator: {},
  fetch: fetchStub, GM_xmlhttpRequest: gm, setTimeout, console, URLSearchParams, JSON, Promise,
});
assert.deepEqual(registered, ['linkedin_search_jobs', 'linkedin_get_job'], 'WebMCP registration');

const bridge = spawn('node', [new URL('./bridge.mjs', import.meta.url).pathname], { stdio: ['pipe', 'pipe', 'inherit'] });
const waits = new Map(); let n = 0;
readline.createInterface({ input: bridge.stdout }).on('line', l => { const m = JSON.parse(l); waits.get(m.id)?.(m); });
const rpc = (method, params) => new Promise(r => { const id = ++n; waits.set(id, r); bridge.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'); });
const tool = async (name, args) => { const r = (await rpc('tools/call', { name, arguments: args })).result; return { err: r.isError, out: r.content[0].text }; };

try {
  await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '0' } });
  const { tools } = (await rpc('tools/list', {})).result;
  assert.deepEqual(tools.map(t => t.name), registered);
  assert.ok(tools.every(t => t.inputSchema && t.annotations.readOnlyHint && !t.execute), 'manifest has schemas, no functions');

  const s = await tool('linkedin_search_jobs', { keywords: 'python dev', location: 'Toronto', remote: 'remote', posted_within: 'week', start: 10 });
  assert.ok(!s.err, s.out);
  const sr = JSON.parse(s.out);
  assert.deepEqual(sr.jobs[0], { id: '111', title: 'Python & Go Engineer', company: 'Acme Corp', location: 'Toronto, ON', listed: '2026-12-20', url: 'https://www.linkedin.com/jobs/view/111' });
  assert.equal(sr.next_start, 11);
  for (const q of ['keywords=python+dev', 'location=Toronto', 'f_WT=2', 'f_TPR=r604800', 'start=10']) assert.ok(seen[0].includes(q), q + ' in ' + seen[0]);

  const g = JSON.parse((await tool('linkedin_get_job', { id: '111', max_chars: 12 })).out);
  assert.equal(g.title, 'Python & Go Engineer'); assert.equal(g.applicants, '80 applicants');
  assert.deepEqual(g.criteria, { 'Seniority level': 'Senior' });
  assert.equal(g.description, 'Build things'); assert.equal(g.truncated, true);
  const full = JSON.parse((await tool('linkedin_get_job', { id: '111' })).out);
  assert.equal(full.description, 'Build things.\n- Python\n- Go'); assert.equal(full.truncated, false);

  const bad = await tool('linkedin_get_job', { id: '1/../x' });
  assert.ok(bad.err && /numeric/.test(bad.out), 'bad id rejected');
  assert.ok((await tool('nope', {})).err, 'unknown tool is an error');
  console.log('ok: userscript <-> bridge <-> MCP client');
} catch (e) { console.error('FAIL', e); process.exitCode = 1; } finally { bridge.kill(); process.exit(process.exitCode || 0); }
