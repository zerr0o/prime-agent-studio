import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSpawnLedger, readSpawnEdges, takeOverLedger } from '../lib/spawn-ledger.mjs';

const windows = process.platform === 'win32';
test('delegations: verbatim Windows paths, renames, deletions and other folders', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'studio-ledger-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const sessions = join(home, 'sessions');
  await mkdir(join(home, 'rlm-ledger'));
  await mkdir(sessions);
  const file = async (name) => {
    await writeFile(join(sessions, name), '{}\n');
    return join(sessions, name);
  };
  const [parent, kept, deleted] = await Promise.all(['p.jsonl', 'kept.jsonl', 'deleted.jsonl'].map(file));
  const verbatim = (path) => (process.platform === 'win32' ? `\\\\?\\${path}` : path);
  const spawn = (child, name) => ({ op: 'spawn', childId: `sub-${name}`, parent: verbatim(parent), child: verbatim(child), depth: 1, name });
  const ledger = (name, rows, tail = '') =>
    writeFile(join(home, 'rlm-ledger', name), rows.map((row) => JSON.stringify(row)).join('\n') + '\n' + tail);
  await ledger(
    'ours.jsonl',
    [
      { op: 'meta', sessionsDir: verbatim(sessions) },
      spawn(kept, 'avant'),
      spawn(deleted, 'supprime'),
      spawn(join(sessions, 'missing.jsonl'), 'absent'),
      { op: 'rename', child: verbatim(kept), name: 'après' },
      { op: 'delete', child: verbatim(deleted) },
    ],
    '{"op":"spawn","chi',
  );
  await ledger('other.jsonl', [{ op: 'meta', sessionsDir: join(home, 'ailleurs') }, spawn(deleted, 'etranger')]);
  const edges = await readSpawnEdges(home, sessions);
  assert.deepEqual(
    edges.map(({ name, child, parent: from }) => ({ name, child, from })),
    [{ name: 'après', child: kept, from: parent }],
  );
  assert.deepEqual(await readSpawnEdges(join(home, 'nowhere'), sessions), []);
});

async function folders(t) {
  const home = await realpath(await mkdtemp(join(tmpdir(), 'studio-ledger-')));
  t.after(() => rm(home, { recursive: true, force: true }));
  const sessions = join(home, 'sessions');
  await mkdir(join(home, 'rlm-ledger'));
  await mkdir(sessions);
  const files = {};
  for (const name of ['p', 'un', 'deux', 'trois']) {
    files[name] = join(sessions, `${name}.jsonl`);
    await writeFile(files[name], '{}\n');
  }
  return { home, sessions, ...files };
}
const names = async ({ home, sessions }) => (await readSpawnEdges(home, sessions)).map(({ name }) => name).sort();

test('sub-agents added by Studio are in the file and the form of the engine', async (t) => {
  const place = await folders(t);
  const ledger = createSpawnLedger(place.home, place.sessions);
  await ledger.appendSpawn({ childId: 'sub-1', parent: place.p, child: place.un, depth: 1, name: 'un' });
  await writeFile(ledger.ledgerPath, (await readFile(ledger.ledgerPath, 'utf8')) + '{"v":1,"op":"coupé');
  await ledger.appendSpawn({ childId: 'sub-2', parent: place.un, child: place.deux, depth: 2, name: 'deux' });
  const lines = (await readFile(ledger.ledgerPath, 'utf8')).trimEnd().split('\n');
  assert.equal(lines.length, 4);
  const [meta, first] = lines.map((line) => line.startsWith('{"v":1,"op":"coupé') || JSON.parse(line));
  const form = (path) => (windows ? `\\\\?\\${path}` : path);
  assert.equal(meta.op, 'meta');
  assert.equal(meta.sessionsDir, form(place.sessions));
  assert.deepEqual([first.v, first.op, first.child, first.parent, first.depth], [1, 'spawn', form(place.un), form(place.p), 1]);
  assert.deepEqual(await names(place), ['deux', 'un']);
  await assert.rejects(
    ledger.appendSpawn({ childId: 'sub-9', parent: place.p, child: place.un, depth: 1, name: 'autre' }),
    /already belongs to sub-1/,
  );
  await ledger.appendDelete({ childId: 'sub-1', child: place.un, reason: 'user' });
  assert.deepEqual(await names(place), ['deux']);
});

test('the sub-agents of the previous engine are taken over once', { skip: !windows }, async (t) => {
  const place = await folders(t);
  const old = join(place.home, 'rlm-ledger', 'ancien.jsonl');
  const at = '2026-08-18T23:04:09.742Z';
  const row = (op, name, more = {}) => ({ v: 1, op, at, childId: `sub-${name}`, child: place[name], ...more });
  const spawn = (name) => row('spawn', name, { parent: place.p, depth: 1, name });
  const write = (rows) => writeFile(old, rows.map((item) => JSON.stringify(item)).join('\n') + '\n');
  const first = [{ v: 1, op: 'meta', at, sessionsDir: place.sessions }, spawn('un'), spawn('deux'), row('delete', 'deux', { reason: 'user' })];
  await write(first);
  await writeFile(
    join(place.home, 'rlm-ledger', 'autre.jsonl'),
    JSON.stringify({ v: 1, op: 'meta', at, sessionsDir: 'C:\\ailleurs' }) + '\n' + JSON.stringify(spawn('trois')) + '\n',
  );
  const text = await readFile(old, 'utf8');
  assert.equal(await takeOverLedger(place.home, place.sessions), 3);
  assert.equal(await readFile(old, 'utf8'), text);
  const { ledgerPath } = createSpawnLedger(place.home, place.sessions);
  const rows = (await readFile(ledgerPath, 'utf8')).trimEnd().split('\n').map((line) => JSON.parse(line));
  assert.equal(rows.length, 4);
  assert.ok(rows.slice(1).every(({ child, at: when }) => child.startsWith('\\\\?\\') && when === at));
  assert.deepEqual(await names(place), ['un']);
  assert.equal(await takeOverLedger(place.home, place.sessions), 0);

  // Back to the previous version for a while: only what is new is added.
  await write([...first, spawn('trois')]);
  assert.equal(await takeOverLedger(place.home, place.sessions), 1);
  assert.deepEqual(await names(place), ['trois', 'un']);
  assert.equal((await readdir(join(place.home, 'rlm-ledger'))).length, 3);
});
