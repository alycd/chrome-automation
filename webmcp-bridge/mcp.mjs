#!/usr/bin/env node
// Per-session stdio MCP server (what .mcp.json launches). Starts the shared daemon.mjs if it isn't running, then proxies
// tools/list and tools/call to it. Already running is fine: any number of sessions share one daemon.
import { spawn } from 'node:child_process';
import { openSync } from 'node:fs';
import { homedir } from 'node:os';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

const BASE = 'http://127.0.0.1:' + (+process.env.WEBMCP_BRIDGE_PORT || 7391);
const LOG = process.env.WEBMCP_BRIDGE_LOG || homedir() + '/.webmcp-bridge.log';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const send = m => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n');
const api = async (path, body) => (await fetch(BASE + path, { method: body ? 'POST' : 'GET', headers: { 'X-Bridge': '1' }, body: body && JSON.stringify(body) })).json();
const up = () => api('/tools').then(() => true, () => false);

// Tools only exist once a tab has connected, so tell the model what to ask for when they're missing.
const INSTRUCTIONS = 'These tools run inside the user\'s own browser. airbnb_* tools need an open airbnb.ca or airbnb.com tab, vrbo_* tools a vrbo.com tab and linkedin_* tools an open linkedin.com tab, each with its Tampermonkey script enabled. ' +
  'If a tool you need is missing, or a call says no browser is connected, ask the user to open (or reload) that site, then retry.';

async function ensureDaemon() {
  if (await up()) return;
  const out = openSync(LOG, 'a');
  spawn(process.execPath, [fileURLToPath(new URL('./daemon.mjs', import.meta.url))], { detached: true, stdio: ['ignore', out, out] }).unref();
  for (let i = 0; i < 30; i++) { await sleep(100); if (await up()) return; }
  throw new Error('could not start the WebMCP bridge daemon; see ' + LOG);
}

async function handle({ id, method, params }) {
  switch (method) {
    case 'initialize':
      return { protocolVersion: params?.protocolVersion || '2025-06-18', capabilities: { tools: { listChanged: true } }, serverInfo: { name: 'webmcp', version: '0.2' }, instructions: INSTRUCTIONS };
    case 'tools/list': {
      await ensureDaemon();
      let r = await api('/tools');
      for (let i = 0; !r.tools.length && i < 12; i++) { await sleep(250); r = await api('/tools'); } // browser may connect just after the daemon starts
      return { tools: r.tools };
    }
    case 'tools/call': {
      try {
        await ensureDaemon();
        const r = await api('/call', { name: params.name, args: params.arguments });
        if (r.error) throw new Error(r.error);
        return { content: [{ type: 'text', text: typeof r.result === 'string' ? r.result : JSON.stringify(r.result) }] };
      } catch (e) { return { isError: true, content: [{ type: 'text', text: e.message }] }; }
    }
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
}).on('close', () => process.exit(0)); // session ended; the daemon keeps running for the others

// Tell the client when a userscript adds or changes tools, so new scripts show up without restarting the session.
(async function watch() {
  let v = null;
  for (;;) {
    try {
      const r = await api('/changes?v=' + (v ?? ''));
      if (v !== null && r.v !== v) send({ method: 'notifications/tools/list_changed' });
      v = r.v;
    } catch { await sleep(2000); }
  }
})();
