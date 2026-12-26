// Self-check: runs the real userscript against fixtures trimmed from real VRBO responses (2026-12-25). No bridge: linkedin/test.mjs covers it.
// Usage: node test.mjs
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';

const nb = '\u00a0';
const card = (id, heading, beds, total, rating, link, deal) => ({
  __typename: 'LodgingCard', id, headingSection: { heading, messages: [{ text: beds }], featuredMessages: [{ text: '7 min drive to the beach' }] },
  summarySections: [{ reviewSummary: rating && { graphic: { text: rating }, subtexts: [{ shoppingProductTitle: { text: '244 reviews' } }] } }],
  priceSection: { __ref: 'Price:' + id },
  cardLink: { resource: { __typename: 'HttpURI', value: link + '?chkin=x&searchId=y' } },
  badges: deal && [{ text: deal }],
  media: [{ image: { url: 'https://media.vrbo.com/lodging/1/2.jpg?impolicy=x' } }],
});
let listings = [
  { __typename: 'PropertySearchListingPlaceholder' },
  { __typename: 'NestedListingContainer', items: [{ text: 'Sechelt' }] }, // destination carousel before the results
  card('33704555', 'Enchanted Woods Cottage', 'Cottage · 3 bedrooms · 3 Queen Beds', 'CA $1,993 total', '9.8', 'https://www.vrbo.com/en-ca/cottage-rental/p616475vb', 'Weekly stay CA $50 off'),
  { __typename: 'SponsoredContentPlacement' },
  card('13350296', 'Madeira Park Oceanview Suites', `House${nb}·${nb}1 bedroom${nb}·${nb}1 Double Bed`, 'CA $1,008 total', null, 'https://www.vrbo.com/en-ca/pdp/lo/13350296'),
  { __typename: 'PropertySearchListingsOverfilteredCard', text: 'Try removing filters to see more properties' },
  card('1', 'Unfiltered padding', 'House', 'CA $9 total', '9', 'https://www.vrbo.com/en-ca/cottage-rental/p1vb'),
];
const state = () => ({
  ROOT_QUERY: {
    'propertySearch:{"criteria":{}}': { dynamicMap: {} }, // the map query has the same prefix
    'propertySearch:{"criteria":{"primary":{}}}': { summary: { resultMessages: [{ text: '2 properties' }] }, 'propertySearchListings({"x":1})': listings },
  },
  'Price:33704555': { lines: [{ text: 'CA $225' }, { text: 'CA $1,993 total' }] },
  'Price:13350296': { lines: [{ text: 'CA $1,008 total' }] },
  'Price:1': { lines: [{ text: 'CA $9 total' }] },
});
let page = () => `<script>window.__APOLLO_STATE__ = JSON.parse(${JSON.stringify(JSON.stringify(state()))});</script>`;
const seen = [];

// Real <main> text of the two listing layouts, trimmed.
const VB = `See all properties
Open photo 1 of 36: A wooden deck
The Enchanted Woods Waterfront Cottage in Secret Cove
Sleeps 6
•
3 bedrooms
Reviews
9.8
Highlights for your 7-night trip
Loved by couples
Popular amenities
Patio
Washer
See all property amenities
Rooms & beds
Bedroom 1
1 Queen Bed
See all rooms and beds details
About this property
The Enchanted Woods Waterfront Cottage in Secret Cove
•A spectacular 3 bedroom cottage.
*If the dates you would like are unavailable, please see our sister property
See more
What guests say
House rules and information
Check-in time starts at 4:00 PM
See more
Cancellation
Full refund if you cancel before Sat, Jan 9
Tell us how we can improve our site
Share feedback
Price
Your dates are available
CA $225
CA $1,993 total
Total includes taxes & fees
Request to book`;
const VB_H2 = ['Photo gallery for The Enchanted Woods Waterfront Cottage in Secret Cove', 'Reviews', 'Highlights for your 7-night trip', 'Popular amenities', 'Rooms & beds', 'About this property', 'What guests say', 'Price'];
const PDP = `Photo gallery for Madeira Park Oceanview Suites
Madeira Park Oceanview Suites
Reviews
9.2
Choose your unit
Change Search
Start date
Our lowest price
Budget Double Room Cabin
CA $1,008 total
Book now
About this property
Madeira Park Oceanview Suites
Close to ecotours.
Policies
Check-in
Check-in start time: 4 PM
What guests say`;
const PDP_H2 = ['Photo gallery for Madeira Park Oceanview Suites', 'Reviews', 'Choose your unit', 'About this property', 'Policies', 'What guests say'];
let listing = { text: VB, h2s: VB_H2, name: 'The Enchanted Woods Waterfront Cottage in Secret Cove', reviews: 'Reviews\n9.8\n9.8 out of 10\nSee all 244 reviews' };
const frame = () => ({
  style: {}, remove() {},
  get contentDocument() {
    return {
      querySelector: s => s === 'main' ? { innerText: typeof listing.text === 'function' ? listing.text() : listing.text }
        : s.includes('content-hotel-title') ? listing.name && { innerText: listing.name }
        : s.includes('reviewsummary') ? { innerText: listing.reviews } : null,
      querySelectorAll: () => listing.h2s.map(innerText => ({ innerText })),
    };
  },
});

