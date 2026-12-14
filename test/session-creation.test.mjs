import test from 'node:test';
import assert from 'node:assert/strict';
import { createSessionGate } from '../lib/session-creation.mjs';
import { createRoadmapBridge } from '../lib/roadmap-bridge.mjs';
import { transformDaemonStream } from '../runtime/daemon-stream-hook.mjs';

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
