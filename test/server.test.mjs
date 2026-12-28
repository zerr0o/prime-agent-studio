import test from 'node:test';
import assert from 'node:assert/strict';
import { PNG_BASE64 } from '../scripts/fixtures/pixel.mjs';
import { createServer, request } from 'node:http';
import { execFile } from 'node:child_process';
import { mkdtemp, mkdir, readFile, readdir, realpath, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../server.mjs';
import { createChromium } from '../lib/browser-chromium.mjs';
import { commandCatalog } from '../lib/commands.mjs';
import { cwdKey } from '../lib/store.mjs';
import { setTimeout as delay } from 'node:timers/promises';

test('voice routes keep origin protections, read Preferences and never start a model turn', async (t) => {
  const calls = [];
  const voiceDir = await mkdtemp(join(tmpdir(), 'studio-voice-server-'));
  t.after(() => rm(voiceDir, { recursive: true, force: true }));
  await writeFile(
    join(voiceDir, 'auth.json'),
    JSON.stringify({ groq: { type: 'api_key', key: 'voice-fixture-secret' } }),
  );
  const f = await fixture(t, {
    voice: {
      dataDir: voiceDir,
      agentHome: voiceDir,
      env: {},
      fetchImpl: async (url, init) => {
        calls.push({ url, init });
        return Response.json({ text: 'A synthetic voice prompt.' });
      },
    },
  });
  assert.equal((await f.api('/api/voice')).json.enabled, false);
  const settings = await f.api('/api/voice/settings', { method: 'PATCH', body: { provider: 'groq' } });
  assert.equal(settings.status, 200, settings.text);
  assert.equal(settings.json.keySource, 'providers');
  assert.equal(
    (await f.api('/api/voice/settings', { method: 'PATCH', body: { provider: 'x' } })).status,
    400,
  );
  const status = await f.api('/api/voice');
  assert.equal(status.status, 200);
  assert.equal(status.json.enabled, true);
  assert.doesNotMatch(status.text + settings.text, /voice-fixture-secret|api\.groq\.com/);
  const rawBody = Buffer.concat([Buffer.from('OggS'), Buffer.alloc(32)]);
  const request = { method: 'POST', rawBody, headers: { 'Content-Type': 'audio/ogg' } };
  for (const headers of [
    { Origin: 'https://untrusted.example' },
    { 'Sec-Fetch-Site': 'cross-site' },
    { Host: 'untrusted.example' },
  ]) {
    assert.equal(
      (await f.api('/api/voice/transcribe', { ...request, headers: { ...request.headers, ...headers } }))
        .status,
      403,
    );
    assert.equal(
      (await f.api('/api/voice/settings', { method: 'PATCH', body: { provider: '' }, headers })).status,
      403,
    );
  }
  assert.equal(calls.length, 0);
  assert.equal((await f.api('/api/voice/transcribe')).status, 405);
  const response = await f.api('/api/voice/transcribe', request);
  assert.equal(response.status, 200, response.text);
  assert.deepEqual(response.json, { text: 'A synthetic voice prompt.' });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].init.headers.Authorization, 'Bearer voice-fixture-secret');
  assert.equal(f.runtime.controls.length, 0);
  assert.equal((await f.api('/api/voice/transcribe/other', request)).status, 404);
});

test('storage maintenance requires an idle server and blocks new runs and MCP probes until release', async (t) => {
  const desktopRoot = await mkdtemp(join(tmpdir(), 'studio-storage-'));
  t.after(() => rm(desktopRoot, { recursive: true, force: true }));
  await mkdir(join(desktopRoot, 'engine'));
  const lock = join(desktopRoot, 'engine/storage.lock');
  const f = await fixture(t, { desktopRoot });
  const ready = async () => (await f.api('/api/runs?storage=1')).json.storageReady;
  assert.equal(await ready(), false, 'no desktop admission lock');
  await writeFile(lock, '');
  assert.equal(await ready(), true);
  assert.equal((await f.run({ message: 'Not now' })).status, 409);
  assert.equal((await f.api('/api/mcp/test', { method: 'POST', body: { name: 'fake' } })).status, 409);
  assert.equal(f.runtime.controls.length, 0);
  await rm(lock);
  assert.equal((await f.run({ message: 'Allowed' })).status, 201);
  await writeFile(lock, '');
  assert.equal(await ready(), false, 'do not clean during a run');
  f.runtime.controls[0].finish();
});

test('server health and system settings report the packaged release version', async (t) => {
  const { version } = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
  const { api } = await fixture(t);
  assert.equal((await api('/api/health')).json.version, version);
  assert.equal((await api('/api/system')).json.studio, version);
});

test('a server makes the folder of a new project from its name, and a PC shows nothing of a server', async (t) => {
  const [server, pc] = await Promise.all([fixture(t, { desktop: false }), fixture(t, { desktop: true })]);
  const add = ({ api }, cwd) => api('/api/projects', { method: 'POST', body: { cwd } });
  const added = await add(server, 'New site');
  assert.deepEqual([added.status, added.json.cwd], [201, join(server.cwd, 'New site')]);
  assert.equal((await add(server, join(server.cwd, '..', 'elsewhere'))).status, 400, 'only beside the others');
  assert.deepEqual(await readdir(server.cwd), ['New site']);

  for (const cwd of ['New site', join(pc.cwd, 'New site')]) assert.equal((await add(pc, cwd)).status, 400);
  assert.deepEqual(await readdir(pc.cwd), []);
  const page = await readFile(new URL('../index.html', import.meta.url), 'utf8');
  assert.equal((await pc.api('/')).text, page);
  assert.match((await server.api('/')).text, /<html data-server /);
  assert.equal((await pc.api('/api/bootstrap?light=1')).json.preferences.nativeFileOpen, true);
});

test('the browser of a server is for the devices of the user, and its agents have only their own tools', async (t) => {
  const link = { watch: (changed) => changed(true), close() {}, forget() {} };
  const chromium = createChromium({ link, downloads: tmpdir(), memory: join(tmpdir(), 'none', 'habits.json') });
  const { api } = await fixture(t, { desktop: false, chromium });
  assert.match((await api('/')).text, /<html data-server="browser" /);
  const body = { sessionId: `_free-${'a'.repeat(32)}`, viewer: 'b'.repeat(32), w: 800, h: 600, dpr: 1 };
  assert.equal((await api('/api/browser/afar-open', { method: 'POST', body })).status, 403);
});

