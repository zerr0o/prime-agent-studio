import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createWakeUps } from '../lib/wake-ups.mjs';

const MINUTE = 60000;
const flush = () => new Promise((resolve) => setImmediate(resolve));
/** A Studio whose clock only moves with `at()`. */
async function setup(t, options = {}) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.parse('2026-12-26T09:00:00Z') });
  const dataDir = await mkdtemp(join(tmpdir(), 'studio-wake-ups-'));
  const opened = [];
  const managed = [];
  const failures = [];
  const state = { busy: false, result: true };
  const create = () =>
    createWakeUps({
      dataDir,
      busy: () => state.busy,
      onFailure: ({ sessionId, cwd }) => failures.push([sessionId, cwd]),
      async wake(sessionId) {
        opened.push(sessionId);
        if (state.result instanceof Error) throw state.result;
        return typeof state.result === 'function' ? state.result() : state.result;
      },
      async manage({ action, ...request }) {
        managed.push([action, request.id, request.activeSessionId]);
        if (options.manage) return options.manage(action);
        return { id: request.id, status: action === 'pause' ? 'paused' : 'active', nextRunAt: action === 'pause' ? undefined : inMinutes(10) };
      },
    });
  const wakeUps = create();
  t.after(async () => {
    await wakeUps.close();
    t.mock.timers.reset();
    await rm(dataDir, { recursive: true, force: true });
  });
  const pass = async (minutes) => {
    // One minute at a time: Studio looks again at least that often.
    for (let left = minutes * MINUTE; left > 0; left -= MINUTE) {
      t.mock.timers.tick(Math.min(left, MINUTE));
      await flush();
    }
  };
  return { wakeUps, create, dataDir, opened, managed, failures, state, pass };
}
const inMinutes = (minutes) => new Date(Date.now() + minutes * MINUTE).toISOString();
const wakeUp = (minutes, extra = {}) => ({
  id: 'w1',
  activeSessionId: 'live',
  status: 'active',
  instruction: 'Vérifie.',
  schedule: { kind: 'interval', expression: 'every 10m', intervalMs: 10 * MINUTE },
  nextRunAt: inMinutes(minutes),
  runCount: 0,
  ...extra,
});
const note = (studio, ...items) => studio.wakeUps.note({ sessionId: 's1', cwd: 'C:\\p', wakeUps: items });

test('a conversation opens again when its wake-up is due, and not before', async (t) => {
  const studio = await setup(t);
  note(studio, wakeUp(10));
  await studio.pass(9.9);
  assert.deepEqual(studio.opened, []);
  await studio.pass(0.2);
  assert.deepEqual(studio.opened, ['s1']);
});

test('an open conversation, a paused wake-up and the one of a sub-agent open nothing', async (t) => {
  const studio = await setup(t);
  studio.state.busy = true;
  note(studio, wakeUp(1));
  await studio.pass(5);
  note(studio, wakeUp(0, { status: 'paused', nextRunAt: undefined }), wakeUp(0, { id: 'w2', agent: 'aide' }));
  studio.state.busy = false;
  await studio.pass(5);
  assert.deepEqual(studio.opened, []);
});

test('a restart keeps the wake-ups, and serves at once the one it missed', async (t) => {
  const studio = await setup(t);
  note(studio, wakeUp(10), wakeUp(3, { id: 'w2', agent: 'aide' }));
  await studio.wakeUps.close();
  await studio.pass(60);
  assert.deepEqual(studio.opened, []);
  const next = studio.create();
  assert.deepEqual(next.list().map(({ id }) => id), ['w1'], 'those of the sub-agents ended with the turn');
  await studio.pass(0.1);
  assert.deepEqual(studio.opened, ['s1']);
  await next.close();
});

test('an unreadable file never keeps Studio from opening', async (t) => {
  const studio = await setup(t);
  await writeFile(join(studio.dataDir, 'wake-ups.json'), '{broken');
  t.mock.method(console, 'warn', () => {});
  const next = studio.create();
  assert.deepEqual(next.list(), []);
  await next.close();
});

test('a failure spaces the next ones out, tells the user once, and a success forgets it', async (t) => {
  const studio = await setup(t);
  const failed = { sessionId: 's1', status: 'failed', error: 'Limite atteinte' };
  note(studio, wakeUp(0));
  await studio.pass(0.1);
  assert.equal(studio.opened.length, 1);
  assert.equal(studio.wakeUps.ended(failed), true);
  const [{ error, retryAt }] = studio.wakeUps.list();
  assert.deepEqual([error, retryAt], ['Limite atteinte', inMinutes(2)]);
  await studio.pass(1.9);
  assert.equal(studio.opened.length, 1);
  await studio.pass(0.2);
  assert.equal(studio.opened.length, 2);
  assert.equal(studio.wakeUps.ended(failed), false);
  assert.equal(studio.wakeUps.list()[0].retryAt, inMinutes(4));
  for (let failures = 0; failures < 8; failures++) studio.wakeUps.ended(failed);
  assert.equal(studio.wakeUps.list()[0].retryAt, inMinutes(60), 'an hour at most');
  studio.wakeUps.ended({ sessionId: 's1', status: 'completed', prompt: 'Réessaie.' });
  assert.equal(studio.wakeUps.list()[0].error, undefined);
});

