#!/usr/bin/env node
// Stdio MCP server (no dependencies) that relays tool calls to the LinkedIn userscript over localhost.
// Claude Code spawns this; the userscript in your browser long-polls it.
import http from 'node:http';
import readline from 'node:readline';

const PORT = +process.env.LINKEDIN_BRIDGE_PORT || 7391;
let tools = [];
let lastSeen = 0;           // last time a browser tab polled
const waiters = [];         // idle polling responses
const queue = [];           // calls nobody has picked up yet
const pending = new Map();  // id -> {resolve, reject}
let nextId = 1;
let toolsArrived;
const log = (...a) => console.error('[linkedin-bridge]', ...a);
const send = m => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n');

function dispatch() {
  while (queue.length && waiters.length) waiters.shift().end(JSON.stringify(queue.shift()));
}
const body = req => new Promise(r => { let s = ''; req.on('data', d => s += d); req.on('end', () => r(s ? JSON.parse(s) : {})); });

http.createServer(async (req, res) => {
  // A custom header forces a CORS preflight, which we never answer: web pages can't talk to us, only the userscript can.
  if (req.headers['x-bridge'] !== '1') return res.writeHead(403).end();
  lastSeen = Date.now();
  if (req.url === '/hello') {
    const first = !tools.length;
    tools = (await body(req)).tools || [];
    if (first) { toolsArrived?.(); send({ method: 'notifications/tools/list_changed' }); }
    return res.end('{}');
  }
  if (req.url === '/poll') {
    waiters.push(res);
    const t = setTimeout(() => { waiters.splice(waiters.indexOf(res), 1); res.writeHead(204).end(); }, 25000);
    res.on('close', () => { clearTimeout(t); const i = waiters.indexOf(res); if (i >= 0) waiters.splice(i, 1); });
    return dispatch();
  }
  if (req.url === '/result') {
    const { id, result, error } = await body(req);
    const p = pending.get(id);
    pending.delete(id);
    if (p) error ? p.reject(new Error(error)) : p.resolve(result);
    return res.end('{}');
  }
  res.writeHead(404).end();
}).listen(PORT, '127.0.0.1').on('error', e => { log(e.message); process.exit(1); });

function callBrowser(name, args) {
  if (Date.now() - lastSeen > 40000)
    return Promise.reject(new Error('No browser connected. Open a linkedin.com tab in a browser with the "LinkedIn Jobs WebMCP" Tampermonkey script enabled.'));
  return new Promise((resolve, reject) => {
    const id = nextId++;
    const t = setTimeout(() => { pending.delete(id); reject(new Error('Timed out waiting for the browser')); }, 60000);
    pending.set(id, { resolve: v => { clearTimeout(t); resolve(v); }, reject: e => { clearTimeout(t); reject(e); } });
    queue.push({ id, name, args });
    dispatch();
  });
}

async function handle({ id, method, params }) {
  switch (method) {
    case 'initialize':
      return { protocolVersion: params?.protocolVersion || '2025-06-18', capabilities: { tools: { listChanged: true } }, serverInfo: { name: 'linkedin-jobs', version: '0.1' } };
    case 'tools/list':
      if (!tools.length) await new Promise(r => { toolsArrived = r; setTimeout(r, 3000); }); // browser may connect just after we start
      return { tools };
    case 'tools/call':
      try {
        const out = await callBrowser(params.name, params.arguments);
        return { content: [{ type: 'text', text: typeof out === 'string' ? out : JSON.stringify(out) }] };
      } catch (e) { return { isError: true, content: [{ type: 'text', text: e.message }] }; }
    case 'ping': return {};
    default:
      if (id === undefined) return undefined; // notification
      throw Object.assign(new Error('Method not found: ' + method), { code: -32601 });
  }
}

readline.createInterface({ input: process.stdin }).on('line', async line => {
  let m; try { m = JSON.parse(line); } catch { return; }
  try {
    const result = await handle(m);
    if (m.id !== undefined) send({ id: m.id, result });
  } catch (e) { if (m.id !== undefined) send({ id: m.id, error: { code: e.code || -32603, message: e.message } }); }
});
log('listening on 127.0.0.1:' + PORT);
