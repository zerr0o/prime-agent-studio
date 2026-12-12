import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { sanitizeInspectorForReadOnly } from '../lib/lan.mjs';

test('readonly inspector keeps alerts and old fields, strips only new task text', () => {
  const data = {
    session: { id: 'r' },
    live: true,
    notes: [],
    agents: [
      { id: 'r', root: true, task: 'Root first user prompt', status: 'children', model: 'm', preview: 'old' },
      { id: 'c', parentId: 'r', task: 'Child raw prompt with /secret/path', status: 'tool',
        spawnPolicy: { expected: { model: 'a' }, actual: { model: 'b' } },
        progressOverdue: true, progressAgeMinutes: 7, preview: 'old preview',
        progressNote: 'old note', model: 'm', thinking: 'high', startedAt: 1, durationMs: 5 },
      { id: 'e', parentId: 'r', task: '', status: 'completed' },
    ],
  };
  const snapshot = JSON.parse(JSON.stringify(data));
  const out = sanitizeInspectorForReadOnly(data);
  assert.deepEqual(data, snapshot, 'no input mutation');
  assert.equal(out.session, data.session);
  for (const agent of out.agents) assert.equal(agent.task, '');
  const child = out.agents.find((a) => a.id === 'c');
  assert.deepEqual(child.spawnPolicy, data.agents[1].spawnPolicy);
  assert.equal(child.progressOverdue, true);
  assert.equal(child.preview, 'old preview');
  assert.equal(child.progressNote, 'old note');
  assert.equal(out.agents[0].preview, 'old');
});

test('readonly sanitizer passes through invalid shapes unchanged', () => {
  assert.equal(sanitizeInspectorForReadOnly(null), null);
  assert.deepEqual(sanitizeInspectorForReadOnly({ agents: 'nope' }), { agents: 'nope' });
  assert.deepEqual(sanitizeInspectorForReadOnly({ agents: [] }), { agents: [] });
  const noTask = { agents: [{ id: 'a' }] };
  assert.equal(sanitizeInspectorForReadOnly(noTask), noTask);
});

const lan = await readFile(new URL('../lib/lan.mjs', import.meta.url), 'utf8');
const server = await readFile(new URL('../server.mjs', import.meta.url), 'utf8');
const contract = await readFile(new URL('../lib/public-api-contract.mjs', import.meta.url), 'utf8');
const pub = await readFile(new URL('../lib/public-api.mjs', import.meta.url), 'utf8');

test('lan boundary: inspector GET stays readable, history untouched, actions full-control only', () => {
  assert.match(lan, /'\/api\/inspector',\r?\n\s*'\/api\/inspector\/history',/);
  assert.match(lan, /Stale sub-agent actions: full control only, never consultation/);
  assert.match(lan, /'\/api\/inspector\/nudge',\r?\n\s*'\/api\/inspector\/cancel-child',/);
  assert.doesNotMatch(lan, /pathname\.startsWith\('\/api\/inspector'\)/);
});

test('remote whitelist: lan marks remote, server projects task for remote only', () => {
  assert.match(lan, /x-prime-lan-remote/);
  assert.match(server, /x-prime-lan-remote/);
  assert.match(server, /sanitizeInspectorForReadOnly/);
  assert.match(server, /\/api\/inspector\/history/);
});

test('public api v1 exposes no inspector: only alert-free existing routes', () => {
  assert.doesNotMatch(contract, /\/api\/v1\/[^'"]*inspector/i);
  assert.doesNotMatch(pub, /inspector/i);
});