test('a command that opens a page finds the browser of its conversation', async (t) => {
  const asked = [];
  const tools = createServer(async (req, res) => {
    let text = '';
    for await (const part of req) text += part;
    asked.push([req.headers.authorization, JSON.parse(text)]);
    res.end(JSON.stringify(/refused/.test(text) ? { error: 'Not now.' } : { result: 'Shown.' }));
  });
  await new Promise((done) => tools.listen(0, '127.0.0.1', done));
  t.after(() => tools.close());
  const open = (url, env = { PRIME_STUDIO_TOOLS: `${tools.address().port}:secret`, RLM_SESSION_ID: 'one' }) =>
    new Promise((done) => {
      const script = fileURLToPath(new URL('../docker/open.mjs', import.meta.url));
      execFile(process.execPath, [script, url], { env: { SystemRoot: process.env.SystemRoot, ...env } }, (error, _out, said) => done([error?.code || 0, said]));
    });
  assert.equal((await open('https://github.com/login/device'))[0], 0);
  const request = { session: 'one', tool: 'browser_show', arguments: { url: 'https://github.com/login/device' } };
  assert.deepEqual(asked, [['Bearer secret', request]]);
  assert.match((await open('https://refused.example')).join(' '), /^1 Not now\./);
  for (const refused of [open('/projects/page.html'), open('https://example.com', {})]) assert.equal((await refused)[0], 1);
  assert.equal(asked.length, 2);
});

test('in a container, without a password, only the machine itself gets an answer', async (t) => {
  const { port } = await fixture(t, { address: '0.0.0.0' });
  const from = (localAddress) =>
    new Promise((done, reject) => {
      const req = request({ hostname: '127.0.0.1', port, path: '/api/health', localAddress }, (response) => {
        response.resume();
        done(response.statusCode);
      });
      req.on('error', reject);
      req.end();
    });
  assert.equal(await from('127.0.0.1'), 200);
  assert.equal(await from('127.0.0.2'), 403, 'not another one');
});

test('retired model choices are rejected for messages and defaults without switching to a paid model', async (t) => {
  const runtime = fakeRuntime();
  runtime.getModels = async () => ({
    models: [
      { id: 'openrouter/minimax/minimax-m3:free', provider: 'openrouter', availability: 'unavailable' },
      { id: 'openrouter/minimax/minimax-m3', provider: 'openrouter', availability: 'available' },
    ],
    default: { model: 'openrouter/minimax/minimax-m3:free' },
  });
  const f = await fixture(t, { runtime });
  for (const model of ['', 'openrouter/minimax/minimax-m3:free']) {
    const result = await f.api('/api/runs', { method: 'POST', body: { cwd: f.cwd, message: 'Test', model } });
    assert.equal(result.status, 409);
    assert.equal(runtime.controls.length, 0);
  }
  const changed = await f.api('/api/model-defaults', {
    method: 'POST',
    body: { model: 'openrouter/minimax/minimax-m3:free' },
  });
  assert.equal(changed.status, 409);
  const data = (await f.api('/api/subagent-defaults')).json;
  const child = await f.api('/api/subagent-defaults', {
    method: 'POST',
    body: {
      revision: data.revision,
      policy: { model: 'openrouter/minimax/minimax-m3:free', thinking: '' },
    },
  });
  assert.equal(child.status, 409);
  const paid = await f.api('/api/runs', {
    method: 'POST',
    body: { cwd: f.cwd, message: 'Explicit paid choice', model: 'openrouter/minimax/minimax-m3' },
  });
  assert.equal(paid.status, 201);
  assert.equal(runtime.controls[0].input.model, 'openrouter/minimax/minimax-m3');
});

test('image turns stay refused on text-only models when only a legacy imageModel is saved', async (t) => {
  const png = PNG_BASE64;
  const textId = 'test/text',
    visionId = 'test/vision';
  const runtime = fakeRuntime();
  runtime.getModels = async () => ({
    models: [
      { id: visionId, input: ['text', 'image'], availability: 'available' },
      { id: textId, input: ['text'], availability: 'available' },
    ],
    default: { model: textId },
  });
  const f = await fixture(t, { runtime });
  const images = [{ type: 'image', mimeType: 'image/png', data: png }];
  await writeFile(join(f.agentHome, 'settings.json'), JSON.stringify({ imageModel: visionId }), 'utf8');
  const refused = await f.run({ model: textId, message: 'Look', images });
  assert.equal(refused.status, 400);
  assert.equal(runtime.controls.length, 0, 'Refused images start no run');
  assert.equal('imageModel' in (await f.api('/api/models')).json, false);
});

test('manual catalogue refresh and provider model failures invalidate the cached list', async (t) => {
  const runtime = fakeRuntime(),
    requests = [];
  const original = runtime.getModels;
  runtime.getModels = async (options) => {
    requests.push(options);
    return original();
  };
  const f = await fixture(t, { runtime });
  await f.api('/api/models');
  await f.api('/api/models');
  assert.equal(requests.length, 1);
  assert.equal((await f.api('/api/models/refresh', { method: 'POST', body: {} })).status, 200);
  assert.equal(requests.at(-1).refresh, true);
  const result = await f.api('/api/runs', { method: 'POST', body: { cwd: f.cwd, message: 'Test' } });
  assert.equal(result.status, 201);
  const before = requests.length;
  runtime.controls[0].finish({ status: 'failed', error: '404 This model is unavailable for free.' });
  await until(() => requests.length > before);
  assert.equal(requests.at(-1).refresh, true);
  assert.equal(runtime.controls.length, 1, 'No automatic retry with another model');
});

