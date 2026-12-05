import test from 'node:test';
import assert from 'node:assert/strict';
import { createModelAutosave, customFieldError } from '../public/model-autosave.js';

test('flush coalesces typing and serializes edits behind unresolved writes', async () => {
  const seen = [], statuses = [], queue = createModelAutosave((s) => statuses.push(s));
  let release;
  queue.write(() => new Promise((resolve) => { release = resolve; seen.push(1); }));
  queue.schedule(() => seen.push(2), true);
  queue.schedule(() => seen.push(3), true);
  const close = queue.flush();
  await Promise.resolve();
  assert.deepEqual(seen, [1]);
  release(); await close;
  assert.deepEqual(seen, [1, 3]);
  assert.equal(statuses.at(-1), 'saved');
});
test('invalid text cancels its pending save; a rejected write does not break the next edit', async () => {
  const statuses = [], queue = createModelAutosave((s) => statuses.push(s));
  let called = false;
  queue.schedule(() => { called = true; }, true);
  queue.schedule(null);
  await queue.flush();
  assert.equal(called, false); assert.equal(statuses.at(-1), 'invalid');
  assert.equal(await queue.schedule(() => { throw Error('conflict'); }), false);
  assert.equal(statuses.at(-1), 'error');
  await queue.schedule(() => {}); assert.equal(statuses.at(-1), 'saved');
});
test('custom definitions require valid identifiers, a permitted URL, and a key reference for new providers', () => {
  const body = { provider: 'lab', id: 'm', name: 'Model', credentialEnv: '', baseUrl: 'http://localhost:9000', maxTokens: 1, contextWindow: 2 };
  const check = (patch, providers = ['lab']) => customFieldError({ ...body, ...patch }, providers);
  assert.equal(check({}), ''); assert.equal(check({}, []), 'credential');
  assert.equal(check({ credentialEnv: 'LAB_KEY' }, []), '');
  for (const [k,v,field] of [['id','bad id','id'],['provider','constructor','provider'],['name','', 'name'],['credentialEnv','bad', 'credential'],['baseUrl','https://example.test?x=1','url'],['baseUrl','http://example.test','url'],['maxTokens',3,'output']])
    assert.equal(check({ [k]: v }), field);
});
