import test from 'node:test';
import assert from 'node:assert/strict';
import { createSessionGate } from '../lib/session-creation.mjs';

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

