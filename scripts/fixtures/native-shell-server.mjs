// Disposable backend for test-native-shell.mjs, copied to <temp>/studio/server.mjs only.
import { createServer } from 'node:http';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { nativeEgress } from './lib/browser-native-egress.mjs';
import { nativeBrowserPipe } from './lib/browser-native-pipe.mjs';
const root = process.env.PRIME_STUDIO_DESKTOP_DATA_ROOT;
if (!root.includes('prime-native-shell-') || process.env.PORT === '3088') throw Error('Not a fixture');
const mark = (v) => writeFileSync(join(root, 'result.json'), JSON.stringify(v));
const watchdog = setTimeout(() => process.exit(1), 37000);
setInterval(() => { if (existsSync(join(root, 'stop')) || !existsSync(root)) process.exit(); }, 100).unref();
const a = 'a'.repeat(32), b = 'b'.repeat(32), request = (op, payload = {}, tab = a) => pipe.call(op, tab, 1, payload);
let step = 'mount', denied = 0, ticket, active = '';
let visits = 0; const proxies = new Map();
const site = createServer((_q, res) => { visits++; res.end('<title>fixture</title>'); });
const blocked = createServer((_q, res) => { denied++; res.end('unexpected'); });
for (const s of [site, blocked]) await new Promise(ok => s.listen(0, '127.0.0.1', ok));
const addr = s => `http://127.0.0.1:${s.address().port}`;
const pipe = nativeBrowserPipe(ev => { if (ev.event === 'mount') ticket = ev.params.ticket; });
async function open(tab) {
  const proxy = proxies.get(a) || await nativeEgress(() => [Number(process.env.PORT)]);
  await request('open', { sid: 'shell', projectKey: 'b'.repeat(64), proxyPort: proxy.port }, tab);
  proxies.set(tab, proxy);
  await request('policy/grant', { scope: 'top', origin: addr(site) }, tab);
  await request('activate', {}, tab); active = tab;
}
const cdp = (method, params) => request('cdp', { method, params });
function client() {
  (async () => {
    const invoke = (n, v) => window.__TAURI__.core.invoke(`native_pane_${n}`, v);
    const test = async (path, body = '') => { const r = await fetch('/' + path, { method: 'POST', body }); if (!r.ok) throw Error(path); return r.text(); };
    const bind = binding => ({ binding, epoch: 1 });
    let where = 'mount';
    try {
      let proof; for (let n = 0; n < 100 && !proof; n++) { try { proof = await invoke('mount', { sessionId: 'shell' }); } catch { await new Promise(r => setTimeout(r, 50)); } }
      if (!proof) throw Error('mount unavailable');
      where = 'open'; const a = await test('open', proof);
      const layout = (tab, seq, visible) => invoke('layout', { ...bind(tab), seq, visible, rect: [50, 80, 320, 200] });
      where = 'layout'; await layout(a, 1, true);
      where = 'freeze'; const { data } = await invoke('freeze', bind(a)); if (!data.startsWith('iVBOR')) throw Error();
      await layout(a, 2, false);
      where = 'switch'; const b = await test('switch'); await layout(b, 3, true);
      async function reject(p) { let rejected = false; try { await p; } catch { rejected = true; } if (!rejected) throw Error('not rejected'); }
      where = 'stale'; await reject(layout(a, 4, true)); await reject(layout(b, 2, true));
      where = 'disconnect'; await test('disconnect'); await new Promise(r => setTimeout(r, 200)); await reject(layout(b, 5, true));
      await test('pass');
    } catch { await test('fail', where); }
  })();
}
const server = createServer(async (q, r) => {
  try {
    const path = q.url; if (path === '/api/health') return r.end(JSON.stringify({ service: 'prime-agent-gui', status: 'ok', pid: process.pid, instanceId: process.env.PRIME_AGENT_GUI_INSTANCE }));
    if (path === '/') { r.setHeader('content-type', 'text/html'); return r.end(`<title>Native fixture</title><script>(${client.toString()})()</script>`); }
    if (q.method !== 'POST' || q.headers.origin !== `http://127.0.0.1:${process.env.PORT}`) { r.statusCode = 403; return r.end(); }
    let text = ''; for await (const chunk of q) text += chunk;
    if (path === '/open') {
      if (!ticket || ticket !== text) throw Error('ticket'); ticket = '';
      step = 'open'; await open(a);
      step = 'proxy-only deny'; await cdp('Page.navigate', { url: addr(site) }); await delay(120);
      if (visits) throw Error(step);
      proxies.get(a).set([addr(site)]);
      step = 'proxy-only allow'; await cdp('Page.navigate', { url: addr(site) });
      if (!visits) throw Error(step);
      step = 'evaluate'; const { result } = await cdp('Runtime.evaluate', { expression: `Promise.all([typeof __TAURI_INTERNALS__,fetch('${addr(blocked)}',{mode:'no-cors'}).catch(()=>{})]).then(([ipc])=>ipc)`, awaitPromise: true, returnByValue: true });
      if (result.value !== 'undefined' || denied) throw Error('policy');
      return r.end(active);
    }
    if (path === '/switch') { step = 'second tab'; await open(b); return r.end(active); }
    if (path === '/disconnect') { pipe.close(); return r.end(); }
    if (path === '/pass' || path === '/fail') { mark({ ok: path === '/pass', step: text }); clearTimeout(watchdog); r.end(); return setTimeout(() => process.exit(), 100); }
    r.statusCode = 404; r.end();
  } catch { mark({ ok: false, step }); r.statusCode = 500; r.end(); }
});
server.listen(Number(process.env.PORT), '127.0.0.1');
