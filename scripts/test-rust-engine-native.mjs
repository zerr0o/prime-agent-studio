// Real Rust engine, local model, isolated folders: no account and no cost.
// PRIME_RUST_CLI=<path to prime-agent.exe> node scripts/test-rust-engine-native.mjs
import assert from 'node:assert/strict';
import { mkdir, readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { createAgentRuntime } from '../lib/agent.mjs';
import { createLiveSessionClient } from '../lib/live-session-client.mjs';
import { readSpawnEdges } from '../lib/spawn-ledger.mjs';
import { createStore } from '../lib/store.mjs';
import { rustHome, rustProvider, rustTestEnvironment } from './fixtures/rust-studio.mjs';

const cliPath = process.env.PRIME_RUST_CLI;
if (!cliPath) throw new Error('Set PRIME_RUST_CLI to the prime-agent binary.');
const provider = await rustProvider();
const home = await rustHome(provider.baseUrl);
const { cwd, agentHome, sessionDir } = home;
// A leaked variable once made the engine read another sessions folder.
const decoy = join(home.root, 'autre', 'sessions');
await mkdir(decoy, { recursive: true });
const runtime = createAgentRuntime({
  cliPath,
  agentHome,
  sessionDir,
  kernelRoot: process.env.PRIME_RUST_KERNEL_ROOT || home.root,
  env: rustTestEnvironment({ PRIME_AGENT_SESSION_DIR: decoy, PRIME_AGENT_CODING_AGENT_DIR: join(home.root, 'autre') }),
});
const store = createStore({ sessionDir, dataDir: join(home.root, 'studio') });
const started = Date.now();
const pass = (label) => console.log(`${String(Date.now() - started).padStart(6)} ms  ${label}`);
async function until(check, label, ms = 30000) {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((resolve) => setTimeout(resolve, 20))) {
    const value = await check();
    if (value) return value;
  }
  throw new Error(`Timed out: ${label}`);
}
async function turn(message, options = {}) {
  const events = [];
  const handle = await runtime.start({
    cwd,
    model: 'fixture/demo',
    message,
    onEvent: (event) => events.push(event),
    ...options,
  });
  return { handle, events, text: () => events.filter((e) => e.kind === 'text').map((e) => e.delta).join('') };
}
const live = () => createLiveSessionClient(runtime.getLiveEndpoint());

