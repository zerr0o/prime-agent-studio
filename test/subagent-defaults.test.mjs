import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { createSubagentDefaultsStore } from '../lib/subagent-defaults.mjs';
import { applySubagentDefaults, subagentInstruction, policyFor } from '../runtime/subagent-policy.mjs';
import { createAgentRuntime } from '../lib/agent.mjs';
import { reasoningMode } from '../public/reasoning.js';

async function fixture(t) {
  const dataDir = await mkdtemp(join(tmpdir(), 'prime-subagent-policy-'));
  t.after(async () => {
    assert.equal(dirname(dataDir), resolve(tmpdir()));
    await rm(dataDir, { recursive: true, force: true });
  });
  return {
    store: createSubagentDefaultsStore({ dataDir }),
    cwd: join(dataDir, 'project'),
    other: join(dataDir, 'other'),
  };
}
test('nested defaults resolve per field at every child depth and respect project replacement', async (t) => {
  const { store, cwd, other } = await fixture(t);
  const global = { model: 'fixture/root', thinking: 'high' };
  const state = await store.set({ revision: '', policy: { ...global, level3: { model: '', thinking: 'low' } } });
  assert.deepEqual(policyFor(cwd, store.file, 0), global);
  assert.deepEqual(policyFor(cwd, store.file, 2), { ...global, thinking: 'low' });
  const noNested = await store.set({ cwd, revision: state.revision, policy: global });
  assert.deepEqual(policyFor(cwd, store.file, 1), global, 'project level 2 wins over global level 3');
  await store.set({ cwd, revision: noNested.revision, policy: { ...global, level3: { model: 'fixture/nested', thinking: '' } } });
  assert.deepEqual(policyFor(cwd, store.file, 1), { model: 'fixture/nested', thinking: 'high' });
  assert.deepEqual(policyFor(other, store.file, 1), { ...global, thinking: 'low' });
});
test('spawn instructions describe the hierarchy without inviting overrides', async (t) => {
  const { store, cwd } = await fixture(t);
  assert.match(subagentInstruction(cwd, store.file), /native default or inherited model · inherited thinking/);
  await store.set({ revision: '', policy: { model: 'p/astra', thinking: 'high',
    level3: { model: 'p/spark', thinking: 'low' } } });
  for (const depth of [0, 1, 2]) {
    const text = subagentInstruction(cwd, store.file, depth);
    assert.ok(text.includes(`Your sub-agents (level ${depth + 2}): ${depth ? 'p/spark · low' : 'p/astra · high'}.`));
    assert.equal(text.includes('Their sub-agents (level 3): p/spark · low.'), depth === 0);
    assert.match(text, /unique `name`.*Do NOT pass `model` or `thinking`/);
    assert.match(text, /NEVER write a model or thinking level in a delegated task prompt/);
    assert.match(text, /Only if the user explicitly names/);
  }
});
test('subagent defaults preserve explicit choices, use project overrides and reload atomically', async (t) => {
  const { store, cwd, other } = await fixture(t);
  assert.deepEqual(applySubagentDefaults(cwd, { name: 'child' }, store.file), { name: 'child' });
  let state = await store.set({ revision: '', policy: { model: 'fixture/default', thinking: 'high' } });
  assert.deepEqual(applySubagentDefaults(cwd, { name: 'child' }, store.file), {
    name: 'child',
    model: 'fixture/default',
    thinking: 'high',
  });
  assert.deepEqual(applySubagentDefaults(cwd, { model: 'fixture/explicit', thinking: 'off' }, store.file), {
    model: 'fixture/explicit',
    thinking: 'off',
  });
  assert.equal(applySubagentDefaults(cwd, { thinking: null }, store.file).thinking, null);
  state = await store.set({ cwd, revision: state.revision, policy: { model: '', thinking: 'low' } });
  assert.deepEqual(policyFor(cwd, store.file), { model: '', thinking: 'low' });
  assert.deepEqual(applySubagentDefaults(cwd, { name: 'native-default' }, store.file), {
    name: 'native-default',
    thinking: 'low',
  });
  assert.equal(policyFor(other, store.file).model, 'fixture/default');
  state = await store.set({ cwd, revision: state.revision, policy: null });
  assert.equal(policyFor(cwd, store.file).thinking, 'high');
  assert.equal((await store.get(cwd)).project, null);
});
test('stale saves cannot overwrite another window; malformed configuration is never silently replaced', async (t) => {
  const { store } = await fixture(t);
  const saves = await Promise.allSettled([
    store.set({ revision: '', policy: { model: '', thinking: 'high' } }),
    store.set({ revision: '', policy: { model: '', thinking: 'low' } }),
  ]);
  assert.equal(saves.filter((r) => r.status === 'fulfilled').length, 1);
  assert.equal(saves.find((r) => r.status === 'rejected').reason.status, 409);
  await assert.rejects(store.set({ revision: '', policy: { model: 'bad\nmodel', thinking: 'high' } }), {
    status: 400,
  });
  await writeFile(store.file, '{invalid');
  await assert.rejects(store.get(), /illisibles/);
  await assert.rejects(store.set({ revision: '', policy: { model: '', thinking: '' } }), /illisibles/);
  assert.equal(await readFile(store.file, 'utf8'), '{invalid');
});
test('reasoning preference migrates old toggles while new installations start with a preview', () => {
  assert.equal(reasoningMode({}), 'preview');
  assert.equal(reasoningMode({ showReasoning: true }), 'expanded');
  assert.equal(reasoningMode({ showReasoning: false }), 'hidden');
  assert.equal(reasoningMode({ reasoningMode: 'preview', showReasoning: false }), 'preview');
});

