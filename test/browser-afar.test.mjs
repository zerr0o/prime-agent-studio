// A page of the browser shown on another device: who may ask, with what, and until when.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { addresses, afarSize, through } from '../lib/browser-afar.mjs';
import { createStudioBrowser } from '../lib/browser-studio.mjs';
import { createLanGateway, hashAccessCode } from '../lib/lan.mjs';
import { fakeBrowserPipe } from './helpers.mjs';

const [CODE, SALT] = ['12345678', 'a'.repeat(32)];
const VIEWER = 'b'.repeat(32);
const SDP = [
  'v=0',
  'a=candidate:1 1 udp 2113937151 3f0c-4d.local 50001 typ host generation 0',
  'a=candidate:2 1 udp 2113937151 192.168.1.9 50002 typ host generation 0',
  'a=candidate:3 1 tcp 1518280447 192.168.1.9 9 typ host tcptype active',
  'a=candidate:4 1 udp 1677729535 81.2.3.4 50003 typ srflx raddr 0.0.0.0 rport 0',
  'm=video 9 UDP/TLS/RTP/SAVPF 102',
  '',
].join('\r\n');
const ROUTES = ['afar-open', 'afar-answer', 'afar-close'];
const size = { w: 900, h: 1200, dpr: 2 };

test('each side is told one address, and nothing else of the network of the other', () => {
  const told = through(SDP, '100.64.0.7');
  assert.deepEqual(told.match(/a=candidate.*/g), [
    'a=candidate:1 1 udp 2113937151 100.64.0.7 50001 typ host generation 0',
    'a=candidate:2 1 udp 2113937151 100.64.0.7 50002 typ host generation 0',
  ]);
  assert.match(told, /^v=0\r\n[^]*m=video 9 UDP\/TLS\/RTP\/SAVPF 102\r\n$/);
  assert.equal(through(SDP, undefined), SDP, 'on this PC itself');
  assert.equal(through(`${'a=candidate:1 1 udp 1 1.2.3.4 5 typ host\r\n'.repeat(500)}`, '10.0.0.1').match(/candidate/g).length, 16);
  for (const bad of [undefined, 5, 'x'.repeat(65537)]) assert.throws(() => through(bad, '10.0.0.1'), { status: 400 });
  const tailscale = { Tailscale: [{ family: 'IPv4', address: '100.64.0.1' }] };
  assert.deepEqual(addresses({ 'x-prime-lan-client': '10.0.0.2', 'x-prime-lan-host': '10.0.0.1' }, tailscale), { here: '10.0.0.1', device: '10.0.0.2' });
  assert.deepEqual(addresses({ 'x-prime-lan-client': '100.64.0.7' }, tailscale), { here: '100.64.0.1', device: '100.64.0.7' });
  assert.deepEqual(addresses({}, tailscale), {});
  for (const bad of [{}, { ...size, w: 199 }, { ...size, h: 4001 }, { ...size, dpr: 9 }, { ...size, w: '900' }, { ...size, h: NaN }])
    assert.throws(() => afarSize(bad), { status: 400 });
});

