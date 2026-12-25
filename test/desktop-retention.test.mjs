import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, readdir, readFile, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pruneCopies, pruneOldEngine, rememberLaunch } from '../lib/desktop-retention.mjs';
import { startDesktop } from '../scripts/desktop-start.mjs';

const [old, previous, current, extra] = Array.from('abcd', (c) => c.repeat(64));
const offline = () => new Set();
const stubWorker = () => ({ on() {}, unref() {} });

async function bundle(versions, id, order) {
  const dir = join(versions, id), studio = join(dir, 'studio'), version = `4.6.0-beta.${order}`;
  for (const name of ['assets', 'lib', 'node_modules', 'public', 'runtime', 'scripts'])
    await mkdir(join(studio, name), { recursive: true });
  for (const file of ['LICENSE', 'index.html', 'package-lock.json', 'server.mjs']) await writeFile(join(studio, file), '');
  await writeFile(join(studio, 'package.json'), JSON.stringify({ name: 'prime-agent-studio', version }));
  await writeFile(join(dir, 'node.exe'), 'inert');
  const ready = join(dir, 'ready.json');
  await writeFile(ready, JSON.stringify({ identity: id, version, node: 'v24.21.0' }));
  await utimes(ready, order, order);
  return dir;
}

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'studio-retention-'));
  t.after(() => rm(root, { force: true, recursive: true, maxRetries: 3 }));
  const versions = join(root, 'versions');
  for (const [i, id] of [old, previous, current].entries()) await bundle(versions, id, i + 1);
  await rememberLaunch(versions, current, stubWorker);
  return versions;
}

const generations = async (versions) => (await readdir(versions)).filter((name) => name !== '.recent.json').sort();

test('first upgrade protects previous copy; repeated launches and rollback track actual successful use', async (t) => {
  const versions = await fixture(t);
  await rememberLaunch(versions, current, stubWorker);
  await pruneCopies(versions, current, offline);
  assert.deepEqual(await generations(versions), [previous, current]);
  await bundle(versions, old, 1);
  await rememberLaunch(versions, old, stubWorker);
  await pruneCopies(versions, current, offline); // stale worker
  assert.deepEqual(await generations(versions), [old, previous, current]);
  await pruneCopies(versions, old, offline);
  assert.deepEqual(await generations(versions), [old, current]);
});

test('conversation stores, transcripts inside a copy, junctions and unowned entries stay intact', async (t) => {
  const versions = await fixture(t);
  const root = dirname(versions), saved = [];
  for (const file of [join(root, 'data/workspace.json'), join(root, 'data/attachments/photo.png'),
    join(root, '.prime/agent/sessions/one.jsonl'), join(root, '.prime/agent/session-artifacts/sub/child.jsonl'),
    join(versions, old, 'studio/lib/saved.jsonl'), join(versions, 'other', 'backup.json')]) {
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, `preserve:${file}`);
    saved.push(file);
  }
  const linked = await bundle(versions, extra, 4);
  const linkType = process.platform === 'win32' ? 'junction' : 'dir';
  await symlink(join(root, 'data'), join(linked, 'studio/public/alias'), linkType);
  const linkedVersion = 'e'.repeat(64);
  await symlink(join(root, 'data'), join(versions, linkedVersion), linkType);
  const malformed = 'f'.repeat(64);
  await bundle(versions, malformed, 5);
  await writeFile(join(versions, malformed, 'ready.json'), JSON.stringify({ identity: previous }));
  await bundle(versions, '1'.repeat(64), 6);
  await pruneCopies(versions, current, offline);
  assert.deepEqual(await generations(versions), [old, previous, current, extra, linkedVersion, malformed, 'other']);
  for (const file of saved) assert.equal(await readFile(file, 'utf8'), `preserve:${file}`);
  const shadow = join(root, 'other');
  await mkdir(shadow);
  await symlink(versions, join(shadow, 'versions'), linkType);
  await rememberLaunch(join(shadow, 'versions'), old, stubWorker);
  assert.equal(JSON.parse(await readFile(join(versions, '.recent.json'))).current, current);
});

test('busy generation, missing process inventory and concurrent rollback are never purged', async (t) => {
  const versions = await fixture(t);
  await pruneCopies(versions, current, () => new Set([old]));
  await assert.rejects(pruneCopies(versions, current, async () => { throw Error('unavailable'); }), /unavailable/);
  await pruneCopies(versions, current, async () => {
    await rememberLaunch(versions, old, stubWorker);
    return new Set();
  });
  assert.deepEqual(await generations(versions), [old, previous, current]);
});

