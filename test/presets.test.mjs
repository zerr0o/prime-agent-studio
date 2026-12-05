import test from 'node:test';
import assert from 'node:assert/strict';
import { validPresets } from '../lib/presets.mjs';
import { createIsolatedApp } from '../scripts/fixtures/isolated-app.mjs';

const level = { model: 'test/demo', thinking: 'medium' };
const preset = { name: 'Test', main: level, level2: level, level3: { model: '', thinking: '' } };
test('presets only accept four named configurations with three valid policies', () => {
  assert.ok(validPresets(Array(4).fill(preset)));
  for (const list of [Array(5).fill(preset), [null], {}, [{ ...preset, name: ' ' }],
    [{ ...preset, main: { ...level, roles: {} } }], [{ ...preset, name: 'x'.repeat(61) }],
    [{ ...preset, level2: { ...level, thinking: '???' } }], [{ ...preset, level3: null }]])
    assert.equal(validPresets(list), false);
});
test('preset preferences round trip and reject stale edits', async (t) => {
  const f = await createIsolatedApp({ prefix: 'studio-presets-unit-', runtime: { async close() {} } });
  t.after(() => f.close());
  const url = `${f.url}/api/studio-preferences`;
  const patch = (presets, revision) => fetch(url, { method: 'PATCH', headers: { 'Content-Type': 'application/json', Origin: f.url }, body: JSON.stringify({ presets, revision }) });
  const before = await (await fetch(url)).json();
  const res = await patch([preset], before.revision);
  assert.equal(res.status, 200);
  const saved = await res.json();
  assert.deepEqual(saved.presets, [preset]);
  assert.equal((await patch([], before.revision)).status, 409);
  assert.equal((await patch(Array(5).fill(preset), saved.revision)).status, 400);
  assert.deepEqual((await (await fetch(url)).json()).presets, [preset]);
  assert.equal((await patch([], saved.revision)).status, 200);
});
