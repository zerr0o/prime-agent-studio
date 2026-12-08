import test from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { register } from 'node:module';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createApp } from '../server.mjs';
import { createStudioBrowser } from '../lib/browser-studio.mjs';
import { fakeRuntime, fetchJson, fakeBrowserPipe } from './helpers.mjs';

register('./typebox-hook.mjs', import.meta.url);
test('desktop browser tools and HTTP routes fail closed before native bootstrap or mount', async () => {
  const sid = 'desktop-no-pipe', id = 'run', run = { id, sessionId: sid, browser: true, cwd: '.', status: 'running' };
  const browser = createStudioBrowser({ store: {}, runs: new Map([[id,run]]), connectNative: fakeBrowserPipe({ connected: false }).connectNative });
  const caller = { ownerId: id, rootSessionId: sid };
  const post = (action, data = {}) => browser.http({ path: `/api/browser/${action}`, method: 'POST',
    readBody: () => ({ sessionId: sid, ...data }), json: (_, status, body) => ({ status, body }) });
  try {
    for (const action of ['browser_tabs','browser_tab_new','browser_open','browser_screenshot'])
      await assert.rejects(browser.tool(action, caller, { url: 'about:blank' }), /Native desktop browser unavailable \(pairing\)/);
    await assert.rejects(post('native-retry'), /not paired/);
    await assert.rejects(post('tab-new'), /Native desktop browser unavailable/);
    await assert.rejects(post('navigate', { url: 'about:blank' }), /Native desktop browser unavailable/);
    for (const action of ['fallback', 'input', 'viewport']) await assert.rejects(post(action), { status: 404 });
    assert.equal((await post('native-report', { reason: 'bridge' })).status, 200);
    assert.equal(browser.manager.state(sid).nativeReason, 'bridge');
    assert.deepEqual(browser.manager.state(sid).tabs, []);
  } finally { await browser.close(); }
});
test('native identity gate, composer option, run question, durable domain answer and revocation', { timeout: 35000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'studio-browser-routes-')), cwd = join(root, 'project'), sessionDir = join(root, 'sessions');
  const sid = 'browser-route-test', sessionFile = join(sessionDir, 'existing.jsonl');
  await mkdir(cwd); await mkdir(sessionDir);
  await writeFile(sessionFile, [{ type: 'session', id: sid, cwd, timestamp: '2026-09-04T00:00:00.000Z' }, { type: 'message', id: 'm1', parentId: null, message: { role: 'user', content: 'Fixture' } }].map(e => JSON.stringify(e)).join('\n') + '\n');
  const pipe = fakeBrowserPipe();
  const app = createApp({ sessionDir, agentHome: join(root, 'agent'), dataDir: join(root, 'local'), initialCwd: cwd, runtime: fakeRuntime(), connectNative: pipe.connectNative });
  try {
    await new Promise(r => app.server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${app.server.address().port}`, url = 'https://fixture.test/';
    const api = (path, body) => fetchJson(base, path, body);
    const state = () => api(`/api/browser/state?sessionId=${sid}`);
    assert.equal((await state()).json.enabled, false);
    assert.equal((await api('/api/browser/permission', { sessionId: sid, enabled: true })).status, 200);
    assert.equal((await api('/api/browser/mount', { sessionId: sid, ticket: pipe.offerMount(sid) })).status, 200);
    const patch = (path, body, method = 'PATCH') => fetch(base + path, { method, headers: { 'content-type':'application/json' }, body: JSON.stringify(body) });
    assert.equal((await patch('/api/studio-preferences', { askBeforeNewDomain:true })).status,200);
    const started = (await api('/api/runs', { sessionId: sid, cwd, message: 'web' })).json;
    assert.equal(started.browser, true);
    const invoke = (action, params, sessionId = sid) => new Promise((resolve, reject) => {
      const config = app.computerBridge.config;
      const req = request({ socketPath: config.socketPath, method: 'POST', headers: { authorization: `Bearer ${config.token}` } }, res => {
        let text = ''; res.setEncoding('utf8'); res.on('data', x => text += x); res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(text) }));
      });
      req.on('error', reject); req.end(JSON.stringify({ action, params, identity: { sessionFile, sessionId, cwd } }));
    });
    assert.equal((await invoke('browser_open', { url }, 'forged')).status, 403);
    const result = invoke('browser_open', { url }); let prompt;
    for (let i = 0; !prompt && i < 120; i++) { prompt = app.runs.get(started.id).interactions[0]; if (!prompt) await delay(50); }
    assert.deepEqual(prompt.options, ['Autoriser une fois', 'Toujours pour ce domaine', 'Refuser']);
    const reply = response => api(`/api/runs/${started.id}/interactions`, { id: prompt.id, response });
    assert.equal((await reply({ value: 'write-in' })).status, 400);
    assert.equal((await reply({ value: prompt.options[1] })).status, 200); assert.equal((await result).status, 200);
    assert.equal((await reply({ value: prompt.options[1] })).status, 409);
    assert.deepEqual((await app.store.knowledgeProject(cwd)).browserAllowedHosts, [new URL(url).origin]);
    const tools = new Map(), prev = process.env.PRIME_STUDIO_COMPUTER_USE_CONFIG;
    try {
      process.env.PRIME_STUDIO_COMPUTER_USE_CONFIG = JSON.stringify(app.computerBridge.config);
      (await import('../runtime/studio-browser-extension.mjs')).default({ registerTool(t) { tools.set(t.name, t); } });
    } finally { if (prev === undefined) delete process.env.PRIME_STUDIO_COMPUTER_USE_CONFIG; else process.env.PRIME_STUDIO_COMPUTER_USE_CONFIG = prev; }
    assert.equal(tools.size, 11);
    const ctx = { cwd, sessionManager: { getSessionId: () => sid, getSessionFile: () => sessionFile } };
    const snap = await tools.get('browser_snapshot').execute('t', {}, undefined, undefined, ctx);
    assert.match(snap.content[0].text, /^Untrusted website/); assert.doesNotMatch(snap.content[0].text, /base64/);
    assert.equal(snap.details.count, 1); assert.match(snap.content[0].text, /button "Submit" \[e\d+\]/);
    assert.equal(pipe.calls.some(c => c.op === 'capture'), false);
    const shot = await tools.get('browser_screenshot').execute('t', {}, undefined, undefined, ctx);
    assert.equal(shot.content[1].type, 'image'); assert.equal(shot.content[1].mimeType, 'image/png');
    assert.ok(shot.content[1].data); assert.equal(pipe.calls.filter(c => c.op === 'capture').length, 1);
    await api('/api/browser/control', { sessionId: sid, control: 'user' });
    const waiting = invoke('browser_snapshot', {}); await delay(120);
    await api('/api/browser/permission', { sessionId: sid, enabled: false }); assert.notEqual((await waiting).status, 200);
    assert.equal((await invoke('browser_snapshot', {})).status, 403);
    const after = (await state()).json; assert.equal(after.enabled, false); assert.equal(after.tabs.length,1);
    assert.ok(!pipe.calls.some(c => c.op === 'close'));
    assert.equal((await patch('/api/sessions', {id:sid, archived:true})).status,200);
    assert.deepEqual((await state()).json.tabs, []);
    const environmentExited = () => pipe.event('environmentExited',pipe.calls.findLast(c=>c.op==='open'));
    environmentExited();
    assert.equal((await api('/api/browser/tab-new', {sessionId:sid})).status,409);
    assert.equal((await patch('/api/sessions', {id:sid, archived:false})).status,200);
    await app.browserManager.tabNew(sid,cwd);
    await app.store.applySessionMeta(sid, {archived:true,metaAt:Date.now()+1000});
    assert.deepEqual(app.browserManager.state(sid).tabs,[]);
    environmentExited();
    // Project teardown also releases sessions not currently mounted in a view.
    await app.browserManager.tabNew('hidden-project-session',cwd);
    await app.runtime.controls[0].cancel();
    assert.equal((await patch('/api/projects', {cwd}, 'DELETE')).status,200);
    assert.deepEqual(app.browserManager.state('hidden-project-session').tabs,[]);
  } finally { await app.close(); await rm(root, { force: true, recursive: true, maxRetries: 5 }); }
});