test('a wake-up that the engine leaves in place never opens its conversation in a loop', async (t) => {
  const studio = await setup(t);
  note(studio, wakeUp(0));
  await studio.pass(0.1);
  assert.equal(studio.wakeUps.ended({ sessionId: 's1', status: 'completed' }), false);
  assert.match(studio.wakeUps.list()[0].error, /n’a pas lancé/);
  await studio.pass(1);
  assert.equal(studio.opened.length, 1);
});

test('too many agents at work: the wake-up waits without a failure', async (t) => {
  const studio = await setup(t);
  studio.state.result = Object.assign(new Error('Huit agents'), { status: 429 });
  note(studio, wakeUp(0));
  await studio.pass(0.1);
  assert.equal(studio.wakeUps.list()[0].error, undefined);
  studio.state.result = true;
  await studio.pass(1);
  assert.equal(studio.opened.length, 2);
});

test('a conversation that cannot open says why, once, and waits', async (t) => {
  const studio = await setup(t);
  studio.state.result = Object.assign(new Error('Modèle indisponible'), { status: 409 });
  note(studio, wakeUp(0));
  await studio.pass(10);
  assert.equal(studio.wakeUps.list()[0].error, 'Modèle indisponible');
  assert.equal(studio.opened.length, 3, 'at once, then after 2 and 4 minutes');
  assert.deepEqual(studio.failures, [['s1', 'C:\\p']]);
});

test('a wake-up deleted while its conversation fails to open leaves nothing behind', async (t) => {
  const studio = await setup(t);
  studio.state.result = async () => {
    await studio.wakeUps.change('w1', 'stop');
    throw Object.assign(new Error('Modèle indisponible'), { status: 409 });
  };
  note(studio, wakeUp(0));
  await studio.pass(10);
  assert.deepEqual([studio.opened.length, studio.failures, studio.wakeUps.list()], [1, [], []]);
});

test('a rare wake-up that failed comes back at its own time', async (t) => {
  const studio = await setup(t);
  const nextRunAt = inMinutes(60);
  note(studio, wakeUp(60));
  studio.wakeUps.ended({ sessionId: 's1', status: 'failed', error: 'Limite atteinte' });
  assert.deepEqual(studio.wakeUps.list().map(({ error, retryAt }) => [error, retryAt]), [['Limite atteinte', nextRunAt]]);
  await studio.pass(59);
  assert.equal(studio.opened.length, 0);
  await studio.pass(2);
  assert.equal(studio.opened.length, 1);
});

test('the user writes at that very moment: nothing failed', async (t) => {
  const studio = await setup(t);
  studio.state.result = () => {
    studio.state.busy = true;
    throw Object.assign(new Error('Déjà au travail'), { status: 409 });
  };
  note(studio, wakeUp(0));
  await studio.pass(5);
  assert.equal(studio.opened.length, 1);
  assert.deepEqual(studio.failures, []);
  assert.equal(studio.wakeUps.list()[0].error, undefined);
});

test('a conversation that is gone takes its wake-ups with it', async (t) => {
  const studio = await setup(t);
  studio.state.result = false;
  note(studio, wakeUp(0));
  await studio.pass(0.1);
  assert.deepEqual(studio.wakeUps.list(), []);
});

test('frequent wake-ups are heard once an hour, and when the agent stops watching', async (t) => {
  const studio = await setup(t);
  const ended = { sessionId: 's1', status: 'completed' };
  note(studio, wakeUp(10));
  assert.equal(studio.wakeUps.ended(ended), true);
  await studio.pass(5);
  note(studio, wakeUp(10));
  assert.equal(studio.wakeUps.ended(ended), false);
  assert.equal(studio.wakeUps.ended({ ...ended, prompt: 'Où en es-tu ?' }), true, 'an answer to the user');
  await studio.pass(56);
  note(studio, wakeUp(10));
  assert.equal(studio.wakeUps.ended(ended), true);
  note(studio);
  assert.equal(studio.wakeUps.ended(ended), true, 'no wake-up left');
});

test('pause, resume and delete reach the engine, then the pages', async (t) => {
  const studio = await setup(t);
  note(studio, wakeUp(1), wakeUp(5, { id: 'w2' }));
  await studio.wakeUps.pause(({ sessionId }) => sessionId === 's1');
  assert.deepEqual(studio.managed, [['pause', 'w1', 'live'], ['pause', 'w2', 'live']]);
  assert.deepEqual(studio.wakeUps.list().map(({ status }) => status), ['paused', 'paused']);
  assert.equal('activeSessionId' in studio.wakeUps.list()[0], false);
  await studio.pass(10);
  assert.deepEqual(studio.opened, []);
  await studio.wakeUps.change('w1', 'resume');
  await studio.wakeUps.change('w2', 'stop');
  assert.deepEqual(studio.wakeUps.list().map(({ id, status }) => [id, status]), [['w1', 'active']]);
  await studio.pass(10.1);
  assert.deepEqual(studio.opened, ['s1']);
  await assert.rejects(studio.wakeUps.change('w2', 'pause'), { status: 404 });
  await studio.wakeUps.close();
  assert.deepEqual(Object.keys(JSON.parse(await readFile(join(studio.dataDir, 'wake-ups.json'), 'utf8'))), ['s1']);
});

test('a wake-up that its agent has just withdrawn leaves the list', async (t) => {
  const studio = await setup(t, {
    manage() {
      throw new Error('No active heartbeat found: w1');
    },
  });
  note(studio, wakeUp(1));
  await assert.rejects(studio.wakeUps.change('w1', 'pause'), { status: 404 });
  assert.deepEqual(studio.wakeUps.list(), []);
});