try {
  const status = await runtime.getStatus();
  assert.equal(status.available, true, status.error);
  assert.match(status.version, /^0\.1\d\./);
  const catalog = await runtime.getModels();
  assert.deepEqual(
    catalog.models.map((model) => model.id),
    ['fixture/demo'],
  );
  assert.deepEqual(catalog.models[0].thinkingLevels, ['off', 'minimal', 'low', 'medium', 'high']);
  pass(`status ${status.version}, models`);

  const first = await turn('Bonjour', { thinking: 'high' });
  const done = await first.handle.done;
  assert.equal(done.status, 'completed', done.error);
  assert.equal(first.text(), 'Bonjour du moteur Rust.');
  assert.equal(first.events.filter((event) => event.kind === 'done').length, 1);
  const id = first.handle.sessionId;
  assert.equal(first.events.find((event) => event.kind === 'session').sessionId, id);
  assert.equal(provider.requests[0].reasoning_effort, 'high');
  assert.match(JSON.stringify(provider.requests[0].messages[0]), /Studio can display existing project images/);
  let history = await store.history(id);
  assert.deepEqual(
    history.messages.filter((m) => ['user', 'assistant'].includes(m.role)).map((m) => m.text),
    ['Bonjour', 'Bonjour du moteur Rust.'],
  );
  pass('new conversation: stream, thinking level, history on disk');

  const resumed = await turn('Lance python', { sessionId: id, sessionFile: history.file });
  assert.equal((await resumed.handle.done).status, 'completed');
  assert.equal(resumed.handle.sessionId, id);
  assert.ok(provider.requests.at(-1).messages.some((m) => JSON.stringify(m).includes('Bonjour du moteur Rust.')));
  assert.equal(resumed.events.filter((e) => e.kind === 'thinking').map((e) => e.delta).join(''), 'Je vérifie avec Python.');
  assert.match(JSON.stringify(resumed.events.find((event) => event.kind === 'tool_end').result), /42/);
  history = await store.history(id);
  assert.match(JSON.stringify(history.messages.flatMap((m) => m.tools || [])), /42/);
  pass('same conversation resumed, Python tool');

  const pixel = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  const pictured = await turn('Regarde', {
    sessionId: id,
    sessionFile: history.file,
    images: [{ type: 'image', mimeType: 'image/png', data: pixel }],
  });
  assert.equal((await pictured.handle.done).status, 'completed');
  assert.match(JSON.stringify(provider.requests.at(-1).messages), /image_url/);
  pass('image attachment');

  const long = await turn('Une longue réponse', { sessionId: id, sessionFile: history.file });
  await until(() => long.text().includes('ligne 5'), 'the long answer');
  let client = live();
  assert.equal((await client.getSnapshot(id, cwd)).state.isStreaming, true);
  assert.equal((await client.getInspector(id, cwd)).state.model, 'fixture/demo');
  assert.equal(await client.setThinking(id, cwd, 'low'), 'low');
  const queued = await client.send(id, cwd, { mode: 'follow_up', message: 'Message en attente' });
  assert.deepEqual(queued.snapshot.followUps, ['Message en attente']);
  const removed = await client.mutate(id, cwd, {
    lane: 'followUp',
    index: 0,
    expectedText: 'Message en attente',
    mutation: { type: 'delete' },
  });
  assert.equal(removed.status, 'applied');
  client.close();
  pass('live session: state, thinking level, queue');
  const stopping = Date.now();
  assert.equal((await long.handle.cancel()).status, 'stopped');
  pass(`stop in ${Date.now() - stopping} ms`);
  history = await store.history(id);
  assert.match(history.messages.at(-1).text, /ligne 5/, 'the partial answer stays in the history');
  const after = await turn('Bonjour', { sessionId: id, sessionFile: history.file });
  assert.equal((await after.handle.done).status, 'completed', 'the conversation continues after a stop');
  pass('partial answer kept, conversation continues');

  const steered = await turn('Une longue réponse');
  await until(() => steered.text().includes('ligne 3'), 'the steered answer');
  client = live();
  await client.send(steered.handle.sessionId, cwd, { mode: 'steer', message: 'Change de sujet' });
  client.close();
  await steered.handle.done;
  assert.match(JSON.stringify(provider.requests.at(-1).messages.at(-1)), /Change de sujet/);
  pass('message sent during an answer');

  for (const [message, options, expected] of [
    ['Bonjour', { model: 'fixture/absent' }, /not found/],
    ['Clé refusée', {}, /refusée|401/i],
  ]) {
    const failed = await (await turn(message, options)).handle.done;
    assert.equal(failed.status, 'failed');
    assert.match(failed.error, expected);
  }
  pass('unknown model and refused key are reported');

  const parent = await turn('Délègue une tâche');
  await until(() => parent.events.some((e) => e.kind === 'tool_end'), 'the delegation', 60000);
  const outcome = await parent.handle.done;
  assert.equal(outcome.status, 'completed', outcome.error);
  const edges = await readSpawnEdges(agentHome, sessionDir);
  assert.deepEqual(edges.map((edge) => [edge.name, edge.depth]), [['assistant-de-test', 1]]);
  assert.equal(JSON.parse((await readFile(edges[0].child, 'utf8')).split('\n')[0]).rlmDepth, 1);
  pass('sub-agent delegated, finished and recorded');

  const reported = await turn('Délègue une tâche avec rapport');
  assert.equal((await reported.handle.done).status, 'completed');
  assert.match(JSON.stringify(provider.requests.at(-1).messages), /Rapport du sous-agent/);
  pass('message from a sub-agent to its parent');

  const goals = (events) => events.filter((event) => event.kind === 'goal').map((event) => event.goal);
  let calls = provider.requests.length;
  const idle = await turn('/goal Terminer\vsur deux lignes');
  assert.equal((await idle.handle.done).status, 'completed');
  assert.equal(goals(idle.events)[0].objective, 'Terminer\nsur deux lignes');
  assert.deepEqual([goals(idle.events).at(-1).status, goals(idle.events).at(-1).idle], ['paused', true]);
  assert.ok(provider.requests.length - calls <= 5, 'an idle goal costs a few calls at most');
  pass('goal: paused after three continuations without a tool call');

  const pursued = await turn('/goal Lance python');
  await until(() => pursued.events.filter((event) => event.kind === 'tool_end').length >= 3, 'the pursued goal');
  assert.equal((await pursued.handle.cancel()).status, 'stopped');
  history = await store.history(pursued.handle.sessionId);
  assert.equal(history.goal.status, 'paused');
  calls = provider.requests.length;
  const ordinary = await turn('Bonjour', { sessionId: history.id, sessionFile: history.file });
  assert.equal((await ordinary.handle.done).status, 'completed');
  assert.equal(provider.requests.length - calls, 1);
  pass('goal: stopped by the user, an ordinary message does not restart it');

  const { commands } = await runtime.listCommands(cwd);
  assert.ok(commands.some((command) => command.name === 'skill:edit' && command.builtin));
  assert.ok(!commands.some((command) => command.name === 'skill:prime-studio'));
  const same = { sessionId: id, sessionFile: (await store.history(id)).file };
  // The engine refuses to compact a short conversation.
  for (let index = 0; index < 4; index++) await (await turn('mot '.repeat(9000), same)).handle.done;
  const compacted = await (await turn('/compact', same)).handle.done;
  assert.equal(compacted.status, 'completed', compacted.error);
  assert.ok((await store.history(id)).messages.some((message) => message.customType === 'compaction'));
  pass('command list, /compact');

  process.kill(runtime.getLiveEndpoint().supervisorPid);
  await until(async () => (await turn('Bonjour', same).then(({ handle }) => handle.done)).status === 'completed', 'a new engine');
  pass('the next message restarts an engine that was killed');

  for (const name of await readdir(join(agentHome, 'rlm-ledger')))
    assert.doesNotMatch(await readFile(join(agentHome, 'rlm-ledger', name), 'utf8'), /autre/);
  assert.deepEqual(await readdir(decoy), []);
  pass('no other sessions folder was used');
} catch (error) {
  console.error(home.root);
  throw error;
} finally {
  const pid = runtime.getLiveEndpoint()?.supervisorPid;
  await runtime.close();
  provider.server.closeAllConnections();
  provider.server.close();
  if (pid) assert.throws(() => process.kill(pid, 0), 'the engine process must be gone');
  pass('engine stopped');
}
console.log('Rust engine native integration PASS', home.root);
