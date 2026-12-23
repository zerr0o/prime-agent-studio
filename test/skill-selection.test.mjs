import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { decodeSkills, encodeSkills, sameSkills, validSkills } from '../public/skill-selection.js';
import { createSubagentDefaultsStore } from '../lib/subagent-defaults.mjs';
import { skillPolicyFor } from '../runtime/subagent-policy.mjs';
import { validPresets } from '../lib/presets.mjs';
import { resolveSkills } from '../runtime/studio-skills-extension.mjs';
import { createIsolatedApp } from '../scripts/fixtures/isolated-app.mjs';

test('selections are strict and survive the launch flag', () => {
  for (const value of ['all', [], ['a'], ['a-b', 'c.d_e']]) {
    assert.ok(validSkills(value));
    assert.deepEqual(decodeSkills(encodeSkills(value)), value);
  }
  for (const value of [undefined, null, '', 'none', ['a', 'a'], ['a,b'], ['../x'], [1], Array.from({ length: 201 }, (_, i) => `s${i}`)])
    assert.equal(validSkills(value), false);
  for (const flag of [undefined, true, 'bad', 'only:a b']) assert.equal(decodeSkills(flag), undefined);
  assert.ok(sameSkills(['a', 'b'], ['b', 'a']));
  for (const [a, b] of [[undefined, 'all'], [undefined, []], ['all', []], [['all'], 'all']]) assert.equal(sameSkills(a, b), false);
});
test('subagent levels store their skills beside the policies older versions read', async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), 'prime-skill-policy-'));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const store = createSubagentDefaultsStore({ dataDir });
  const cwd = join(dataDir, 'project'), base = { model: '', thinking: '' };
  let state = await store.set({ revision: '', policy: { ...base, skills: ['a'] } });
  assert.deepEqual(state.global, { ...base, skills: ['a'] });
  assert.deepEqual(skillPolicyFor(cwd, 1, store.file), ['a']);
  assert.deepEqual(skillPolicyFor(cwd, 3, store.file), ['a'], 'level 3 inherits level 2');
  const policy = { ...base, skills: 'all', level3: { ...base, skills: [] } };
  state = await store.set({ cwd, revision: state.revision, policy });
  assert.deepEqual(state.project, policy);
  assert.deepEqual([1, 2].map((depth) => skillPolicyFor(cwd, depth, store.file)), ['all', []]);
  const raw = JSON.parse(await readFile(store.file, 'utf8'));
  assert.deepEqual([raw.global, ...Object.values(raw.projects)], [base, base]);
  state = await store.set({ cwd, revision: state.revision, policy: base });
  assert.equal(skillPolicyFor(cwd, 1, store.file), undefined, 'a project without a choice does not use the global one');
  await store.set({ cwd, revision: state.revision, policy: null });
  assert.deepEqual(skillPolicyFor(cwd, 1, store.file), ['a']);
  await assert.rejects(store.set({ revision: '', policy: { ...base, skills: 'some' } }), { status: 400 });
});
test('presets accept one selection per level', () => {
  const level = { model: '', thinking: '' };
  const preset = (skills) => [{ name: 'P', main: { ...level, skills }, level2: level, level3: level }];
  assert.ok(validPresets(preset(['a'])) && validPresets(preset('all')));
  assert.equal(validPresets(preset('some')), false);
});
test('a conversation started before the choice existed keeps every skill', () => {
  const session = (branch) => ({ cwd: '.', sessionManager: { getBranch: () => branch, getHeader: () => ({ rlmDepth: 0 }) } });
  const saved = [];
  const pi = { getFlag: () => 'only:a', appendEntry: (type, data) => saved.push({ type: 'custom', customType: type, data }) };
  assert.equal(resolveSkills(pi, session([{ type: 'message', message: { role: 'assistant' } }])), 'all');
  assert.deepEqual([resolveSkills(pi, session([])), saved.length], [['a'], 1]);
  assert.deepEqual(resolveSkills({ ...pi, getFlag: () => 'all' }, session(saved)), ['a']);
});
test('the server validates the choice of a new conversation and passes it to the engine', async (t) => {
  const starts = [];
  const f = await createIsolatedApp({ prefix: 'studio-skills-unit-', runtime: {
    async getStatus() { return { available: true, version: 'fixture' }; },
    async getModels() { return { models: [], default: {} }; },
    async start(input) { starts.push(input); return { done: new Promise(() => {}), async cancel() {} }; },
    async close() {} } });
  t.after(() => f.close());
  await f.app.store.project({ cwd: f.cwd }, true);
  const post = (body) => fetch(`${f.url}/api/runs`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: f.url },
    body: JSON.stringify({ cwd: f.cwd, message: 'Test', ...body }) });
  assert.equal((await post({ skills: 'some' })).status, 400);
  assert.ok((await post({ skills: ['a'] })).ok);
  assert.deepEqual(starts[0].skills, ['a']);
  assert.ok((await post({})).ok);
  assert.equal(starts[1].skills, undefined);
  // The default covers conversations started without the page: API, Roadmap, other agents.
  const prefs = (body) => fetch(`${f.url}/api/studio-preferences`, { method: 'PATCH', headers: { 'Content-Type': 'application/json', Origin: f.url }, body: JSON.stringify(body) });
  assert.equal((await prefs({ defaultSkills: 'some' })).status, 400);
  assert.deepEqual((await (await prefs({ defaultSkills: ['b'] })).json()).defaultSkills, ['b']);
  assert.ok((await post({})).ok);
  assert.ok((await post({ skills: 'all' })).ok);
  assert.deepEqual(starts.slice(2).map((input) => input.skills), [['b'], 'all'], 'an explicit choice wins');
  assert.equal('defaultSkills' in (await (await prefs({ defaultSkills: 'all' })).json()), false);
});
