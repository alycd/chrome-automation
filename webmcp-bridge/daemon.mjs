#!/usr/bin/env node
// Shared WebMCP bridge, one per machine. Browser userscripts long-poll it (/hello, /poll, /result, tagged ?c=<script name>);
// the per-session MCP shims (mcp.mjs) read the merged tool list and run calls through it (/tools, /changes, /call).
// Started on demand by mcp.mjs; logs one line per call to stdout (mcp.mjs sends that to ~/.webmcp-bridge.log).
import http from 'node:http';

const PORT = +process.env.WEBMCP_BRIDGE_PORT || 7391;
const clients = new Map();  // script name -> { name, tools, lastSeen, waiters, queue }
const pending = new Map();  // call id -> { resolve, reject }
const changeWaiters = [];   // shims waiting for the tool list to change
let version = 0, nextId = 1, lastShim = Date.now();
const IDLE_MS = (+process.env.WEBMCP_BRIDGE_IDLE_MIN || 10) * 60000; // exit after this long with no session attached
const log = (...a) => console.log(new Date().toISOString(), ...a);
const body = req => new Promise(r => { let s = ''; req.on('data', d => s += d); req.on('end', () => r(s ? JSON.parse(s) : {})); });
const clientOf = name => { if (!clients.has(name)) clients.set(name, { name, tools: [], lastSeen: 0, waiters: [], queue: [] }); return clients.get(name); };
const dispatch = c => { while (c.queue.length && c.waiters.length) c.waiters.shift().end(JSON.stringify(c.queue.shift())); };
const bump = () => { version++; changeWaiters.splice(0).forEach(r => r.end(JSON.stringify({ v: version }))); };

function callBrowser(name, args) {
  const c = [...clients.values()].find(c => c.tools.some(t => t.name === name));
  if (!c) return Promise.reject(new Error('Unknown tool: ' + name));
  if (Date.now() - c.lastSeen > 40000)
    return Promise.reject(new Error(`No browser connected for "${c.name}". Open a tab on its site in a browser with that Tampermonkey script enabled.`));
  return new Promise((resolve, reject) => {
    const id = nextId++;
    const t = setTimeout(() => { pending.delete(id); reject(new Error('Timed out waiting for the browser')); }, 60000);
    pending.set(id, { resolve: v => { clearTimeout(t); resolve(v); }, reject: e => { clearTimeout(t); reject(e); } });
    c.queue.push({ id, name, args });
    dispatch(c);
  });
}

http.createServer(async (req, res) => {
  // A custom header forces a CORS preflight, which we never answer: web pages can't talk to us, only userscripts and shims can.
  if (req.headers['x-bridge'] !== '1') return res.writeHead(403).end();
  const u = new URL(req.url, 'http://x');
  const seen = () => { const c = clientOf(u.searchParams.get('c') || 'default'); c.lastSeen = Date.now(); return c; };
  if (['/tools', '/changes', '/call'].includes(u.pathname)) lastShim = Date.now();
  switch (u.pathname) {
    case '/hello': {
      const c = seen(), tools = (await body(req)).tools || [];
      if (JSON.stringify(tools) !== JSON.stringify(c.tools)) { c.tools = tools; bump(); } // also after a userscript update
      return res.end('{}');
    }
    case '/poll': {
      const c = seen();
      c.waiters.push(res);
      const t = setTimeout(() => res.writeHead(204).end(), 25000);
      res.on('close', () => { clearTimeout(t); const i = c.waiters.indexOf(res); if (i >= 0) c.waiters.splice(i, 1); });
      return dispatch(c);
    }
    case '/result': {
      seen();
      const { id, result, error } = await body(req);
      const p = pending.get(id);
      pending.delete(id);
      if (p) error ? p.reject(new Error(error)) : p.resolve(result);
      return res.end('{}');
    }
    case '/tools': return res.end(JSON.stringify({ v: version, tools: [...clients.values()].flatMap(c => c.tools) }));
    case '/changes': { // long-poll: answer as soon as the tool list differs from the caller's version
      if (u.searchParams.get('v') !== String(version)) return res.end(JSON.stringify({ v: version }));
      changeWaiters.push(res);
      const t = setTimeout(() => res.end(JSON.stringify({ v: version })), 25000);
      return void res.on('close', () => { clearTimeout(t); const i = changeWaiters.indexOf(res); if (i >= 0) changeWaiters.splice(i, 1); });
    }
    case '/call': {
      const { name, args } = await body(req), t0 = Date.now();
      try {
        const result = await callBrowser(name, args);
        log('call', name, JSON.stringify(args), 'ok', Date.now() - t0 + 'ms');
        return res.end(JSON.stringify({ result }));
      } catch (e) {
        log('call', name, JSON.stringify(args), 'ERR', e.message);
        return res.end(JSON.stringify({ error: e.message }));
      }
    }
    default: return res.writeHead(404).end();
  }
}).listen(PORT, '127.0.0.1', () => log('listening on 127.0.0.1:' + PORT)).on('error', e => { log(e.message); process.exit(1); }); // EADDRINUSE: another daemon won the race

// Every live session keeps a /changes long-poll open, so no waiter and no shim request for IDLE_MS means no session is left.
setInterval(() => {
  if (!changeWaiters.length && Date.now() - lastShim > IDLE_MS) { log('idle, exiting'); process.exit(0); }
}, Math.min(60000, IDLE_MS)).unref();

process.on('unhandledRejection', e => log('unhandled', e)); // one bad request must not kill the daemon for every session
