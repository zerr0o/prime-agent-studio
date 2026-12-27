// The Activity panel with the real engine: the wake-ups of an agent open its conversation again,
// also after a restart, and the user follows and stops its commands. Local model, no cost.
// npm run setup:runtime && node scripts/test-activity-native.mjs
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp } from '../server.mjs';
import { wakeUpNotice } from '../public/agent-messages.js';
import { rustHome, rustProvider, rustTestEnvironment } from './fixtures/rust-studio.mjs';

const provider = await rustProvider();
const { root, cwd, agentHome, sessionDir } = await rustHome(provider.baseUrl);
const environment = rustTestEnvironment({
  PRIME_AGENT_GUI_KERNEL_ROOT: process.env.PRIME_STUDIO_TEST_KERNEL_ROOT || root,
});
for (const name of Object.keys(process.env)) if (!(name in environment)) delete process.env[name];
Object.assign(process.env, environment);
const started = Date.now();
const pass = (label) => console.log(`${String(Date.now() - started).padStart(6)} ms  ${label}`);
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(check, label, ms = 30000) {
  for (const end = Date.now() + ms; Date.now() < end; await pause(50)) {
    const value = await check();
    if (value) return value;
  }
  throw new Error(`Timed out: ${label}`);
}

let app, url;
async function open() {
  app = createApp({ initialCwd: cwd, agentHome, sessionDir, dataDir: join(root, 'studio') });
  await app.store.project({ cwd });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  url = `http://127.0.0.1:${app.server.address().port}`;
}
async function api(method, path, body) {
  const response = await fetch(url + path, {
    method,
    headers: { 'content-type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const data = await response.json();
  if (!response.ok) throw Object.assign(new Error(data.error), { status: response.status });
  return data;
}
const start = async (message, options = {}) =>
  app.runs.get((await api('POST', '/api/runs', { cwd, message, model: 'fixture/demo', ...options })).id);
const of = (id) => [...app.runs.values()].filter((run) => run.sessionId === id);
const events = (run, kind) => run.events.since(0).entries.map(({ item }) => item).filter((item) => item.kind === kind);
const finished = async (run, status = 'completed') => {
  await until(() => run.finished, 'the end of the run');
  assert.equal(run.status, status, run.error);
  return run;
};
const wakeUps = async (id) => (await api('GET', '/api/overview')).wakeUps.filter((item) => item.sessionId === id);
const jobsFile = (id) => join(agentHome, 'session-artifacts', id, 'scheduled-jobs.json');
const programmed = async (id) => JSON.parse(await readFile(jobsFile(id), 'utf8')).jobs;
const heard = async () => (await api('GET', '/api/desktop-notifications')).events.length;

try {
  await open();
  const first = await finished(await start('Programme un réveil : Regarde le serveur.'));
  const id = first.sessionId;
  let [wakeUp] = await wakeUps(id);
  assert.deepEqual(
    [wakeUp.label, wakeUp.instruction, wakeUp.status, wakeUp.schedule.intervalMs, wakeUp.runCount],
    ['Surveillance', 'Regarde le serveur.', 'active', 10000, 0],
  );
  assert.equal('activeSessionId' in wakeUp, false, 'the address in the engine stays on the server');
  pass('wake-up of an agent known after its turn');

  const woken = await finished(await until(() => of(id)[1], 'the first wake-up'));
  assert.ok(Date.parse(woken.startedAt) >= Date.parse(wakeUp.nextRunAt), 'never early');
  assert.equal(woken.prompt, '');
  assert.deepEqual(wakeUpNotice(events(woken, 'message')[0].message), { instruction: 'Regarde le serveur.', alone: true });
  assert.equal(events(woken, 'text').map(({ delta }) => delta).join(''), 'Bonjour du moteur Rust.');
  [wakeUp] = await wakeUps(id);
  assert.equal(wakeUp.runCount, 1);
  assert.ok(Date.parse(wakeUp.nextRunAt) > Date.parse(woken.startedAt));
  assert.equal(await heard(), 2);
  pass('closed conversation opened again on time, the engine delivers the wake-up');

  await finished(await until(() => of(id)[2], 'the second wake-up'));
  assert.equal(await heard(), 2, 'a conversation that wakes often stays quiet');
  pass('next wake-up, without another notification');

  await api('POST', `/api/wake-ups/${wakeUp.id}/pause`);
  assert.equal((await wakeUps(id))[0].status, 'paused');
  await app.close();
  await open();
  await pause(13000);
  assert.equal(of(id).length, 0);
  assert.equal((await wakeUps(id))[0].status, 'paused');
  pass('paused: nothing happens, not even after a restart');

  const resumed = (await api('POST', `/api/wake-ups/${wakeUp.id}/resume`)).wakeUps[0];
  assert.equal(resumed.status, 'active');
  await app.close();
  await open();
  await finished(await until(() => of(id)[0], 'the wake-up after a restart'));
  pass('resumed: Studio wakes the conversation after a restart too');

  await api('POST', `/api/wake-ups/${wakeUp.id}/stop`);
  assert.deepEqual(await wakeUps(id), []);
  await assert.rejects(api('POST', `/api/wake-ups/${wakeUp.id}/pause`), { status: 404 });
  assert.deepEqual((await programmed(id)).map(({ status }) => status), ['cancelled']);
  pass('deleted: gone from the engine too');

  const talkative = (await finished(await start('Programme un réveil : Fais le tour complet.'))).sessionId;
  const long = await until(() => of(talkative)[1], 'the long wake-up');
  await until(() => events(long, 'text').length > 5, 'its answer');
  await api('POST', `/api/runs/${long.id}/stop`);
  assert.equal(long.status, 'stopped');
  assert.equal((await wakeUps(talkative))[0].status, 'paused');
  pass('stopped during a wake-up: the next ones wait for the user');

  const [paused] = await programmed(talkative);
  const nextRunAt = new Date(Date.now() + 3600000).toISOString();
  const schedule = { kind: 'once', expression: `at ${nextRunAt}` };
  const resume = { ...paused, id: randomUUID(), source: 'cron', label: 'quota-resume', status: 'active', schedule, nextRunAt };
  await writeFile(jobsFile(talkative), JSON.stringify({ jobs: [paused, resume], dispatches: [] }));
  await finished(await start('Bonjour.', { sessionId: talkative }));
  assert.deepEqual(
    (await programmed(talkative)).map(({ source, status }) => [source, status]).sort(),
    [['cron', 'cancelled'], ['rlm_heartbeat', 'paused']],
  );
  pass('the engine takes nothing up by itself after a usage limit');

  await finished(await start('Retire tes réveils.', { sessionId: talkative }));
  assert.deepEqual(await wakeUps(talkative), []);
  pass('withdrawn by the agent');

  // The engine keeps a conversation that opened another one, and wakes it by itself.
  await api('PATCH', '/api/studio-preferences', { agentSessionCreation: 'allow' });
  const opener = (await finished(await start('Ouvre une conversation'))).sessionId;
  await finished(await start('Programme un réveil : Regarde le serveur.', { sessionId: opener }));
  await finished(await until(() => of(opener)[2], 'its first wake-up'));
  const before = await heard();
  await finished(await until(() => of(opener)[3], 'its second wake-up'));
  assert.equal(await heard(), before);
  // Archiving closes it in the engine at the same time.
  await api('PATCH', '/api/sessions', { id: opener, archived: true });
  assert.equal((await wakeUps(opener))[0].status, 'paused');
  assert.deepEqual((await programmed(opener)).map(({ status }) => status), ['paused']);
  pass('conversation that the engine still holds: as quiet, and paused once archived');

  for (const [message, agent] of [
    ['Laisse un serveur en marche.', undefined],
    ['Confie un serveur.', 'intendant'],
  ]) {
    const run = await start(message);
    const [command] = await until(() => run.commands?.length && run.commands, 'the command');
    assert.deepEqual([command.agent, command.running], [agent, true]);
    assert.match(command.command, /Serveur prêt/);
    assert.equal(run.finished, false, 'the conversation stays open for the command');
    const { runs } = await api('GET', '/api/overview');
    assert.equal(runs.find((item) => item.id === run.id).commands[0].id, command.id);
    const { output } = await api('GET', `/api/runs/${run.id}/commands/${command.id}`);
    assert.equal(output.trim(), 'Serveur prêt sur http://localhost:5173/');
    await assert.rejects(api('GET', `/api/runs/${run.id}/commands/${'0'.repeat(32)}`), { status: 404 });
    await api('POST', `/api/runs/${run.id}/commands/${command.id}/stop`);
    await finished(run);
    assert.ok(provider.requests.some(({ messages }) => /stopped=\W+true/.test(JSON.stringify(messages.at(-1)))));
    assert.deepEqual(run.commands, []);
    pass(`command of ${agent || 'the main agent'}: followed, read, stopped, and its agent knows`);
  }

  const run = await start('Confie une surveillance.');
  const theirs = await until(
    async () => (await wakeUps(run.sessionId)).find(({ agent }) => agent),
    'the wake-up of the sub-agent',
  );
  assert.deepEqual([theirs.agent, theirs.status], ['veilleur', 'active']);
  await api('POST', `/api/wake-ups/${theirs.id}/pause`);
  assert.equal((await wakeUps(run.sessionId))[0].status, 'paused');
  await api('POST', `/api/wake-ups/${theirs.id}/resume`);
  const [command] = await until(() => run.commands?.length && run.commands, 'the command');
  await api('POST', `/api/runs/${run.id}/commands/${command.id}/stop`);
  await finished(run);
  assert.deepEqual(await wakeUps(run.sessionId), [], 'it ended with the turn');
  pass('wake-up of a sub-agent: seen, paused, resumed, gone with the turn');
  console.log('Activity integration PASS');
} finally {
  await app.close();
  provider.server.closeAllConnections();
  await new Promise((resolve) => provider.server.close(resolve));
  await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }).catch(() => {});
}