/** The server and two gateways, as devices reach them. Only the interface of the PC is played. */
async function studio(t, { silent = false } = {}) {
  const asked = [];
  const uploadsFolder = await mkdtemp(join(tmpdir(), 'studio-afar-'));
  let current = null;
  const pipe = fakeBrowserPipe({
    intercept({ op, payload }) {
      if (payload.method === 'DOM.describeNode') return Promise.resolve({ node: { localName: 'input', attributes: ['type', 'file'] } });
      if (op !== 'interface') return;
      asked.push(payload);
      if (silent) return Promise.reject(new Error('no answer'));
      if (payload.action === 'open') {
        const ticket = pipe.offerMount(payload.sid);
        current = ticket;
        return browser.manager.mount(payload.sid, ticket, payload.viewer).then(() => ({ ticket, offer: SDP }));
      }
      if (payload.ticket !== current) return Promise.resolve({ stale: true });
      if (payload.action === 'close') current = null;
      return Promise.resolve({});
    },
  });
  const runs = new Map();
  const browser = createStudioBrowser({
    store: { history: async (id) => ({ id, cwd: '.' }), knowledgeProject: async () => ({}) },
    runs,
    pushEvent() {},
    connectNative: pipe.connectNative,
    lifeline: 60,
    uploadsFolder,
  });
  const json = (response, status, data) => {
    response.writeHead(status, { 'content-type': 'application/json' });
    response.end(JSON.stringify(data));
  };
  const names = new Set();
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    if (req.headers['x-prime-lan-session']) names.add(req.headers['x-prime-lan-session']);
    const readBody = async () => {
      let text = '';
      for await (const chunk of req) text += chunk;
      return JSON.parse(text || '{}');
    };
    browser
      .http({ path: url.pathname, method: req.method, url, req, res, json, readBody })
      .catch((error) => json(res, error.status || 500, { error: error.message }));
  });
  const listen = (one) => new Promise((done) => one.listen(0, '127.0.0.1', done));
  await listen(server);
  const upstreamPort = server.address().port;
  const gateways = [false, true].map((readOnly) =>
    createLanGateway({ host: '127.0.0.1', upstreamPort, config: { readOnly, salt: SALT, codeHash: hashAccessCode(CODE, SALT) } }),
  );
  await Promise.all(gateways.map(listen));
  t.after(async () => {
    for (const one of [...gateways, server]) {
      one.closeAllConnections();
      one.close();
    }
    await browser.close();
    await rm(uploadsFolder, { recursive: true, force: true, maxRetries: 5 });
  });
  async function device(gateway) {
    const base = `http://127.0.0.1:${gateway.address().port}`;
    const login = await fetch(`${base}/lan/login`, { method: 'POST', redirect: 'manual', headers: { origin: base }, body: new URLSearchParams({ code: CODE }) });
    const headers = { cookie: login.headers.get('set-cookie').split(';')[0], origin: base };
    const post = async (action, body, more) => {
      const response = await fetch(`${base}/api/browser/${action}`, {
        method: 'POST',
        headers: { ...headers, 'content-type': 'application/json', ...more },
        body: JSON.stringify({ sessionId: 'chat', ...body }),
      });
      return { status: response.status, ...(await response.json().catch(() => ({}))) };
    };
    return {
      post,
      get: (path) => fetch(base + path, { headers }),
      send: (query, body) =>
        fetch(`${base}/api/browser/upload?${new URLSearchParams({ sessionId: 'chat', ...query })}`, { method: 'POST', headers: { ...headers, 'content-type': 'application/octet-stream' }, body }),
      open: (more) => post('afar-open', { viewer: VIEWER, ...size, ...more }),
      async stream() {
        const stop = new AbortController();
        const response = await fetch(`${base}/api/browser/live-stream`, { headers, signal: stop.signal });
        const reader = response.body.getReader();
        let text = '';
        while (!text.includes('streamId')) text += new TextDecoder().decode((await reader.read()).value);
        const ended = (async () => { for (;;) if ((await reader.read()).done) return; })().catch(() => {});
        return { id: /"streamId":"([^"]+)"/.exec(text)[1], ended, stop: () => stop.abort() };
      },
      logout: () => fetch(`${base}/lan/logout`, { method: 'POST', headers }),
    };
  }
  return { asked, names, browser, pipe, runs, server, upstreamPort, full: gateways[0], reading: gateways[1], device, closes: () => asked.filter((a) => a.action === 'close').length };
}

test('a device in full control gets a pane of its own, by the address it came by', async (t) => {
  const s = await studio(t);
  const tablet = await s.device(s.full);
  const opened = await tablet.open();
  assert.equal(opened.status, 200);
  assert.match(opened.ticket, /^[a-f0-9]{64}$/);
  assert.deepEqual([...new Set(opened.offer.match(/(?<=udp \d+ )\S+/g))], ['127.0.0.1']);
  assert.deepEqual(s.asked[0], { action: 'open', sid: 'chat', viewer: VIEWER, ...size });
  assert.equal((await (await tablet.get('/api/browser/state?sessionId=chat')).json()).afar, VIEWER);
  assert.equal((await tablet.post('afar-answer', { ticket: opened.ticket, answer: SDP })).status, 200);
  assert.deepEqual(s.asked[1].answer.match(/(?<=udp \d+ )\S+/g), ['127.0.0.1', '127.0.0.1']);
  for (const bad of [{ viewer: 'x' }, { viewer: undefined }, { w: 5000 }, { dpr: 0 }]) assert.equal((await tablet.open(bad)).status, 400);
  assert.equal((await tablet.post('afar-answer', { ticket: opened.ticket, answer: 'x'.repeat(70000) })).status, 400);
  for (const ticket of [undefined, 'x', 7]) assert.ok([400, 409].includes((await tablet.post('afar-close', { ticket })).status));
  assert.equal((await tablet.post('afar-close', { ticket: opened.ticket })).status, 200);
  for (const action of ['afar-answer', 'afar-close']) assert.equal((await tablet.post(action, { ticket: opened.ticket, answer: SDP })).status, 409, 'over');
});