test('legacy role settings are accepted but never applied; role argument is stripped', async (t) => {
  const { store, cwd } = await fixture(t);
  let state = await store.set({ revision: '', policy: {
    model: 'fixture/global', thinking: 'high',
    roles: { explore: { model: 'fixture/explore', thinking: 'low' }, review: { thinking: 'max' } },
  } });
  // Legacy roles are stripped on write so old role settings never apply.
  assert.deepEqual(state.global, { model: 'fixture/global', thinking: 'high' });
  assert.deepEqual(state.effective, { model: 'fixture/global', thinking: 'high' });
  state = await store.set({ cwd, revision: state.revision, policy: {
    model: 'fixture/project', thinking: 'medium', roles: { explore: { thinking: 'off' } },
  } });
  assert.deepEqual(state.effective, { model: 'fixture/project', thinking: 'medium' });
  // Compatibility: a stale `role` kwarg is ignored silently.
  assert.deepEqual(applySubagentDefaults(cwd, { role: 'explore', name: 'scan' }, store.file), {
    model: 'fixture/project', thinking: 'medium', name: 'scan',
  });
  assert.deepEqual(applySubagentDefaults(cwd, { role: 'typo', name: 'scan' }, store.file), {
    model: 'fixture/project', thinking: 'medium', name: 'scan',
  });
  assert.deepEqual(applySubagentDefaults(cwd, { role: null, name: 'scan' }, store.file), {
    model: 'fixture/project', thinking: 'medium', name: 'scan',
  });
  assert.deepEqual(applySubagentDefaults(cwd, { role: 'review', model: 'fixture/explicit', thinking: null }, store.file), {
    model: 'fixture/explicit', thinking: null,
  });
  assert.doesNotMatch(subagentInstruction(cwd, store.file), /role/);
  // Old files already containing roles stay readable but roles never apply.
  await writeFile(store.file, JSON.stringify({
    version: 1, revision: state.revision,
    global: { model: 'fixture/global', thinking: 'high', roles: { explore: { model: 'fixture/explore' } } },
    projects: {},
  }));
  assert.deepEqual(policyFor(cwd, store.file), { model: 'fixture/global', thinking: 'high' });
  assert.deepEqual(applySubagentDefaults(cwd, { role: 'explore', name: 'scan' }, store.file), {
    model: 'fixture/global', thinking: 'high', name: 'scan',
  });
});
test('general model/thinking stay validated while legacy roles are ignored', async (t) => {
  const { store, cwd } = await fixture(t);
  for (const roles of [null, []]) {
    await assert.rejects(store.set({ revision: '', policy: { model: '', thinking: '', roles } }), { status: 400 });
  }
  // Legacy role contents are accepted but stripped on write.
  for (const roles of [{ typo: {} }, { explore: null }, { explore: { model: 1 } },
    { explore: { thinking: 'invalid' } }, { explore: { extra: true } }]) {
    const state = await store.set({ revision: (await store.get(cwd)).revision, policy: { model: '', thinking: '', roles } });
    assert.deepEqual(state.global, { model: '', thinking: '' });
  }
  await assert.rejects(store.set({ revision: '', policy: { model: 'bad\nmodel', thinking: 'high' } }), { status: 400 });
  await assert.rejects(store.set({ revision: '', policy: { model: '', thinking: 'invalid' } }), { status: 400 });
});