test('resource folders use the chosen scope and reject unknown sources, scopes and projects', async (t) => {
  const opened = [];
  const f = await fixture(t, {
    openDirectory: async (path) => {
      opened.push(path);
      return { opened: true };
    },
  });
  for (const source of ['skill', 'prompt'])
    for (const scope of ['global', 'project']) {
      const result = await f.api('/api/commands/open-directory', {
        method: 'POST',
        body: { cwd: f.cwd, source, scope, path: f.root },
      });
      assert.equal(result.status, 200, result.text);
      const path = join(
        scope === 'global' ? f.agentHome : join(f.cwd, '.prime', 'agent'),
        source === 'skill' ? 'skills' : 'prompts',
      );
      assert.equal(opened.at(-1), path);
      assert.deepEqual(await readdir(path), []);
    }
  for (const body of [
    { cwd: f.cwd, source: '../secrets', scope: 'global' },
    { cwd: f.cwd, source: 'skill', scope: '../other' },
    { cwd: f.root, source: 'skill', scope: 'project' },
  ])
    assert.ok((await f.api('/api/commands/open-directory', { method: 'POST', body })).status >= 400);
  assert.equal(opened.length, 4);
});

test('project picker returns a selection or cancellation without adding a project', async (t) => {
  let selection = null,
    picked;
  const f = await fixture(t, {
    directoryPicker: {
      pick: async (input) => {
        picked = input;
        return { cwd: selection };
      },
    },
  });
  const before = await f.app.store.overview();
  for (selection of [null, f.root]) {
    const result = await f.api('/api/projects/pick-directory', {
      method: 'POST',
      body: { cwd: f.cwd },
      headers: { 'Accept-Language': 'en' },
    });
    assert.equal(result.status, 200);
    assert.deepEqual(result.json, { cwd: selection });
    assert.equal(picked.cwd, f.cwd);
    assert.equal(picked.title, 'Choose the project folder');
    assert.ok(picked.signal instanceof AbortSignal);
    assert.equal(picked.signal.aborted, false, 'A completed response must not cancel its picker');
  }
  assert.deepEqual((await f.app.store.overview()).projects, before.projects);
});

test('disconnecting a project picker request cancels its helper and allows another request', async (t) => {
  const calls = [];
  const f = await fixture(t, {
    directoryPicker: {
      pick: async (input) => {
        calls.push(input);
        if (calls.length > 1) return { cwd: null };
        return new Promise((done) => {
          input.signal?.addEventListener('abort', () => done({ cwd: null }), { once: true });
        });
      },
    },
  });
  const payload = JSON.stringify({ cwd: f.cwd });
  const client = request({
    hostname: '127.0.0.1',
    port: f.port,
    path: '/api/projects/pick-directory',
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) },
  });
  client.on('error', () => {});
  t.after(() => client.destroy());
  client.end(payload);
  await until(() => calls.length === 1);
  assert.ok(calls[0].signal instanceof AbortSignal);
  assert.equal(calls[0].signal.aborted, false, 'Reading the request body must not cancel the picker');
  client.destroy();
  await until(() => calls[0].signal.aborted);
  const retry = await f.api('/api/projects/pick-directory', { method: 'POST', body: { cwd: f.cwd } });
  assert.equal(retry.status, 200);
  assert.deepEqual(retry.json, { cwd: null });
  assert.equal(calls.length, 2);
  assert.notEqual(calls[0].signal, calls[1].signal);
  assert.equal(calls[1].signal.aborted, false);
});
async function until(check, timeout = 2000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (check()) return;
    await delay(10);
  }
  assert.fail('Timed out waiting for the expected server state.');
}

function fakeRuntime() {
  const controls = [];
  let releaseStartup;
  const runtime = {
    controls,
    closeCalls: 0,
    modelCalls: 0,
    failNext: false,
    deferNext: false,
    async getStatus() {
      return { available: true, version: 'fixture', nodeVersion: process.versions.node };
    },
    async getModels() {
      runtime.modelCalls++;
      return {
        models: [
          {
            id: 'openai/gpt-5.6-luna',
            name: 'Luna',
            provider: 'openai',
            thinkingLevels: ['off', 'low', 'high'],
          },
        ],
        default: { model: 'openai/gpt-5.6-luna', thinking: 'medium' },
      };
    },
    async start(input) {
      if (runtime.failNext) {
        runtime.failNext = false;
        throw new Error('Fixture startup failure');
      }
      let finishDone;
      let finished = false;
      const done = new Promise((resolveDone) => {
        finishDone = resolveDone;
      });
      const control = {
        input,
        cancelCalls: 0,
        done,
        emit(event) {
          input.onEvent(event);
        },
        finish(result = { status: 'completed', code: 0 }, emit = true) {
          if (finished) return;
          finished = true;
          if (emit) input.onEvent({ kind: 'done', ...result });
          finishDone(result);
        },
        async cancel() {
          control.cancelCalls++;
          control.finish({ status: 'stopped', code: 130 });
          return done;
        },
      };
      controls.push(control);
      if (runtime.deferNext) {
        runtime.deferNext = false;
        await new Promise((done) => {
          releaseStartup = done;
        });
      }
      return control;
    },
    releaseStartup() {
      releaseStartup?.();
    },
    async close() {
      runtime.closeCalls++;
      runtime.releaseStartup();
      await Promise.all(controls.map((control) => control.cancel()));
    },
  };
  return runtime;
}

