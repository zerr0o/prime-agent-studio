import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServerUpdates } from '../lib/server-updates.mjs';

const MINUTE = 60_000;

async function fixture(t, options) {
  const folder = await mkdtemp(join(tmpdir(), 'studio-updates-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  await mkdir(join(folder, 'request'));
  const f = {
    folder,
    asked: [],
    image: { version: '6.1.0', build: 'new' },
    time: Date.now(),
    says: (step, detail = '') => writeFile(join(folder, 'status.json'), JSON.stringify({ step, detail })),
    beats: () => writeFile(join(folder, 'alive'), ''),
    requests: () => readdir(join(folder, 'request')),
  };
  const answer = (value) => ({ ok: !!value, status: value ? 200 : 500, json: async () => value });
  f.updates = createServerUpdates({
    installedVersion: '6.0.0',
    image: 'ghcr.io/zerr0o/prime-agent-studio:latest',
    build: 'old',
    folder,
    releases: { metadata: async () => ({ installed: '6.0.0', published: { version: '6.1.0', notes: 'News' } }) },
    now: () => f.time,
    async fetchImpl(url, { headers = {} }) {
      f.asked.push(url);
      if (url === 'https://ghcr.io/token?scope=repository:zerr0o/prime-agent-studio:pull')
        return answer({ token: 'anyone' });
      assert.equal(url, 'https://ghcr.io/v2/zerr0o/prime-agent-studio/manifests/latest');
      assert.equal(headers.Authorization, 'Bearer anyone');
      return answer(
        f.image && {
          annotations: {
            'org.opencontainers.image.version': f.image.version,
            'prime-agent-studio.build': f.image.build,
          },
        },
      );
    },
    ...options,
  });
  return f;
}

test('a server installs what its registry has, through the updater and one request at a time', async (t) => {
  const f = await fixture(t);
  const install = () => f.updates.requestUpdate({ confirmed: true });
  let found = await f.updates.metadata();
  assert.deepEqual(
    [found.installed, found.published, found.newer, found.desktop, found.request],
    ['6.0.0', { version: '6.1.0', notes: 'News' }, true, { alive: false }, null],
  );
  await assert.rejects(install(), { status: 503 });
  assert.deepEqual(await f.requests(), []);

  await f.beats();
  await assert.rejects(f.updates.requestUpdate({}), { status: 400 });
  await install();
  assert.deepEqual(await f.requests(), ['now']);
  assert.equal((await f.updates.metadata()).request.status, 'queued');
  await assert.rejects(install(), { status: 409 });

  await rm(join(f.folder, 'request', 'now'));
  for (const step of ['downloading', 'waiting', 'installing']) {
    await f.says(step);
    assert.equal((await f.updates.metadata()).request.status, step);
    await assert.rejects(install(), { status: 409 }, step);
  }
  await f.says('failed', 'no space left on device');
  assert.deepEqual((await f.updates.metadata()).request, { status: 'failed', detail: 'no space left on device' });
  await install();
  assert.equal(f.asked.length, 2, 'the registry is asked once');
});

test('the same version can come back in a newer image, and the image that runs is never an update', async (t) => {
  const f = await fixture(t);
  await f.beats();
  f.image = { version: '6.0.0', build: 'rebuilt' };
  let found = await f.updates.metadata();
  assert.deepEqual([found.newer, found.published], [true, { version: '6.0.0', notes: '' }]);
  f.image = { version: '6.0.0', build: 'old' };
  assert.equal((await f.updates.metadata()).newer, true, 'not asked again so soon');
  assert.equal((await f.updates.metadata({ force: true })).newer, false);
  await assert.rejects(f.updates.requestUpdate({ confirmed: true }), { status: 409 });

  f.image = null;
  f.time += 6 * MINUTE;
  found = await f.updates.metadata();
  assert.equal(found.published.version, '6.0.0', 'what was found before remains');
  assert.ok(found.metaError);
});

test('an update cut by a restart of the server, and an updater that stopped, are told', async (t) => {
  const f = await fixture(t);
  await f.beats();
  await f.says('waiting');
  const before = new Date(Date.now() - 2 * MINUTE);
  await utimes(join(f.folder, 'status.json'), before, before);
  const cut = (await f.updates.metadata()).request;
  await f.says('failed', 'disk');
  const full = (await f.updates.metadata()).request;
  assert.deepEqual([cut.status, full.status], ['failed', 'failed']);
  assert.match(cut.detail, /interrompue/);
  assert.match(full.detail, /3 Go/);
  await utimes(join(f.folder, 'alive'), before, before);
  assert.deepEqual((await f.updates.metadata()).desktop, { alive: false });
});

test('a Studio started from its source files on a server only compares versions', async (t) => {
  const f = await fixture(t, { image: '', folder: '' });
  const { newer, published, desktop } = await f.updates.metadata();
  assert.deepEqual([newer, published.version, desktop.alive, f.asked], [true, '6.1.0', false, []]);
});
