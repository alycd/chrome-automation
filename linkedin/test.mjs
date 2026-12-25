// Self-check: runs the real userscript (fake browser APIs + canned LinkedIn HTML) against the real bridge (mcp.mjs shim that
// auto-starts daemon.mjs) over stdio MCP, plus a second session and a second userscript sharing that daemon.
// Usage: node test.mjs
import { execSync, spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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

const PEOPLE = `<div role="list"><div role="listitem"><a href="https://www.linkedin.com/in/jane-doe/"><div><div>Jane Doe<span> </span></div><p>Jane Doe</p><p>• 2nd</p><p>Talent Partner | Senior Technical Recruiter at Shopify</p><p>Dallas, Texas, United States</p><p>Bob</p><span>is a mutual connection</span></div></a></div>
<div role="listitem"><a href="https://www.linkedin.com/in/sam-r/"><div><p>Sam R.</p><p>is open to work</p><p>Sam R.</p><p>• 3rd</p><p>Recruiter</p><p>Dallas, TX</p></div></a></div></div>You’ve hit your monthly search limit.`;
const PORT = 7398; // not 7391, so a live bridge doesn't collide with the test
const seen = [];
const fetchStub = async url => ({ ok: true, status: 200, url, text: async () => (seen.push(url), url.includes('/search/results/people') ? PEOPLE : url.includes('jobPosting/') ? JOB : SEARCH) });
const gm = o => { // GM_xmlhttpRequest on top of node http
  const u = new URL(o.url);
  const req = http.request({ host: u.hostname, port: u.port, path: u.pathname, method: o.method, headers: o.headers, timeout: o.timeout }, res => {
    let s = ''; res.on('data', d => s += d); res.on('end', () => o.onload({ status: res.statusCode, responseText: s }));
  });
  req.on('error', o.onerror).on('timeout', () => { req.destroy(); o.ontimeout(); });
  req.end(o.data);
};
const registered = [];
vm.runInNewContext(readFileSync(new URL('./linkedin-jobs-webmcp.user.js', import.meta.url), 'utf8').replace('127.0.0.1:7391', '127.0.0.1:' + PORT), {
  document: { modelContext: { registerTool: t => registered.push(t.name) } }, navigator: {},
  fetch: fetchStub, GM_xmlhttpRequest: gm, setTimeout, console, URLSearchParams, JSON, Promise,
});
assert.deepEqual(registered, ['linkedin_search_jobs', 'linkedin_get_job', 'linkedin_search_people', 'linkedin_get_profile'], 'WebMCP registration');

const env = { ...process.env, WEBMCP_BRIDGE_PORT: PORT, WEBMCP_BRIDGE_LOG: join(tmpdir(), 'webmcp-test.log'), WEBMCP_BRIDGE_IDLE_MIN: 0.02 };
const shim = () => { // one MCP session; the first one auto-starts the shared daemon
  const p = spawn('node', [new URL('../webmcp-bridge/mcp.mjs', import.meta.url).pathname], { stdio: ['pipe', 'pipe', 'inherit'], env });
  const waits = new Map(), notes = []; let n = 0;
  readline.createInterface({ input: p.stdout }).on('line', l => { const m = JSON.parse(l); m.method ? notes.push(m.method) : waits.get(m.id)?.(m); });
  const rpc = (method, params) => new Promise(r => { const id = ++n; waits.set(id, r); p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'); });
  return { p, notes, rpc };
};
const { p: bridge, notes, rpc } = shim();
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
  const ppl = JSON.parse((await tool('linkedin_search_people', { title: 'recruiter', company: 'Shopify', location: 'Dallas', page: 2 })).out);
  assert.deepEqual(ppl.people[0], { name: 'Jane Doe', degree: '2nd', headline: 'Talent Partner | Senior Technical Recruiter at Shopify', location: 'Dallas, Texas, United States', url: 'https://www.linkedin.com/in/jane-doe/' });
  assert.deepEqual(ppl.people[1], { name: 'Sam R.', degree: '3rd', headline: 'Recruiter', location: 'Dallas, TX', url: 'https://www.linkedin.com/in/sam-r/' });
  assert.equal(ppl.search_limit_reached, true); assert.equal(ppl.next_page, 3);
  const pq = seen.at(-1);
  for (const q of ['title=recruiter', 'company=Shopify', 'keywords=Dallas', 'page=2']) assert.ok(pq.includes(q), q + ' in ' + pq);
  await tool('linkedin_search_people', { title: 'recruiter', geo_id: '103366113', location: 'Vancouver' });
  assert.ok(seen.at(-1).includes('geoUrn=%5B%22103366113%22%5D') && !seen.at(-1).includes('keywords'), 'geo_id is exact, location not added');
  assert.ok((await tool('linkedin_search_people', {})).err, 'empty people search rejected');
  for (const p of ['https://www.linkedin.com/company/acme/', '../../x', 'a/b', ''])
    assert.ok(/slug/.test((await tool('linkedin_get_profile', { profile: p })).out), 'bad profile rejected: ' + p);

  // A second session reuses the running daemon; a second userscript's tools show up live, with no restart anywhere.
  const s2 = shim();
  await s2.rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test2', version: '0' } });
  assert.deepEqual((await s2.rpc('tools/list', {})).result.tools.map(t => t.name), registered, 'second session shares the daemon');
  const other = (path, b) => fetch(`http://127.0.0.1:${PORT}${path}?c=other`, { method: b ? 'POST' : 'GET', headers: { 'X-Bridge': '1' }, body: b && JSON.stringify(b) });
  const seenNotes = notes.length;
  await other('/hello', { tools: [{ name: 'other_ping', description: 'x', inputSchema: { type: 'object' } }] });
  (async () => { const j = await (await other('/poll')).json(); await other('/result', { id: j.id, result: { pong: j.args.n } }); })();
  await new Promise(r => setTimeout(r, 400));
  assert.ok(notes.length > seenNotes && notes.at(-1) === 'notifications/tools/list_changed', 'list_changed after a new userscript says hello');
  assert.deepEqual((await s2.rpc('tools/list', {})).result.tools.map(t => t.name), [...registered, 'other_ping']);
  assert.deepEqual(JSON.parse((await tool('other_ping', { n: 7 })).out), { pong: 7 }, 'call routed to the second userscript');
  s2.p.kill(); bridge.kill();
  const listening = () => { try { return !!execSync('lsof -ti tcp:' + PORT + ' -sTCP:LISTEN').toString().trim(); } catch { return false; } };
  await new Promise(r => setTimeout(r, 3500));
  assert.ok(!listening(), 'daemon exits once no session is attached');
  console.log('ok: userscripts <-> shared daemon <-> MCP sessions');
} catch (e) { console.error('FAIL', e); process.exitCode = 1; } finally {
  bridge.kill();
  try { process.kill(+execSync('lsof -ti tcp:' + PORT + ' -sTCP:LISTEN').toString().split('\n')[0]); } catch {} // the daemon outlives its shim by design
  process.exit(process.exitCode || 0);
}