test('reading only: refused by the gateway, and by the server without it', async (t) => {
  const s = await studio(t);
  const reader = await s.device(s.reading);
  const body = { viewer: VIEWER, ...size, ticket: 'c'.repeat(64), answer: SDP, streamId: 'x', url: 'https://a.test' };
  for (const action of [...ROUTES, 'watch', 'navigate', 'control', 'tab-new', 'site', 'site-answer', 'choose', 'download-dismiss'])
    assert.equal((await reader.post(action, body)).status, 405, action);
  assert.equal((await reader.send(body, 'x')).status, 405);
  for (const path of ['live-stream', 'download-file']) assert.equal((await reader.get(`/api/browser/${path}`)).status, 404, path);
  const direct = (action, method = 'POST') =>
    fetch(`http://127.0.0.1:${s.upstreamPort}/api/browser/${action}`, {
      method,
      headers: { 'x-prime-lan-read-only': '1' },
      ...(method === 'POST' && { body: JSON.stringify({ sessionId: 'chat', ...body }) }),
    });
  for (const action of [...ROUTES, 'navigate', 'control']) assert.equal((await direct(action)).status, 403, action);
  for (const path of ['live-stream', 'download-file']) assert.equal((await direct(path, 'GET')).status, 403, path);
  assert.deepEqual(s.asked, []);
  // Nor by saying so oneself: the gateway writes these headers.
  const tablet = await s.device(s.full);
  const { ticket } = await tablet.open();
  const other = await s.device(s.full);
  const told = await other.post('afar-close', { ticket }, { 'x-prime-lan-session': 'mine', 'x-prime-lan-client': '6.6.6.6' });
  assert.equal(told.status, 409);
});

test('a ticket is worth nothing in other hands, nor once another device has the page', async (t) => {
  const s = await studio(t);
  const [tablet, phone] = [await s.device(s.full), await s.device(s.full)];
  const free = `_free-${'1'.repeat(32)}`;
  const mine = await tablet.open({ sessionId: free });
  assert.equal(mine.status, 200);
  const go = (device, ticket) => device.post('navigate', { sessionId: free, ticket, url: 'https://a.test' });
  assert.equal((await go(phone, mine.ticket)).status, 409);
  for (const action of ['afar-answer', 'afar-close']) assert.equal((await phone.post(action, { sessionId: free, ticket: mine.ticket, answer: SDP })).status, 409);
  assert.equal((await go(tablet, mine.ticket)).status, 200);
  const next = await phone.open({ sessionId: free, viewer: 'd'.repeat(32) });
  assert.equal(next.status, 200);
  assert.equal((await go(tablet, mine.ticket)).status, 409);
  assert.equal((await go(phone, next.ticket)).status, 200);
  // Its window closed on the device, an independent browser ends; a conversation keeps its pages.
  assert.equal((await tablet.post('end', { sessionId: free, ticket: mine.ticket })).status, 409);
  assert.equal((await phone.post('end', { sessionId: free, ticket: next.ticket })).status, 200);
  assert.deepEqual(s.browser.manager.state(free).tabs, []);
  s.pipe.event('environmentExited', s.pipe.calls.findLast((call) => call.op === 'open'));
  // Out of sight, it was given back, but its tab can still be closed: by such a device alone.
  assert.equal((await go(phone, (await phone.open({ sessionId: free })).ticket)).status, 200);
  assert.equal((await go(phone, undefined)).status, 403);
  assert.equal((await tablet.post('end', { sessionId: free })).status, 200);
  assert.deepEqual(s.browser.manager.state(free).tabs, []);
  assert.equal((await phone.post('end', { ticket: undefined })).status, 404);
  // A pane of this PC is not one of a device.
  const here = s.pipe.offerMount(free);
  await s.browser.manager.mount(free, here);
  assert.equal((await go(phone, here)).status, 409);
});

test('what a page asks for goes to the device that shows it, and to no other', async (t) => {
  const s = await studio(t);
  const [tablet, phone] = [await s.device(s.full), await s.device(s.full)];
  const watching = await tablet.stream();
  const { ticket } = await tablet.open();
  await s.browser.manager.open('chat', '.', 'https://a.test/', { user: true });
  assert.equal((await tablet.post('control', { ticket, control: 'user', tabId: s.browser.manager.state('chat').activeTab })).status, 200);
  s.pipe.event('Page.fileChooserOpened', { backendNodeId: 7, mode: 'selectSingle' });
  await wait(30);
  const { id } = s.browser.manager.state('chat').chooser;
  const piece = { id, index: 0, name: 'a.txt', offset: 0 };
  for (const [other, status] of [[ticket, 409], [undefined, 403]]) {
    for (const action of ['site', 'site-answer', 'site-forget', 'choose', 'download-dismiss'])
      assert.equal((await phone.post(action, { ticket: other, id, choice: 'always' })).status, status, action);
    assert.equal((await phone.send({ ...piece, ...(other && { ticket: other }) }, 'x')).status, status);
  }
  assert.equal((await phone.get(`/api/browser/download-file?${new URLSearchParams({ sessionId: 'chat', ticket, id: 1 })}`)).status, 409);
  assert.equal((await tablet.send({ ...piece, ticket }, Buffer.alloc(8 * 1024 * 1024 + 2))).status, 413);
  for (const bad of [{ index: 1 }, { index: 'x' }, { offset: -1 }, { offset: 0.5 }]) assert.equal((await tablet.send({ ...piece, ticket, ...bad }, 'x')).status, 400);
  assert.equal((await tablet.send({ ...piece, ticket, id: 'other' }, 'x')).status, 409);
  assert.deepEqual(await (await tablet.send({ ...piece, ticket }, 'bonjour')).json(), { size: 7 });
  assert.equal((await tablet.post('choose', { id, ticket })).status, 200);
  const [path] = s.pipe.calls.find(({ method }) => method === 'DOM.setFileInputFiles').params.files;
  assert.equal(await readFile(path, 'utf8'), 'bonjour');
  watching.stop();
});

