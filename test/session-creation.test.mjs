import test from 'node:test';
import assert from 'node:assert/strict';
import { createSessionGate } from '../lib/session-creation.mjs';
import { createRoadmapBridge } from '../lib/roadmap-bridge.mjs';
import { transformDaemonStream } from '../runtime/daemon-stream-hook.mjs';

test('session approval never expires and stays at the original activity', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1000 });
  const run = { sessionId: 'parent', status: 'running' };
  const events = [];
  const gate = createSessionGate({
    store: { getStudioPreferences: () => ({ agentSessionCreation: 'ask' }) },
    runs: new Map([['owner', run]]),
    pushEvent: (_, { request }) => events.push(request),
  });
  let settled = false;
  const result = gate.authorize(run, new AbortController().signal).then((allowed) => {
    settled = true;
    return allowed;
  });
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(events.length, 1);
  assert.equal(events[0].createdAt, 1000);
  t.mock.timers.tick(3600000);
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(settled, false, 'no timer closes a pending approval');
  assert.equal(events.length, 1);
  gate.revoke(run);
  assert.equal(await result, false);
  assert.equal(events[1].status, 'cancelled');
  assert.equal(events[1].createdAt, events[0].createdAt);
});

test('daemon checks live preferences before independent creation only', async (t) => {
  const run = { sessionId: 'parent', status: 'running' };
  let policy = 'deny';
  let dialog;
  const gate = createSessionGate({
    store: { getStudioPreferences: () => ({ agentSessionCreation: policy }) },
    runs: new Map([['owner', run]]),
    pushEvent: (_, { request }) => {
      if (request.status === 'pending') dialog.resolve(request);
    },
  });
  const bridge = createRoadmapBridge({ authorizeSession: gate.authorize });
  await bridge.ready;
  const previous = process.env.PRIME_STUDIO_ROADMAP_CONFIG;
  t.after(async () => {
    gate.revoke();
    if (previous === undefined) delete process.env.PRIME_STUDIO_ROADMAP_CONFIG;
    else process.env.PRIME_STUDIO_ROADMAP_CONFIG = previous;
    await bridge.close();
  });
  process.env.PRIME_STUDIO_ROADMAP_CONFIG = JSON.stringify(bridge.config);
  const { source } = transformDaemonStream(`export default {
    async createRlmRootSession(parentState, options) { return 'created'; },
    spawn() {return 'child'}, create(){return 'manual'}
  }`);
  const { default: worker } = await import('data:text/javascript,' + encodeURIComponent(source));
  const start = (sessionId = 'parent') =>
    worker.createRlmRootSession({ runtime: { session: { sessionId } } }, { prompt: 'Bonjour' });
  assert.equal(worker.spawn(), 'child');
  assert.equal(worker.create(), 'manual');
  await assert.rejects(start(), /did not authorize/);
  policy = 'allow';
  assert.equal(await start(), 'created');
  policy = 'ask';
  await assert.rejects(start('unknown'), /did not authorize/);
  for (const choice of ['accept', 'reject', 'stop']) {
    dialog = Promise.withResolvers();
    const result = start();
    const { id, message } = await dialog.promise;
    assert.equal(message, 'Bonjour');
    const reply = { id, response: { confirmed: choice === 'accept' } };
    assert.throws(() => gate.respond({ ...run }, reply), { status: 409 });
    if (choice === 'stop') gate.revoke(run);
    else gate.respond(run, reply);
    assert.throws(() => gate.respond(run, reply), { status: 409 });
    if (choice === 'accept') assert.equal(await result, 'created');
    else await assert.rejects(result, /did not authorize/);
  }
});
