// Self-check: runs the real userscript against fixtures trimmed from real Airbnb responses (2026-12-25). No bridge: linkedin/test.mjs covers it.
// Usage: node test.mjs
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';

const wrap = presentation => JSON.stringify({ niobeClientData: [['k', { data: { presentation } }]] });
const hit = (id, title, name, primaryLine, rating) => ({
  demandStayListing: { id: btoa('DemandStayListing:' + id) }, title, nameLocalized: { localizedStringWithTranslationPreference: name },
  structuredDisplayPrice: { primaryLine }, avgRatingLocalized: rating, badges: [{ text: 'Guest favourite' }],
  structuredContent: { primaryLine: [{ body: '1 bed' }] },
});
let results = [
  hit('1297975551624764436', 'Room in Garden Bay', 'Shore thing', { price: '$990\u00a0CAD', qualifier: 'total' }, '4.91 (120)'),
  hit('54215659', 'Guest suite in Sechelt', 'Waterfront Suite', { discountedPrice: '$1,124 CAD', originalPrice: '$1,229 CAD', qualifier: 'total' }, 'New'),
];
let page = () => `<script id="data-deferred-state-0" type="application/json">${wrap({ staysSearch: { results: { searchResults: results, paginationInfo: { pageCursors: ['c1', 'c2'] } } } })}</script>`;
const seen = [];

const SECTIONS = {
  TITLE_DEFAULT: 'Shore thing\nShare\nSave',
  OVERVIEW_DEFAULT_V2: 'Room in Garden Bay, Canada\n1 bed · Private attached bathroom',
  BOOK_IT_SIDEBAR: '$990\u00a0CAD\u00a0total\nReserve',
  AMENITIES_DEFAULT: 'What this place offers\nKitchen\nUnavailable: Carbon monoxide alarm\nCarbon monoxide alarm\nShow all 20 amenities',
  POLICIES_DEFAULT: 'Things to know\nCheck in after 3:00 p.m.\nHouse rules',
  HIGHLIGHTS_DEFAULT: 'Listing highlights\nBy the water',
};
const frame = () => ({
  style: {}, remove() {},
  contentDocument: {
    querySelector: s => { const t = SECTIONS[s.match(/"(\w+)"/)[1]]; return t ? { innerText: t } : null; },
    getElementById: () => ({ textContent: wrap({ stayProductDetailPage: { sections: { sections: [{ sectionId: 'DESCRIPTION_MODAL', section: { items: [{ html: { htmlText: 'Steps to the<br />ocean.' } }] } }] } } }) }),
  },
});

const tools = {};
vm.runInNewContext(readFileSync(new URL('./airbnb-webmcp.user.js', import.meta.url), 'utf8'), {
  document: { modelContext: { registerTool: t => { tools[t.name] = t; } }, createElement: frame, body: { appendChild() {} } },
  navigator: {}, location: { origin: 'https://www.airbnb.ca' }, atob, URLSearchParams, setTimeout: f => f(), console,
  fetch: async url => (seen.push(url), { ok: true, status: 200, text: async () => page() }),
});
assert.deepEqual(Object.keys(tools), ['airbnb_search', 'airbnb_get_listing']);
const run = async (n, a) => JSON.parse(JSON.stringify(await tools[n].execute(a))); // out of the vm realm
const dates = { check_in: '2027-03-10', check_out: '2027-03-17' };

const s = await run('airbnb_search', { location: 'Sunshine Coast, British Columbia', max_price_per_night: 200, waterfront: true, ...dates });
assert.ok(seen[0].startsWith('/s/Sunshine-Coast--British-Columbia/homes?'), seen[0]);
for (const q of ['checkin=2027-03-10', 'adults=2', 'price_max=200', 'kg_and_tags%5B%5D=Tag%3A686']) assert.ok(seen[0].includes(q), q);
assert.equal(s.results[0].id, '1297975551624764436', 'big id stays exact');
assert.deepEqual([s.results[0].total, s.results[0].per_night, s.results[0].rating, s.results[0].reviews], [990, 141, 4.91, 120]);
assert.deepEqual([s.results[1].total, s.results[1].rating], [1124, null]);
assert.equal(s.next_cursor, 'c2');
assert.equal((await run('airbnb_search', { location: 'x', cursor: 'c2', ...dates })).next_cursor, null);
assert.equal((await run('airbnb_search', { location: 'x', cursor: 'stale', ...dates })).next_cursor, null, 'unknown cursor ends paging');
results = [];
assert.equal((await run('airbnb_search', { location: 'x', ...dates })).count, 0);
page = () => '<html>Bot or Not?</html>';
await assert.rejects(run('airbnb_search', { location: 'x', ...dates }), /bot check/, 'blocked is an error, not zero results');
await assert.rejects(run('airbnb_search', { location: 'x', check_in: '2027-03-17', check_out: '2027-03-10' }), /check_out/);

const l = await run('airbnb_get_listing', { id: '1297975551624764436', ...dates });
assert.equal(l.name, 'Shore thing');
assert.equal(l.total_price, '$990\u00a0CAD');
assert.equal(l.available, true);
assert.deepEqual(l.amenities, ['Kitchen', 'Unavailable: Carbon monoxide alarm']);
assert.deepEqual(l.house_rules, ['Check in after 3:00 p.m.']);
assert.equal(l.description, 'Steps to the\nocean.');
await assert.rejects(run('airbnb_get_listing', { id: '../x', ...dates }), /numeric/);
console.log('ok: airbnb tools');