const tools = {};
let now = 0;
vm.runInNewContext(readFileSync(new URL('./vrbo-webmcp.user.js', import.meta.url), 'utf8'), {
  document: { modelContext: { registerTool: t => { tools[t.name] = t; } }, createElement: frame, body: { appendChild() {} } },
  navigator: {}, location: { origin: 'https://www.vrbo.com' }, URL, URLSearchParams, console,
  setTimeout: f => { now += 500; f(); }, Date: { now: () => now, parse: Date.parse },
  fetch: async url => (seen.push(url), { ok: true, status: 200, text: async () => page() }),
});
assert.deepEqual(Object.keys(tools), ['vrbo_search', 'vrbo_get_listing']);
const run = async (n, a) => JSON.parse(JSON.stringify(await tools[n].execute(a))); // out of the vm realm
const dates = { check_in: '2027-03-10', check_out: '2027-03-17' };

const s = await run('vrbo_search', { location: 'Sunshine Coast, BC', max_price_per_night: 200, waterfront: true, beachfront: true, ...dates });
for (const q of ['/search?destination=Sunshine+Coast%2C+BC', 'startDate=2027-03-10', 'adults=2', 'nightly_price=0&nightly_price=200', 'location_group=waterfront', 'beach_access_group=on_the_beach']) assert.ok(seen[0].includes(q), q);
assert.deepEqual([s.count, s.matched], [2, 2], 'stops at the overfiltered card, skips carousel and sponsored slots');
const [a, b] = s.results;
assert.deepEqual([a.name, a.type, a.beds, a.total, a.per_night, a.rating, a.reviews, a.deal], ['Enchanted Woods Cottage', 'Cottage', '3 bedrooms, 3 Queen Beds', 1993, 285, 9.8, 244, 'Weekly stay CA $50 off']);
assert.equal(a.url, 'https://www.vrbo.com/en-ca/cottage-rental/p616475vb?chkin=2027-03-10&chkout=2027-03-17&adults=2');
assert.deepEqual([b.type, b.beds, b.rating, b.total_price], ['House', '1 bedroom, 1 Double Bed', null, 'CA $1,008'], 'nbsp separators, no rating');
assert.ok(b.url.startsWith('https://www.vrbo.com/en-ca/pdp/lo/13350296?'));
page = () => '<html>Bot or Not?</html>';
await assert.rejects(run('vrbo_search', { location: 'x', ...dates }), /bot check/, 'blocked is an error, not zero results');
await assert.rejects(run('vrbo_search', { location: 'x', check_in: '2027-03-17', check_out: '2027-03-10' }), /check_out/);

// The price streams in after the rest: "unavailable" in the description must not end the wait early.
let ticks = 0;
listing.text = () => (++ticks < 8 ? VB.slice(0, VB.indexOf('\nPrice')) : VB);
const l = await run('vrbo_get_listing', { url: a.url, ...dates });
assert.ok(ticks >= 8, 'waited for the price');
assert.equal(l.overview, 'Sleeps 6 · 3 bedrooms');
assert.deepEqual([l.rating, l.reviews, l.total_price, l.available], [9.8, 244, 'CA $1,993', true]);
assert.deepEqual(l.highlights, ['Loved by couples']);
assert.deepEqual(l.amenities, ['Patio', 'Washer']);
assert.deepEqual(l.sleeping, ['Bedroom 1', '1 Queen Bed']);
assert.deepEqual(l.house_rules, ['Check-in time starts at 4:00 PM', 'Cancellation', 'Full refund if you cancel before Sat, Jan 9']);
assert.equal(l.description, '•A spectacular 3 bedroom cottage.\n*If the dates you would like are unavailable, please see our sister property');

listing = { text: PDP, h2s: PDP_H2, name: 'Madeira Park Oceanview Suites', reviews: '9.2 out of 10\nSee all 70 reviews' };
const p = await run('vrbo_get_listing', { url: b.url, ...dates });
assert.deepEqual([p.overview, p.total_price, p.available, p.description], [null, 'CA $1,008', true, 'Close to ecotours.']);
assert.deepEqual(p.house_rules, ['Check-in', 'Check-in start time: 4 PM']);

// Real text for a stay under the minimum: no Price section, just a reason.
listing = { ...listing, h2s: VB_H2.filter(h => h !== 'Price'), text: VB.slice(0, VB.indexOf('\nTell us how')) + `
This property requires you to stay at least 2 nights.
See available properties for these dates
View search results
Change Search
Start date` };
const u = await run('vrbo_get_listing', { url: a.url, ...dates });
assert.deepEqual([u.available, u.unavailable_reason, u.total_price], [false, 'This property requires you to stay at least 2 nights.', null]);
assert.deepEqual(u.house_rules, ['Check-in time starts at 4:00 PM', 'Cancellation', 'Full refund if you cancel before Sat, Jan 9']);

listing = { text: '', h2s: [], name: null };
await assert.rejects(run('vrbo_get_listing', { url: b.url, ...dates }), /did not load/);
await assert.rejects(run('vrbo_get_listing', { url: 'https://evil.example/en-ca/pdp/lo/1', ...dates }), /vrbo\.com listing url/);
await assert.rejects(run('vrbo_get_listing', { url: '/en-ca/search', ...dates }), /vrbo\.com listing url/);
console.log('ok: vrbo tools');
