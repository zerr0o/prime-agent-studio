import test from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { createConversationSettings, validateConversationSettings } from '../lib/conversation-settings.mjs';

const cwd = resolve('test/project');
test('settings validation rejects unknown fields and invalid values before any native action', () => {
  for (const value of [
    null,
    [],
    {},
    { thinking: 'ultra' },
    { model: 12 },
    { model: 'bad\nmodel' },
    { global: true },
  ])
    assert.throws(() => validateConversationSettings(value), { status: 400 });
  assert.deepEqual(validateConversationSettings({ model: '', thinking: '' }), { model: '', thinking: '' });
});

test('live changes are serialized per session, report native clamping and release after failure', async () => {
  const saved = [],
    run = { sessionId: 'alpha', cwd, status: 'running', thinking: 'low' };
  let release,
    reject = false;
  const service = createConversationSettings({
    store: {
      history: async () => ({ cwd }),
      setConversationSettings: async (id, settings) => {
        saved.push({ id, ...settings });
        return { settings, revision: saved.length };
      },
    },
    getRuns: () => [run],
    getModels: async () => ({ default: { thinking: 'medium' } }),
    getClient: () => ({
      setThinking: () =>
        new Promise((resolve, fail) => {
          release = () => (reject ? fail(new Error('Disconnected')) : resolve('high'));
        }),
    }),
  });
  const change = service.update({ id: 'alpha', cwd, settings: { thinking: 'max' } });
  await new Promise((done) => setImmediate(done));
  assert.equal(service.busy('alpha'), true);
  await assert.rejects(service.update({ id: 'alpha', cwd, settings: { thinking: 'low' } }), { status: 409 });
  assert.equal(saved.length, 0);
  release();
  assert.deepEqual(await change, { settings: { thinking: 'high' }, revision: 1, appliedToRun: true });
  assert.equal(run.thinking, 'high');
  assert.equal(service.busy('alpha'), false);
  reject = true;
  const failed = service.update({ id: 'alpha', cwd, settings: { thinking: 'low' } });
  await new Promise((done) => setImmediate(done));
  const rejected = assert.rejects(failed, /Disconnected/);
  release();
  await rejected;
  assert.equal(saved.length, 1);
  assert.equal(run.thinking, 'high');
  assert.equal(service.busy('alpha'), false);
});

