import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { finalAnswers, createVotes } from '../lib/votes.mjs';

const user = { role: 'user' };
const msg = (id, opts) => ({ id, role: 'assistant', text: 'answer', provider: 'fixture', model: 'writer', ...opts });

test('only the final saved text in each completed turn is eligible, independent of pagination', () => {
  const messages = [user, msg('interim'), msg('answer'), { role: 'system' }, user, msg('again'),
    user, msg('tool', { tools: [{}] }), user, msg('pending', { streaming: true }), user, msg('cut', { stopReason: 'length' }),
    user, msg('aborted', { stopReason: 'aborted' }), user, msg('error', { error: 'failed' }), user, msg('empty', { text: '' })];
  assert.deepEqual([...finalAnswers(messages).keys()], ['answer', 'again']);
});

test('votes toggle by session and message, persist across restart, and filter and rank both sources by model', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'answer-votes-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const votes = createVotes(dir);
  const history = (id) => ({ id, cwd: id, messages: [user, msg('step'), msg('a')] });
  const agent = { id: 'worker', sessionId: 'native-child', status: 'saved', answer: msg('a', { model: 'reader' }) };
  const deps = { store: { history: async (id) => history(id) }, inspector: { inspect: async () => ({ agents: [agent] }) }, projectId: (s) => s };
  const set = (sessionId, value, extra = {}) => votes.set({ sessionId, messageId: 'a', value, ...extra }, deps);
  const child = { cwd: 'p', rootId: 'p', agentId: 'worker' };
  await Promise.all([set('p', 'down', { model: 'forged' }), set('q', 'up'), set('native-child', 'up', child)]);
  await assert.rejects(set('p', 'bad'), { status: 400 });
  await assert.rejects(set('p', 'up', { messageId: 'step' }), { status: 409 });
  await assert.rejects(set('wrong-session', 'up', child), { status: 409 });
  agent.status = 'working';
  await assert.rejects(set('native-child', 'up', child), { status: 409 });
  agent.status = 'saved';
  const fresh = createVotes(dir), all = await fresh.summary({});
  assert.deepEqual(all.map((r) => [r.key, r.up, r.down, r.positive, r.main, r.child]), [
    ['fixture/reader', 1, 0, 1, 0, 1], ['fixture/writer', 1, 1, 0.5, 2, 0],
  ]);
  assert.equal((await fresh.summary({ project: 'p' }))[1].positive, 0);
  assert.deepEqual(await fresh.summary({ from: '9999-12-31' }), []);
  assert.equal((await fresh.agents({ agents: [agent] })).agents[0].feedback.value, 'up');
  const h = history('p');
  assert.equal((await fresh.decorate(h, h.messages.slice(-1)))[0].feedback.value, 'down');
  await set('p', 'up');
  await set('p', null);
  assert.equal((await votes.decorate(h, h.messages.slice(-1)))[0].feedback.value, null);
  assert.equal((await votes.summary({})).find((r) => r.key === 'fixture/writer').main, 1);
});