test('Windows image lock protects a running copy even if the process inventory missed it', {
  skip: process.platform !== 'win32',
}, async (t) => {
  const versions = await fixture(t);
  const exe = join(versions, old, 'node.exe');
  await copyFile(process.execPath, exe);
  const busy = spawn(exe, ['-e', 'console.log("ready");process.stdin.resume()'], { windowsHide: true });
  const closed = once(busy, 'close');
  try {
    await once(busy.stdout, 'data');
    await pruneCopies(versions, current, offline);
    assert.deepEqual(await generations(versions), [old, previous, current]);
    assert.equal(await readFile(join(versions, old, 'studio/server.mjs'), 'utf8'), '');
  } finally {
    busy.stdin.end();
    await closed;
  }
  await pruneCopies(versions, current, offline);
  assert.deepEqual(await generations(versions), [previous, current]);
});

test('a failed or reused desktop start cannot advance retention', async (t) => {
  const versions = await fixture(t);
  const options = { resourceDir: dirname(versions), dataRoot: dirname(versions), allowUnconfigured: true };
  await writeFile(join(options.resourceDir, 'desktop-resource.json'), JSON.stringify({ identity: old }));
  const absent = async () => ({ state: 'absent' });
  await assert.rejects(startDesktop(options, { probe: absent, start: async () => { throw Error('startup failed'); } }), /startup failed/);
  await startDesktop(options, { probe: async () => ({ state: 'ready', health: { nativeBrowserOnly: true } }) });
  assert.equal(JSON.parse(await readFile(join(versions, '.recent.json'))).current, current);
  assert.deepEqual(await generations(versions), [old, previous, current]);
});

test('the engine of the versions before 6 goes with the last copy that needs it, never the packages of the agents', async (t) => {
  const versions = await fixture(t);
  const root = dirname(versions);
  const kept = ['engine/cache/uv/archive-v0/one/module.py', 'engine/selection.json', '.local/rust-kernel/venv/python.exe', 'data/workspace.json'];
  const gone = ['engine/prime-agent/0.9.8-one/cli.js', 'engine/python/cpython/python.exe', 'engine/uv/0.8.22-one/uv.exe',
    'engine/cache/npm/item', 'engine/installation.json', '.local/kernel-venv/one/python.exe', '.local/kernel-ready.json'];
  for (const file of [...kept, ...gone]) {
    await mkdir(dirname(join(root, file)), { recursive: true });
    await writeFile(join(root, file), 'content');
  }
  const there = (files) => files.filter((file) => existsSync(join(root, file)));
  const bringEngine = (id) => mkdir(join(versions, id, 'studio', 'engine'));
  // Just updated: the previous version can come back, with its engine.
  await bringEngine(current);
  await pruneCopies(versions, current, offline);
  await pruneOldEngine(versions);
  assert.deepEqual(there(gone), gone);
  // One update later, no copy needs it. The launcher starts the cleaner even with nothing else to do.
  await bringEngine(previous);
  let started = 0;
  await rememberLaunch(versions, current, () => (started++, stubWorker()));
  assert.equal(started, process.platform === 'win32' ? 1 : 0);
  await pruneOldEngine(versions);
  assert.deepEqual(there(gone), []);
  assert.deepEqual(there(kept), kept);
  assert.deepEqual((await readdir(join(root, 'engine'))).sort(), ['cache', 'selection.json']);
  await rememberLaunch(versions, current, () => assert.fail('nothing is left to clean'));
});

test('a program of the old engine still runs: nothing is half removed, the next launch tries again', {
  skip: process.platform !== 'win32',
}, async (t) => {
  const versions = await fixture(t);
  const root = dirname(versions);
  for (const id of [old, previous, current]) await mkdir(join(versions, id, 'studio', 'engine'));
  const exe = join(root, '.local/kernel-venv/one/Scripts/python.exe');
  const cli = join(root, 'engine/prime-agent/0.9.8-one/cli.js');
  for (const file of [exe, cli]) await mkdir(dirname(file), { recursive: true });
  await copyFile(process.execPath, exe);
  await writeFile(cli, '');
  const busy = spawn(exe, ['-e', 'console.log("ready");process.stdin.resume()'], { windowsHide: true });
  const closed = once(busy, 'close');
  try {
    await once(busy.stdout, 'data');
    await assert.rejects(pruneOldEngine(versions));
    assert.ok(existsSync(exe) && existsSync(cli));
  } finally {
    busy.stdin.end();
    await closed;
  }
  await pruneOldEngine(versions);
  assert.ok(!existsSync(exe) && !existsSync(cli));
});
