import test from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { mkdtemp, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { createStore, cwdKey } from '../lib/store.mjs';
import { createKnowledge } from '../lib/knowledge.mjs';
import { createApp } from '../server.mjs';
import { createLanGateway, hashAccessCode } from '../lib/lan.mjs';
import { fakeRuntime, http } from './helpers.mjs';

// A moved project folder keeps its conversations: the native transcripts are
// never rewritten, the store records the previous folder and every read maps it
// to the folder the project lives in now.
const PAST = '2025-09-04T00:00:00.000Z';
const ACCESS_CODE = '49283175';

const message = (id, parentId, role, content) => ({
  type: 'message',
  id,
  parentId,
  timestamp: PAST,
  message: { role, content, timestamp: PAST },
});

async function workspace(t, { prefix = 'prime-studio-relink-' } = {}) {
  const root = await mkdtemp(join(tmpdir(), prefix));
  const options = {
    sessionDir: join(root, 'sessions'),
    dataDir: join(root, 'local'),
    initialCwd: join(root, 'atelier'),
  };
  const moved = join(root, 'capteurs');
  const target = join(root, 'capteurs-deplace');
  await Promise.all([mkdir(options.sessionDir), mkdir(options.initialCwd), mkdir(moved)]);
  t.after(async () => {
    assert.equal(dirname(resolve(root)), resolve(tmpdir()));
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  // One native transcript per session, exactly like the engine writes them.
  async function native(id, cwd, { timestamp = PAST, title = 'Calibrer les capteurs' } = {}) {
    const file = join(options.sessionDir, `${id}.jsonl`);
    await writeFile(
      file,
      [
        { type: 'session', id, cwd, timestamp },
        message(`${id}-u`, null, 'user', title),
        message(`${id}-a`, `${id}-u`, 'assistant', 'Mesures conservées.'),
      ]
        .map((entry) => JSON.stringify(entry))
        .join('\n') + '\n',
    );
    return file;
  }
  const state = async () => JSON.parse(await readFile(join(options.dataDir, 'workspace.json'), 'utf8'));
  return { root, options, moved, target, native, state };
}

const projectAt = (overview, cwd) => overview.projects.find((p) => cwdKey(p.cwd) === cwdKey(cwd));

test('relinking a moved project keeps its conversations, history and metadata', async (t) => {
  const { options, moved, target, native, state } = await workspace(t);
  const file = await native('capteurs-1', moved);
  const bytes = await readFile(file, 'utf8');
  const store = createStore(options);
  await store.project({ cwd: moved, pinned: true, color: '#16a34a' });
  await store.project({ cwd: moved, name: 'Capteurs mobiles' }, true);
  const { id: category } = await store.editTags({ kind: 'category', label: 'Terrain', color: '#3b82f6' });
  await store.editTags({ kind: 'project', cwd: moved, id: category });
  const before = projectAt(await store.overview(), moved);
  assert.deepEqual(
    before.sessions.map((s) => s.id),
    ['capteurs-1'],
  );
  assert.equal(before.exists, true);

  // The folder moves on disk: the project is missing, its transcript still
  // points at the old path.
  await rename(moved, target);
  assert.equal(projectAt(await store.overview(), moved).exists, false);
  assert.deepEqual(await store.relinkProject({ cwd: moved, newCwd: target }), { cwd: target });

  const after = await store.overview();
  assert.equal(projectAt(after, moved), undefined, 'the old folder is no longer a project');
  const project = projectAt(after, target);
  assert.equal(project.exists, true);
  assert.equal(project.name, 'Capteurs mobiles', 'a chosen name survives the move');
  assert.equal(project.pinned, true);
  assert.equal(project.color, '#16a34a');
  assert.equal(project.category, category);
  assert.deepEqual(
    project.sessions.map((s) => s.id),
    ['capteurs-1'],
  );
  assert.equal(project.sessions[0].cwd, target);
  // History and its ids stay readable, and the transcript itself is untouched.
  const history = await store.history('capteurs-1');
  assert.equal(history.cwd, target, 'a resume of this conversation runs in the new folder');
  assert.deepEqual(
    history.messages.map((m) => m.id),
    ['capteurs-1-u', 'capteurs-1-a'],
  );
  assert.equal(await readFile(file, 'utf8'), bytes);

  // Persisted: keys follow the project, the previous folder is an alias.
  const saved = await state();
  assert.equal(saved.projects.filter((p) => cwdKey(p.cwd) === cwdKey(target)).length, 1);
  assert.equal(
    saved.projects.some((p) => cwdKey(p.cwd) === cwdKey(moved)),
    false,
  );
  assert.ok(saved.projectOrder.includes(cwdKey(target)));
  assert.equal(saved.projectOrder.includes(cwdKey(moved)), false);
  assert.ok(Array.isArray(saved.sessionOrder[cwdKey(target)]));
  assert.equal(cwdKey(moved) in saved.sessionOrder, false);
  assert.equal(saved.projectRelinks[cwdKey(moved)].cwd, target);
  assert.ok(saved.tagRecords[`project:${cwdKey(target)}`]);
  assert.equal(`project:${cwdKey(moved)}` in saved.tagRecords, false);

  // A fresh process reads the same workspace.
  const reopened = createStore(options);
  const reloaded = projectAt(await reopened.overview(), target);
  assert.deepEqual(
    reloaded.sessions.map((s) => s.id),
    ['capteurs-1'],
  );
  assert.equal((await reopened.history('capteurs-1')).cwd, target);
});

test('an auto-derived project name follows the new folder', async (t) => {
  const { options, moved, target, native } = await workspace(t);
  await native('capteurs-1', moved);
  const store = createStore(options);
  await store.project({ cwd: moved });
  assert.equal(projectAt(await store.overview(), moved).name, basename(moved));
  await rename(moved, target);
  await store.relinkProject({ cwd: moved, newCwd: target });
  assert.equal(projectAt(await store.overview(), target).name, basename(target));
});

test('a project known only through its conversations relinks too', async (t) => {
  const { options, moved, target, native } = await workspace(t);
  await native('capteurs-1', moved);
  const store = createStore(options);
  assert.equal(projectAt(await store.overview(), moved).exists, true);
  await rename(moved, target);
  await store.relinkProject({ cwd: moved, newCwd: target });
  const project = projectAt(await store.overview(), target);
  assert.deepEqual(
    project.sessions.map((s) => s.id),
    ['capteurs-1'],
  );
  assert.equal(projectAt(await store.overview(), moved), undefined);
});

test('a second move keeps the same conversations attached', async (t) => {
  const { root, options, moved, target, native, state } = await workspace(t);
  await native('capteurs-1', moved);
  const store = createStore(options);
  await store.project({ cwd: moved, pinned: true });
  await rename(moved, target);
  await store.relinkProject({ cwd: moved, newCwd: target });
  const final = join(root, 'capteurs-final');
  await rename(target, final);
  assert.deepEqual(await store.relinkProject({ cwd: target, newCwd: final }), { cwd: final });
  const project = projectAt(await store.overview(), final);
  assert.equal(project.pinned, true);
  assert.deepEqual(
    project.sessions.map((s) => s.id),
    ['capteurs-1'],
  );
  assert.equal((await store.history('capteurs-1')).cwd, final);
  assert.equal(projectAt(await store.overview(), target), undefined);
  // Both previous folders point at the project in one hop.
  const saved = await state();
  assert.equal(saved.projectRelinks[cwdKey(moved)].cwd, final);
  assert.equal(saved.projectRelinks[cwdKey(target)].cwd, final);
});

test('a folder recreated at the previous path keeps its own new conversations', async (t) => {
  const { options, moved, target, native } = await workspace(t);
  await native('capteurs-1', moved);
  const store = createStore(options);
  await store.project({ cwd: moved, pinned: true });
  await rename(moved, target);
  await store.relinkProject({ cwd: moved, newCwd: target });
  // Another folder takes the old path later and starts its own conversation.
  await mkdir(moved);
  await native('nouveau-1', moved, {
    timestamp: new Date(Date.now() + 60000).toISOString(),
    title: 'Nouveau chantier',
  });
  await store.project({ cwd: moved });
  const overview = await store.overview();
  assert.deepEqual(
    projectAt(overview, moved).sessions.map((s) => s.id),
    ['nouveau-1'],
    'the reused path never inherits the moved project',
  );
  assert.deepEqual(
    projectAt(overview, target).sessions.map((s) => s.id),
    ['capteurs-1'],
  );
  assert.equal((await store.history('nouveau-1')).cwd, moved);
});

test('relink refuses unknown projects, bad folders, present folders and collisions', async (t) => {
  const { root, options, moved, target, native } = await workspace(t);
  await native('capteurs-1', moved);
  const store = createStore(options);
  await store.project({ cwd: moved, pinned: true });
  await mkdir(target);
  // Unknown project.
  await assert.rejects(store.relinkProject({ cwd: join(root, 'inconnu'), newCwd: target }), {
    status: 404,
  });
  // Invalid or missing destination.
  await assert.rejects(store.relinkProject({ cwd: moved, newCwd: 'relatif' }), { status: 400 });
  await assert.rejects(store.relinkProject({ cwd: moved, newCwd: join(root, 'absent') }), { status: 400 });
  await assert.rejects(store.relinkProject({ cwd: 'relatif', newCwd: target }), { status: 400 });
  // The folder is still there: nothing moved.
  await assert.rejects(store.relinkProject({ cwd: moved, newCwd: target }), { status: 409 });
  // The destination already belongs to another project.
  await store.project({ cwd: target, pinned: true });
  await rm(moved, { recursive: true, force: true });
  await assert.rejects(store.relinkProject({ cwd: moved, newCwd: target }), { status: 409 });
  // Nothing changed after the refusals.
  const overview = await store.overview();
  assert.equal(projectAt(overview, moved).exists, false);
  assert.deepEqual(
    projectAt(overview, moved).sessions.map((s) => s.id),
    ['capteurs-1'],
  );
  assert.equal((await store.history('capteurs-1')).cwd, moved);
});

async function server(t, { lan = false } = {}) {
  const space = await workspace(t, { prefix: 'prime-studio-relink-route-' });
  const { options, moved, target, native } = space;
  const file = await native('capteurs-1', moved);
  const runtime = fakeRuntime();
  const app = createApp({
    agentHome: join(space.root, 'agent'),
    sessionDir: options.sessionDir,
    dataDir: options.dataDir,
    initialCwd: options.initialCwd,
    runtime,
  });
  await app.store.project({ cwd: moved, pinned: true });
  await new Promise((done) => app.server.listen(0, '127.0.0.1', done));
  const upstreamPort = app.server.address().port;
  let gateway = null;
  if (lan) {
    const salt = 'e54d6dd09bb15f7c347b38b671472aa9';
    gateway = createLanGateway({
      host: '127.0.0.1',
      port: 0,
      upstreamPort,
      // Full control, the widest remote permission: the route must stay unknown.
      config: { salt, codeHash: hashAccessCode(ACCESS_CODE, salt), readOnly: false },
    });
    await new Promise((done) => gateway.listen(0, '127.0.0.1', done));
  }
  t.after(async () => {
    if (gateway) {
      gateway.closeAllConnections();
      await new Promise((done, reject) => gateway.close((error) => (error ? reject(error) : done())));
    }
    await app.close();
  });
  // The folder moves once the project is registered and its transcript written.
  await rename(moved, target);
  const call = (port) => (path, { method = 'GET', body, headers = {} } = {}) =>
    http(port, path, {
      method,
      headers: {
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...headers,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  return {
    ...space,
    app,
    runtime,
    file,
    api: call(upstreamPort),
    remote: gateway ? call(gateway.address().port) : null,
    async authenticate() {
      const response = await http(gateway.address().port, '/lan/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ code: ACCESS_CODE }).toString(),
      });
      assert.equal(response.status, 303, response.text);
      return response.headers['set-cookie'][0].split(';')[0];
    },
  };
}

test('POST /api/projects/relink moves the project and resumes in the new folder', async (t) => {
  const { api, moved, target, runtime, file } = await server(t);
  const relinked = await api('/api/projects/relink', { method: 'POST', body: { cwd: moved, newCwd: target } });
  assert.equal(relinked.status, 200, relinked.text);
  assert.deepEqual(relinked.json, { cwd: target });

  const bootstrap = await api('/api/bootstrap');
  assert.equal(bootstrap.status, 200);
  const project = bootstrap.json.projects.find((p) => cwdKey(p.cwd) === cwdKey(target));
  assert.ok(project, 'the project is listed at its new folder');
  assert.notEqual(project.exists, false);
  assert.ok(project.sessions.some((s) => s.id === 'capteurs-1'), 'the same conversation stays attached');
  assert.equal(
    bootstrap.json.projects.some((p) => cwdKey(p.cwd) === cwdKey(moved)),
    false,
  );

  // Resuming that conversation starts the engine in the new folder, on the very
  // same native transcript (--cwd wins over the recorded header).
  const resumed = await api('/api/runs', {
    method: 'POST',
    body: { cwd: target, message: 'Suite des mesures', sessionId: 'capteurs-1' },
  });
  assert.equal(resumed.status, 201, resumed.text);
  assert.equal(runtime.controls.length, 1);
  assert.equal(runtime.controls[0].input.cwd, target);
  assert.equal(runtime.controls[0].input.sessionId, 'capteurs-1');
  assert.equal(resolve(runtime.controls[0].input.sessionFile), resolve(file));
  runtime.controls[0].finish();
  // The folder that disappeared cannot start anything any more.
  const stale = await api('/api/runs', {
    method: 'POST',
    body: { cwd: moved, message: 'Suite', sessionId: 'capteurs-1' },
  });
  assert.equal(stale.status, 400, stale.text);
});

test('POST /api/projects/relink refuses busy folders, unknown projects and remote callers', async (t) => {
  const { api, moved, target, runtime } = await server(t);
  assert.equal(
    (await api('/api/projects/relink', { method: 'POST', body: { cwd: join(target, 'inconnu'), newCwd: target } }))
      .status,
    404,
  );
  assert.equal(
    (await api('/api/projects/relink', { method: 'POST', body: { cwd: moved, newCwd: join(target, 'absent') } }))
      .status,
    400,
  );
  assert.equal((await api('/api/projects/relink', { method: 'POST', body: { cwd: moved } })).status, 400);
  // Never from a connected device, even with full control.
  const refused = await api('/api/projects/relink', {
    method: 'POST',
    body: { cwd: moved, newCwd: target },
    headers: { 'x-prime-lan-remote': '1' },
  });
  assert.equal(refused.status, 403, refused.text);

  // An agent working in the destination folder blocks the move.
  const run = await api('/api/runs', { method: 'POST', body: { cwd: target, message: 'Analyse' } });
  assert.equal(run.status, 201, run.text);
  const busy = await api('/api/projects/relink', { method: 'POST', body: { cwd: moved, newCwd: target } });
  assert.equal(busy.status, 409, busy.text);
  runtime.controls[0].finish();
  await new Promise((done) => setTimeout(done, 50));
  const accepted = await api('/api/projects/relink', { method: 'POST', body: { cwd: moved, newCwd: target } });
  assert.equal(accepted.status, 200, accepted.text);
});

test('the relink route stays local: the LAN gateway never forwards it', async (t) => {
  const { remote, authenticate, moved, target, api } = await server(t, { lan: true });
  const cookie = await authenticate();
  const blocked = await remote('/api/projects/relink', {
    method: 'POST',
    body: { cwd: moved, newCwd: target },
    headers: { Cookie: cookie },
  });
  assert.equal(blocked.status, 404, blocked.text);
  // The project is untouched and the local route still works.
  assert.equal((await api('/api/projects/relink', { method: 'POST', body: { cwd: moved, newCwd: target } })).status, 200);
});

test('project knowledge follows the moved folder and ignores a reused old path', async (t) => {
  const { root, options, moved, target, native } = await workspace(t);
  await native('capteurs-1', moved, { title: 'Calibrer les capteurs déplacés' });
  const store = createStore(options);
  await store.project({ cwd: moved, pinned: true });
  const knowledge = createKnowledge({
    store,
    dataDir: options.dataDir,
    agentHome: join(root, 'agent'),
    sessionDir: options.sessionDir,
  });
  const before = await knowledge.search({ cwd: moved, q: 'capteurs' });
  assert.ok(before.items.length > 0, 'the project has searchable history before the move');

  await rename(moved, target);
  await store.relinkProject({ cwd: moved, newCwd: target });
  const after = await knowledge.search({ cwd: target, q: 'capteurs' });
  assert.deepEqual(
    after.items.map((item) => item.sessionId),
    before.items.map((item) => item.sessionId),
    'memories and history of the moved project stay reachable',
  );

  // A later conversation started in a folder recreated at the old path is not
  // part of the moved project.
  await mkdir(moved);
  await native('nouveau-1', moved, {
    timestamp: new Date(Date.now() + 60000).toISOString(),
    title: 'Capteurs du nouveau chantier',
  });
  await store.project({ cwd: moved });
  const reused = await knowledge.search({ cwd: moved, q: 'chantier' });
  assert.ok(
    reused.items.some((item) => item.sessionId === 'nouveau-1'),
    'the recreated folder owns its own conversation',
  );
  const scoped = await knowledge.search({ cwd: target, q: 'chantier' });
  assert.deepEqual(scoped.items, []);
});