test('an access taken back ends what the device sees, whatever takes it back', async (t) => {
  for (const [name, takeBack] of [
    ['its session ends', (s, tablet) => tablet.logout()],
    ['another code', (s) => s.full.setAccessCode({ salt: SALT, codeHash: hashAccessCode('87654321', SALT) })],
    ['reading only', (s) => s.full.setReadOnly(true)],
    ['the access is closed', (s) => s.full.disconnectClients()],
  ]) {
    const s = await studio(t);
    const tablet = await s.device(s.full);
    const stream = await tablet.stream();
    assert.equal((await tablet.open()).status, 200);
    await wait(120);
    assert.equal(s.closes(), 0, `${name}: still there while it may look`);
    await takeBack(s, tablet);
    await stream.ended;
    await wait(120);
    assert.equal(s.closes(), 1, name);
  }
});

test('a cut of the network is not a refusal, but a device that never listens is not kept', async (t) => {
  const s = await studio(t);
  const tablet = await s.device(s.full);
  const first = await tablet.stream();
  await tablet.open();
  first.stop();
  await wait(20);
  const second = await tablet.stream();
  await wait(120);
  assert.equal(s.closes(), 0);
  second.stop();
  await wait(120);
  assert.equal(s.closes(), 1);
  await tablet.open();
  await wait(120);
  assert.equal(s.closes(), 2);
});

test('agents and the public interface cannot reach it', async (t) => {
  const s = await studio(t);
  s.runs.set('run', { id: 'run', sessionId: 'chat', browser: true, cwd: '.', status: 'running' });
  for (const action of [...ROUTES, 'browser_afar', 'browser_afar_open'])
    await assert.rejects(s.browser.tool(action, { ownerId: 'run', rootSessionId: 'chat' }, { viewer: VIEWER, ...size }), { status: 400 });
  const tablet = await s.device(s.full);
  for (const path of ROUTES) assert.ok((await tablet.get(`/api/v1/browser/${path}`)).status >= 400);
  assert.deepEqual(s.asked, []);
});

test('a program of this PC that calls the server itself is not a device', async (t) => {
  const s = await studio(t);
  const direct = async (action, name, more) => {
    const response = await fetch(`http://127.0.0.1:${s.upstreamPort}/api/browser/${action}`, {
      method: 'POST',
      headers: name ? { 'x-prime-lan-session': name } : {},
      body: JSON.stringify({ sessionId: `_free-${'1'.repeat(32)}`, viewer: VIEWER, ...size, ticket: 'c'.repeat(64), answer: SDP, ...more }),
    });
    return response.status;
  };
  const tablet = await s.device(s.full);
  await tablet.post('afar-close', { ticket: 'c'.repeat(64) });
  const [name] = s.names;
  assert.match(name, /^[a-f0-9]{32}$/);
  assert.equal(await direct('afar-close', name), 409, 'known while its session is open');
  await tablet.logout();
  const again = await s.device(s.full);
  await again.post('afar-close', { ticket: 'c'.repeat(64) });
  const [, second] = s.names;
  s.full.disconnectClients();
  for (const who of [undefined, 'mine', 'a'.repeat(32), name, second]) for (const action of ROUTES) assert.equal(await direct(action, who), 403, `${action} ${who}`);
  assert.deepEqual(s.asked, []);
  assert.equal(await direct('navigate', undefined, { url: 'https://a.test' }), 403, 'and has no ticket for an independent browser');
});

test('the application closed, silent, or asked too often is said as such', async (t) => {
  const silent = await studio(t, { silent: true });
  assert.equal((await (await silent.device(silent.full)).open()).status, 504);
  const s = await studio(t);
  const tablet = await s.device(s.full);
  const answers = [];
  for (let i = 0; i < 32; i++) answers.push((await tablet.open()).status);
  assert.deepEqual(answers, [...Array(30).fill(200), 429, 429]);
  s.pipe.disconnect();
  const other = await studio(t);
  other.pipe.disconnect();
  assert.equal((await (await other.device(other.full)).open()).status, 503);
});