async function fixture(t, extraOptions = {}) {
  const root = await mkdtemp(join(tmpdir(), 'prime-studio-server-'));
  const cwd = join(root, 'project é');
  const sessionDir = join(root, 'sessions');
  const dataDir = join(root, 'local');
  const agentHome = join(root, 'agent');
  await Promise.all([mkdir(cwd), mkdir(sessionDir), mkdir(agentHome)]);
  await writeFile(
    join(sessionDir, '2026-native-session.jsonl'),
    [
      { type: 'session', id: 'native-session', cwd, timestamp: '2026-09-04T00:00:00.000Z' },
      {
        type: 'message',
        id: 'initial-message',
        parentId: null,
        message: { role: 'user', content: 'Existing conversation' },
      },
    ]
      .map((entry) => JSON.stringify(entry))
      .join('\n') + '\n',
  );
  const runtime = fakeRuntime();
  const app = createApp({ agentHome, sessionDir, dataDir, initialCwd: cwd, runtime, ...extraOptions });
  await new Promise((done) => app.server.listen(0, '127.0.0.1', done));
  const port = app.server.address().port;
  let closed = false;
  async function close() {
    if (!closed) {
      closed = true;
      await app.close();
    }
  }
  t.after(async () => {
    await close();
    assert.equal(dirname(resolve(root)), resolve(tmpdir()));
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  function api(path, { method = 'GET', body, rawBody, headers = {} } = {}) {
    return new Promise((done, reject) => {
      const payload = rawBody !== undefined ? rawBody : body !== undefined ? JSON.stringify(body) : undefined;
      const outgoing = {
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(payload !== undefined ? { 'Content-Length': Buffer.byteLength(payload) } : {}),
        ...headers,
      };
      const req = request({ hostname: '127.0.0.1', port, path, method, headers: outgoing }, (response) => {
        let text = '';
        response.setEncoding('utf8');
        response.on('data', (chunk) => {
          text += chunk;
        });
        response.on('error', reject);
        response.on('end', () => {
          let json;
          try {
            json = JSON.parse(text);
          } catch {
            /* Static/SSE response. */
          }
          done({ status: response.statusCode, headers: response.headers, text, json });
        });
      });
      req.on('error', reject);
      req.end(payload);
    });
  }
  async function run(body = {}) {
    return api('/api/runs', { method: 'POST', body: { cwd, message: 'Fixture prompt', ...body } });
  }
  async function sse(runId, path = `/api/runs/${runId}/events`, headers = {}) {
    return new Promise((done, reject) => {
      const events = [];
      const req = request({ hostname: '127.0.0.1', port, path, headers }, (response) => {
        let pending = '';
        response.setEncoding('utf8');
        response.on('data', (chunk) => {
          pending += chunk;
          let boundary;
          while ((boundary = pending.indexOf('\n\n')) !== -1) {
            const frame = pending.slice(0, boundary);
            pending = pending.slice(boundary + 2);
            const data = frame.split('\n').find((line) => line.startsWith('data: '));
            // On a connection shared by several runs, the event is named after its run.
            const run = frame.match(/^event: (.*)$/m)?.[1];
            if (data) events.push({ ...JSON.parse(data.slice(6)), ...(run && { run }) });
          }
        });
        response.on('error', () => {});
        done({ req, response, events });
      });
      req.on('error', reject);
      req.end();
    });
  }
  return { root, cwd, agentHome, sessionDir, runtime, app, port, api, run, sse, close };
}

function decodeEvents(text) {
  return text
    .split('\n')
    .filter((line) => line.startsWith('data: '))
    .map((line) => JSON.parse(line.slice(6)));
}

test('slash API rejects unknown and malformed commands before a runtime can start', async (t) => {
  const catalog = commandCatalog({
    builtins: [{ name: 'goal' }, { name: 'compact' }],
    commands: [{ name: 'skill:example', source: 'skill' }],
  });
  const f = await fixture(t, { commands: { list: async () => catalog } });
  assert.deepEqual(
    (await f.api(`/api/commands?cwd=${encodeURIComponent(f.cwd)}`)).json,
    JSON.parse(JSON.stringify(catalog)),
  );
  for (const message of ['/share', '/unknown', '/settings', '/compact keep\nthis']) {
    assert.equal((await f.run({ message })).status, 400);
  }
  assert.equal(f.runtime.controls.length, 0);
  assert.equal((await f.run({ message: '/goal status' })).status, 201);
  assert.equal(f.runtime.controls[0].input.message, '/goal status');
});

test('a run shows its goal to every client and its end tells what became of the goal', async (t) => {
  const pushed = [];
  const f = await fixture(t, {
    commands: { list: async () => commandCatalog({ builtins: [{ name: 'goal' }] }) },
    pushService: { notify: async (kind, { outcome }) => void pushed.push([kind, outcome]) },
  });
  const objective = 'Première ligne\n- deuxième';
  const refused = await f.run({
    message: `/goal ${objective}`,
    files: [{ name: 'a.txt', data: Buffer.from('x').toString('base64') }],
  });
  assert.equal(refused.status, 400, 'a goal takes no attachment');
  const started = (await f.run({ message: `/goal ${objective}` })).json;
  const control = f.runtime.controls[0];
  assert.equal(control.input.message, `/goal ${objective}`);
  assert.deepEqual([started.goal.status, started.goal.objective], ['active', objective]);
  const goal = { ...started.goal, id: 'g1', continuations: 2 };
  control.emit({ kind: 'goal', goal });
  assert.deepEqual((await f.api('/api/runs')).json.runs[0].goal, goal);
  control.emit({ kind: 'goal', goal: { ...goal, status: 'complete' } });
  control.finish();
  await f.run({ message: `/goal ${objective}` });
  f.runtime.controls[1].emit({ kind: 'goal', goal: { ...goal, status: 'paused', idle: true } });
  f.runtime.controls[1].finish();
  await f.run({ message: `/goal ${objective}` });
  f.runtime.controls[2].emit({ kind: 'goal', goal: { ...goal, status: 'error', error: 'boom' } });
  f.runtime.controls[2].finish({ status: 'failed', code: 1, error: 'boom' });
  const plain = (await f.run()).json;
  assert.equal('goal' in plain, false);
  f.runtime.controls[3].finish();
  assert.deepEqual(pushed, [
    ['turnComplete', 'goalComplete'],
    ['turnComplete', 'goalIdle'],
    ['turnComplete', 'goalError'],
    ['turnComplete', undefined],
  ]);
  const { events } = (await f.api('/api/desktop-notifications?after=0')).json;
  assert.deepEqual(events.map((event) => event.status), ['goalComplete', 'goalIdle', 'goalError', 'completed']);
});

test('native folder opening accepts unregistered folders and removal never stops an active agent', async (t) => {
  const opened = [];
  const f = await fixture(t, {
    openDirectory: async (cwd) => {
      opened.push(cwd);
      return { opened: true };
    },
  });
  assert.equal((await f.api('/api/projects/open', { method: 'POST', body: { cwd: f.root } })).status, 200);
  assert.deepEqual(opened, [await realpath(f.root)]);
  assert.equal((await f.api('/api/projects/open', { method: 'POST', body: { cwd: f.cwd } })).status, 200);
  assert.deepEqual(opened, [await realpath(f.root), await realpath(f.cwd)]);
  await f.run();
  assert.equal((await f.api('/api/projects', { method: 'DELETE', body: { cwd: f.cwd } })).status, 409);
  assert.equal(f.runtime.controls[0].cancelCalls, 0);
  f.runtime.controls[0].finish();
  assert.equal((await f.api('/api/runs')).json.runs.length, 0);
  assert.equal((await f.api('/api/projects', { method: 'DELETE', body: { cwd: f.cwd } })).status, 200);
  assert.equal((await f.api('/api/overview')).json.projects.length, 0);
  assert.equal((await f.api('/api/history?id=native-session')).status, 200);
});

test('native folder reveal works inside worktrees without requiring registration and rejects missing paths', async (t) => {
  const opened = [];
  const worktrees = {};
  const f = await fixture(t, {
    openDirectory: async (path) => {
      opened.push(path);
      return { opened: true };
    },
    worktrees,
  });
  const taskPath = join(f.root, 'managed', 'task-1');
  await mkdir(join(taskPath, 'docs'), { recursive: true });
  Object.assign(worktrees, {
    managedRoot: join(f.root, 'managed'),
    findByPath: async ({ path }) => (cwdKey(path) === cwdKey(taskPath) ? { id: 'task-1' } : null),
    inspect: async () => ({ worktree: { path: taskPath, projectCwd: f.cwd }, task: { id: 'task-1' } }),
  });
  assert.equal(
    (await f.api('/api/projects/open', { method: 'POST', body: { cwd: taskPath, path: 'docs' } })).status,
    200,
  );
  assert.deepEqual(opened, [await realpath(join(taskPath, 'docs'))]);
  assert.equal((await f.api('/api/projects/open', { method: 'POST', body: { cwd: taskPath } })).status, 200);
  assert.deepEqual(opened, [await realpath(join(taskPath, 'docs')), await realpath(taskPath)]);
  // Missing folders still fail without launching anything.
  assert.equal(
    (
      await f.api('/api/projects/open', {
        method: 'POST',
        body: { cwd: join(f.root, 'unknown'), path: 'docs' },
      })
    ).status,
    404,
  );
  assert.equal(opened.length, 2);
});

test('SSE disconnect preserves execution and Last-Event-ID replays only unseen events', async (t) => {
  const { app, runtime, api, run, sse } = await fixture(t);
  const started = await run();
  assert.equal(started.status, 201);
  const id = started.json.id;
  const control = runtime.controls[0];
  const stream = await sse(id);
  control.emit({ kind: 'session', sessionId: 'new-native-session' });
  control.emit({ kind: 'text', delta: 'First chunk' });
  await until(() => stream.events.length === 2);
  stream.req.destroy();
  await until(() => app.runs.get(id).clients.size === 0);
  assert.equal(control.cancelCalls, 0);
  assert.equal((await api('/api/runs')).json.runs[0].status, 'running');
  control.emit({ kind: 'text', delta: 'After disconnect' });
  control.finish();
  const replay = await api(`/api/runs/${id}/events`, { headers: { 'Last-Event-ID': '2' } });
  assert.match(replay.headers['content-type'], /text\/event-stream/);
  assert.deepEqual(
    decodeEvents(replay.text).map((event) => [event.seq, event.kind]),
    [
      [3, 'text'],
      [4, 'done'],
    ],
  );
  assert.equal((await api('/api/runs')).json.runs.length, 0);
  assert.equal(app.runs.get(id).status, 'completed');
  assert.equal(app.runs.get(id).clients.size, 0);
});

test('one connection follows several runs, each from where the page left it', async (t) => {
  const { app, runtime, api, run, sse } = await fixture(t);
  const [first, second] = [(await run()).json.id, (await run()).json.id];
  const [one, two] = runtime.controls;
  one.emit({ kind: 'text', delta: 'Already seen' });
  one.emit({ kind: 'text', delta: 'Missed' });
  const { req, events } = await sse(null, `/api/runs/events?runs=${first}:1,${second},0-0`);
  await until(() => events.length === 2);
  one.finish();
  two.emit({ kind: 'text', delta: 'Still followed' });
  await until(() => events.length === 4);
  assert.deepEqual(
    events.map((event) => [event.run, event.kind, event.delta]),
    [
      [first, 'text', 'Missed'],
      ['0-0', 'unknown_run', undefined],
      [first, 'done', undefined],
      [second, 'text', 'Still followed'],
    ],
  );
  req.destroy();
  await until(() => app.runs.get(second).clients.size === 0);
  assert.equal((await api('/api/runs')).json.runs[0].status, 'running');
});

test('a page takes what it missed in one piece, and only the end of a long run', async (t) => {
  const { app, runtime, run, sse } = await fixture(t);
  const id = (await run()).json.id;
  const [control] = runtime.controls;
  const say = (role, text, timestamp) => {
    control.emit({ kind: 'message_start', role });
    control.emit({ kind: 'message', message: { role, text, timestamp } });
  };
  control.emit({ kind: 'session', sessionId: 'new-native-session' });
  say('user', 'Request', 100);
  for (let n = 1; n <= 4; n++) {
    say('assistant', `Step ${n}`, 100 + n);
    control.emit({ kind: 'tool_end', id: `t${n}`, result: 'r'.repeat(100_000) });
  }
  const alone = `/api/runs/${id}/events?after=`;
  const shared = `/api/runs/events?runs=${id}:`;
  const seen = {};
  const streams = [];
  for (const [name, path] of Object.entries({
    recent: `${alone}0&replay=recent`,
    whole: `${alone}0&replay=whole`,
    nothing: `${alone}15&replay=recent`,
    canvas: `${shared}0:recent`,
    little: `${shared}9:recent`,
    plain: `${alone}0`,
  })) {
    const stream = await sse(null, path);
    streams.push(stream);
    await until(() => stream.events.length);
    seen[name] = stream.events;
  }
  const steps = ({ events }) => events.flatMap(({ message }) => message?.text ?? []);
  assert.deepEqual([seen.recent.length, seen.recent[0].kind, seen.recent[0].truncated, seen.recent[0].from], [1, 'replay', true, 104]);
  assert.deepEqual(steps(seen.recent[0]), ['Step 4']);
  assert.equal(seen.recent[0].sessionId, 'new-native-session', 'announced before what is sent');
  // All of it comes in pieces, each with its place: a connection that breaks goes on after the last one.
  await until(() => seen.whole.length === 2);
  assert.deepEqual(seen.whole.map(({ kind, truncated }) => [kind, truncated]), Array(2).fill(['replay', false]));
  assert.deepEqual(seen.whole.flatMap(steps), ['Request', 'Step 1', 'Step 2', 'Step 3', 'Step 4']);
  const rest = await sse(null, `${alone}0&replay=whole`, { 'Last-Event-ID': String(seen.whole[0].events.at(-1).seq) });
  streams.push(rest);
  await until(() => rest.events.length);
  assert.deepEqual(rest.events[0].events, seen.whole[1].events);
  assert.deepEqual([seen.nothing[0].truncated, seen.nothing[0].events], [false, []]);
  assert.deepEqual(steps(seen.canvas[0]), ['Step 4']);
  assert.deepEqual([seen.little[0].truncated, steps(seen.little[0])], [false, ['Step 3', 'Step 4']]);
  assert.deepEqual(seen.plain.map(({ kind }) => kind).slice(0, 2), ['session', 'message_start'], 'as before for the others');
  // Then live, one by one.
  say('assistant', 'Step 5', 105);
  await until(() => seen.recent.length === 3 && seen.canvas.length === 3);
  assert.equal(seen.recent[2].message.text, 'Step 5');
  for (const { req } of streams) req.destroy();
  await until(() => app.runs.get(id).clients.size === 0);
});

test('simultaneous resumes lock one native session and terminal completion releases it', async (t) => {
  const { runtime, api, run } = await fixture(t);
  const attempts = await Promise.all([
    run({ sessionId: 'native-session' }),
    run({ sessionId: 'native-session' }),
  ]);
  assert.deepEqual(attempts.map((result) => result.status).sort(), [201, 409]);
  assert.equal(runtime.controls.length, 1);
  assert.match(runtime.controls[0].input.sessionFile, /2026-native-session\.jsonl$/);
  runtime.controls[0].finish({ status: 'failed', code: 1, error: 'Fixture provider error' });
  assert.equal((await api('/api/runs')).json.runs.length, 0);
  assert.equal((await run({ sessionId: 'native-session' })).status, 201);
});

test('startup failure releases session ownership and done results finish a run without an emitted terminal event', async (t) => {
  const { app, runtime, run } = await fixture(t);
  runtime.failNext = true;
  const failed = await run({ sessionId: 'native-session' });
  assert.equal(failed.status, 503);
  assert.match(failed.json.error, /Fixture startup failure/);
  assert.equal(app.runs.size, 0);
  const retry = await run({ sessionId: 'native-session' });
  assert.equal(retry.status, 201);
  runtime.controls[0].finish({ status: 'failed', code: 1, error: 'Failure through done' }, false);
  await until(() => app.runs.get(retry.json.id).finished);
  assert.equal(app.runs.get(retry.json.id).error, 'Failure through done');
  assert.equal((await run({ sessionId: 'native-session' })).status, 201);
});

test('concurrent new-session requests cannot bypass the eight active run limit', async (t) => {
  const { runtime, run } = await fixture(t);
  const attempts = await Promise.all(Array.from({ length: 10 }, () => run()));
  assert.equal(attempts.filter((result) => result.status === 201).length, 8);
  assert.equal(attempts.filter((result) => result.status === 429).length, 2);
  assert.equal(runtime.controls.length, 8);
});

test('stop requested during asynchronous startup is honored once the handle is available', async (t) => {
  const { app, runtime, api, run } = await fixture(t);
  runtime.deferNext = true;
  const pending = run();
  await until(() => runtime.controls.length === 1);
  const id = [...app.runs.keys()][0];
  const stopping = api(`/api/runs/${id}/stop`, { method: 'POST' });
  await until(() => app.runs.get(id).status === 'stopping');
  runtime.releaseStartup();
  assert.equal((await pending).status, 201);
  assert.equal((await stopping).status, 200);
  await until(() => app.runs.get(id).finished);
  assert.equal(runtime.controls[0].cancelCalls, 1);
  assert.equal(app.runs.get(id).status, 'stopped');
});

test('request validation rejects incorrect types, traversal and a session from another folder', async (t) => {
  const { root, cwd, runtime, run, api } = await fixture(t);
  const invalid = [
    { cwd: 'relative' },
    { cwd: 2 },
    { cwd: join(root, 'missing') },
    { message: false },
    { message: '   ' },
    { model: {} },
    { model: 'bad\nmodel' },
    { thinking: {} },
    { thinking: false },
    { sessionId: '../secrets' },
    { sessionId: false },
    { sessionId: 0 },
  ];
  for (const body of invalid) assert.equal((await run(body)).status, 400, JSON.stringify(body));
  const other = join(root, 'other');
  await mkdir(other);
  assert.equal((await run({ cwd: other, sessionId: 'native-session' })).status, 409);
  assert.equal(runtime.controls.length, 0);
  assert.equal((await api('/api/history?id=..%2Fsecrets')).status, 400);
  assert.equal(
    (
      await api('/api/runs', {
        method: 'POST',
        rawBody: '[]',
        headers: { 'Content-Type': 'application/json' },
      })
    ).status,
    400,
  );
  assert.equal(
    (
      await api('/api/runs', {
        method: 'POST',
        rawBody: 'bad json',
        headers: { 'Content-Type': 'application/json' },
      })
    ).status,
    400,
  );
  assert.equal(
    (await api('/api/runs', { method: 'POST', rawBody: 'text', headers: { 'Content-Type': 'text/plain' } }))
      .status,
    415,
  );
  assert.equal(
    (await api('/api/runs', { method: 'POST', body: { cwd, message: 'x'.repeat(530000) } })).status,
    413,
  );
  assert.equal((await api('/api/projects', { method: 'POST', body: { cwd, pinned: 'yes' } })).status, 400);
});

test('model configuration and native main-agent default stay local, hide credentials and refresh the catalog', async (t) => {
  const f = await fixture(t);
  assert.equal((await f.api('/api/models')).status, 200);
  assert.equal(f.runtime.modelCalls, 1);

  const initial = await f.api('/api/model-config');
  assert.equal(initial.status, 200);
  assert.equal(initial.json.models.length, 0);
  assert.equal('presets' in initial.json, false);

  const configured = await f.api('/api/model-config', {
    method: 'POST',
    body: {
      provider: 'fixture-provider',
      providerName: 'Fixture provider',
      id: 'fixture-model',
      name: 'Fixture model',
      api: 'openai-responses',
      baseUrl: 'https://models.example.test/v1',
      credentialEnv: 'FIXTURE_API_KEY',
      reasoning: true,
      input: ['text', 'image'],
      contextWindow: 128000,
      maxTokens: 16384,
    },
  });
  assert.equal(configured.status, 200);
  assert.equal(configured.json.models[0].id, 'fixture-model');
  assert.doesNotMatch(configured.text, /apiKey|fixture-secret/);
  assert.equal(f.runtime.modelCalls, 2);
  const modelsFile = JSON.parse(await readFile(join(f.agentHome, 'models.json'), 'utf8'));
  assert.equal(modelsFile.providers['fixture-provider'].apiKey, 'FIXTURE_API_KEY');

  const removed = await f.api('/api/model-config', {
    method: 'DELETE',
    body: { provider: 'fixture-provider', id: 'fixture-model' },
  });
  assert.equal(removed.status, 200);
  assert.equal(removed.json.models.length, 0);
  assert.equal(f.runtime.modelCalls, 3);

  const defaults = await f.api('/api/model-defaults');
  assert.deepEqual(defaults.json, {
    mainModel: '',
    subagents: { mode: 'inherit', configurable: false },
  });
  const changed = await f.api('/api/model-defaults', {
    method: 'POST',
    body: { model: 'openai/gpt-5.6-luna' },
  });
  assert.equal(changed.status, 200);
  assert.equal(changed.json.mainModel, 'openai/gpt-5.6-luna');
  assert.deepEqual(changed.json.subagents, { mode: 'inherit', configurable: false });
  assert.equal(f.runtime.modelCalls, 4);
  const settings = JSON.parse(await readFile(join(f.agentHome, 'settings.json'), 'utf8'));
  assert.equal(settings.defaultProvider, 'openai');
  assert.equal(settings.defaultModel, 'gpt-5.6-luna');

  const unavailable = await f.api('/api/model-defaults', {
    method: 'POST',
    body: { model: 'invented/not-real' },
  });
  assert.equal(unavailable.status, 400);

  const unsafe = await f.api('/api/model-config', {
    method: 'POST',
    body: {
      provider: 'unsafe',
      id: 'model',
      name: 'Unsafe',
      api: 'openai-responses',
      baseUrl: 'https://user:secret@example.test/v1',
      credentialEnv: 'UNSAFE_API_KEY',
      reasoning: false,
      input: ['text'],
      contextWindow: 1000,
      maxTokens: 100,
    },
  });
  assert.equal(unsafe.status, 400);
});

test('subagent settings validate catalog, thinking and project scope without changing native settings or stopping runs', async (t) => {
  const f = await fixture(t);
  const original = await readFile(join(f.agentHome, 'settings.json')).catch(() => null);
  let data = (await f.api('/api/subagent-defaults')).json;
  const request = (policy, extra = {}) =>
    f.api('/api/subagent-defaults', { method: 'POST', body: { revision: data.revision, policy, ...extra } });
  const policy = { model: 'openai/gpt-5.6-luna', thinking: 'high' };
  const changed = await request(policy);
  assert.equal(changed.status, 200);
  data = changed.json;
  assert.deepEqual(data.global, policy);
  assert.equal((await request({ ...policy, thinking: 'xhigh' })).status, 400);
  assert.equal((await request({ ...policy, model: 'unavailable/model' })).status, 400);
  assert.equal((await request(policy, { cwd: 12 })).status, 400);
  assert.equal((await request(policy, { cwd: join(f.cwd, 'unknown') })).status, 404);
  const custom = await request({ model: '', thinking: 'low' }, { cwd: f.cwd });
  assert.equal(custom.status, 200);
  data = custom.json;
  assert.deepEqual(data.effective, { model: '', thinking: 'low' });
  const clear = await request(null, { cwd: f.cwd });
  assert.deepEqual(clear.json.effective, policy);
  assert.equal(clear.json.project, null);
  assert.deepEqual(await readFile(join(f.agentHome, 'settings.json')).catch(() => null), original);
  assert.equal(f.runtime.controls.length, 0);
});

test('local API rejects hostile Host, Origin and cross-site requests while allowing its own origin', async (t) => {
  const { api, port } = await fixture(t);
  for (const headers of [
    { Host: 'attacker.example' },
    { Host: 'localhost.attacker.example' },
    { Origin: 'https://attacker.example' },
    { 'Sec-Fetch-Site': 'cross-site' },
    { Host: `127.0.0.1:${port}`, Origin: 'null' },
  ])
    assert.equal((await api('/api/health', { headers })).status, 403);
  const valid = await api('/api/health', { headers: { Origin: `http://127.0.0.1:${port}` } });
  assert.equal(valid.status, 200);
  assert.equal(valid.json.service, 'prime-agent-gui');
  assert.equal(valid.headers['x-frame-options'], 'DENY');
  assert.match(valid.headers['content-security-policy'], /frame-ancestors 'none'/);
});

test('static allowlist keeps server code, settings and traversal targets private', async (t) => {
  const { api } = await fixture(t);
  for (const path of [
    '/server.mjs',
    '/lib/store.mjs',
    '/.local/workspace.json',
    '/scripts/start-server.mjs',
    '/node_modules/dompurify/package.json',
    '/public/%2e%2e%2fserver.mjs',
    '/public/..%5cserver.mjs',
    '/public/%00',
  ]) {
    assert.equal((await api(path)).status, 404, path);
  }
  const history = await api('/api/history?id=native-session');
  assert.equal(history.status, 200);
  assert.equal('file' in history.json, false);
  const head = await api('/', { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(head.text, '');
});

test('server close cancels owned executions and closes open SSE clients', async (t) => {
  const { runtime, app, run, sse, close } = await fixture(t);
  const started = await run();
  const stream = await sse(started.json.id);
  await close();
  assert.equal(runtime.closeCalls, 1);
  assert.equal(runtime.controls[0].cancelCalls, 1);
  assert.equal(app.runs.get(started.json.id).status, 'stopped');
  assert.equal(app.server.listening, false);
  await until(() => stream.response.destroyed || stream.response.complete);
});

test('a commit message suggestion comes from the default model, outside any conversation', async (t) => {
  const asked = [];
  const f = await fixture(t);
  f.runtime.complete = async (request) => {
    asked.push(request);
    return 'chore: met à jour la version';
  };
  await writeFile(join(f.cwd, 'package.json'), '{"version":"1.0.0"}\n');
  const git = (args) =>
    new Promise((done, fail) =>
      execFile('git', args, { cwd: f.cwd, windowsHide: true }, (error) => (error ? fail(error) : done())),
    );
  await git(['init', '-q']);
  await git(['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'init']);
  const suggest = () =>
    f.api('/api/project-git/suggest-message', {
      method: 'POST',
      body: { cwd: f.cwd, paths: ['package.json'] },
    });
  assert.equal((await suggest()).status, 409);
  await writeFile(
    join(f.agentHome, 'settings.json'),
    JSON.stringify({ defaultProvider: 'fixture', defaultModel: 'writer' }),
  );
  const result = await suggest();
  assert.equal(result.status, 200, JSON.stringify(result.json));
  assert.equal(result.json.message, 'chore: met à jour la version');
  assert.equal(asked.length, 1);
  assert.equal(asked[0].model, 'fixture/writer');
  assert.match(asked[0].user, /package\.json/);
  f.runtime.complete = async () => {
    throw new Error('refusé');
  };
  assert.equal((await suggest()).status, 502);
});

test('message folder reveal accepts outside references without widening content reads or bearer access', async (t) => {
  const opened = [];
  const f = await fixture(t, {
    openDirectory: async (path) => {
      opened.push(path);
      return { opened: true };
    },
  });
  const outside = join(f.root, 'outside notes');
  await mkdir(outside);
  const file = join(outside, 'private.txt');
  await writeFile(file, 'Outside content must not be served');
  for (const reference of [outside, file, '../outside notes/private.txt', f.agentHome]) {
    const result = await f.api('/api/projects/open', { method: 'POST', body: { cwd: f.cwd, reference } });
    assert.equal(result.status, 200, result.text);
    assert.deepEqual(result.json, { opened: true });
  }
  assert.deepEqual(opened, [
    await realpath(outside),
    await realpath(outside),
    await realpath(outside),
    await realpath(f.agentHome),
  ]);
  const missing = await f.api('/api/projects/open', {
    method: 'POST',
    body: { reference: join(outside, 'absent') },
  });
  assert.equal(missing.status, 404);
  const resolved = await f.api(
    '/api/project-files/resolve?' + new URLSearchParams({ cwd: f.cwd, reference: file }),
  );
  assert.equal(resolved.status, 403);
  // The batch check never reads outside content; it only reports the status.
  const query = new URLSearchParams({ cwd: f.cwd });
  for (const reference of [file, 'missing-notes.md']) query.append('reference', reference);
  const checked = await f.api('/api/project-files/check?' + query);
  assert.equal(checked.status, 200, checked.text);
  assert.deepEqual(checked.json, {
    results: [
      { reference: file, status: 'outside' },
      { reference: 'missing-notes.md', status: 'missing' },
    ],
  });
  assert.equal(checked.text.includes('Outside content must not be served'), false);
  const preview = await f.api(
    '/api/project-files/preview?' + new URLSearchParams({ cwd: f.cwd, path: '../outside notes/private.txt' }),
  );
  assert.equal(preview.status, 403);
  const bearer = await f.api('/api/projects/open', {
    method: 'POST',
    headers: { Authorization: 'Bearer invalid-fixture-token' },
    body: { reference: file },
  });
  assert.equal(bearer.status, 401);
  assert.equal(opened.length, 4);
  assert.equal(f.runtime.controls.length, 0);
});

test('subagent general defaults validate model availability and thinking; legacy roles are stripped', async (t) => {
  const f = await fixture(t);
  const state = (await f.api('/api/subagent-defaults')).json;
  // General defaults are still validated.
  for (const policy of [
    { model: 'missing/model', thinking: '' },
    { model: 'openai/gpt-5.6-luna', thinking: 'xhigh' },
  ]) {
    const result = await f.api('/api/subagent-defaults', { method: 'POST', body: {
      revision: state.revision, policy,
    } });
    assert.equal(result.status, 400, result.text);
    assert.equal((await f.api('/api/subagent-defaults')).json.revision, state.revision);
  }
  // Legacy roles are accepted for compatibility but stripped on write and never applied.
  const legacy = await f.api('/api/subagent-defaults', { method: 'POST', body: {
    revision: state.revision,
    policy: { model: '', thinking: '', roles: { review: { model: 'missing/model' } } },
  } });
  assert.equal(legacy.status, 200, legacy.text);
  assert.deepEqual(legacy.json.global, { model: '', thinking: '' });
  assert.deepEqual(legacy.json.effective, { model: '', thinking: '' });
});

test('retired quota and budget routes stay gone', async (t) => {
  const f = await fixture(t, {});
  for (const [path, method] of [
    ['/api/quota-fallback', 'GET'],
    ['/api/quota-fallback', 'PUT'],
    ['/api/budgets', 'GET'],
    ['/api/budgets', 'PUT'],
  ]) {
    const result = await f.api(path, { method, body: method === 'PUT' ? {} : undefined });
    assert.equal(result.status, 404, `${method} ${path}: ${result.text}`);
  }
  const started = await f.run({});
  assert.equal(started.status, 201, started.text);
  assert.equal((await f.api(`/api/runs/${started.json.id}/quota-retry`, { method: 'POST', body: { model: 'openai/a' } })).status, 404);
});

test('sessions saved with quota and budget data still open', async (t) => {
  const f = await fixture(t, {});
  const file = join(f.sessionDir, '2026-native-session.jsonl');
  const extra = [
    {
      type: 'custom_message', id: 'budget-note', parentId: 'initial-message',
      customType: 'budget_limit', display: true, content: 'Run budget reached at 1,000 tokens.',
    },
    {
      type: 'message', id: 'quota-note', parentId: 'budget-note',
      message: { role: 'assistant', stopReason: 'error', errorMessage: 'Quota exceeded (usage_limit)', usage: { input: 10, output: 5 } },
    },
  ].map((entry) => JSON.stringify(entry)).join('\n') + '\n';
  await writeFile(file, (await readFile(file, 'utf8')) + extra, 'utf8');
  const history = await f.api('/api/history?id=native-session');
  assert.equal(history.status, 200, history.text);
  const texts = (history.json.messages || []).map((entry) => entry.text ?? entry.message?.content ?? '');
  assert.ok(texts.some((text) => String(text).includes('Run budget reached')));

  assert.ok(history.json.messages.length >= 3);
});
