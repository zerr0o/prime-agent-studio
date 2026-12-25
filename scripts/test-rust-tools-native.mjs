// Studio's own tools with the real Rust engine and the real Studio server: questions, Roadmap,
// sub-agents, permission to open a conversation. Local model, isolated folders, no cost.
// PRIME_RUST_CLI=<path to prime-agent.exe> node scripts/test-rust-tools-native.mjs
import assert from 'node:assert/strict';
import { mkdir, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp } from '../server.mjs';
import { QUESTION, rustHome, rustProvider, rustTestEnvironment } from './fixtures/rust-studio.mjs';

const cliPath = process.env.PRIME_RUST_CLI;
if (!cliPath) throw new Error('Set PRIME_RUST_CLI to the prime-agent binary.');
const provider = await rustProvider();
const { root, cwd, agentHome, sessionDir } = await rustHome(provider.baseUrl);
const environment = rustTestEnvironment({
  PRIME_AGENT_CLI: cliPath,
  PRIME_AGENT_GUI_KERNEL_ROOT: process.env.PRIME_RUST_KERNEL_ROOT || root,
});
for (const name of Object.keys(process.env)) if (!(name in environment)) delete process.env[name];
Object.assign(process.env, environment);
const dataDir = join(root, 'studio');
await mkdir(dataDir, { recursive: true });
await writeFile(
  join(dataDir, 'subagent-defaults.json'),
  JSON.stringify({ version: 1, revision: 'test', global: { model: 'fixture/demo', thinking: '' }, projects: {} }),
);
const app = createApp({ initialCwd: cwd, agentHome, sessionDir, dataDir });
await app.store.project({ cwd });
await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
const url = `http://127.0.0.1:${app.server.address().port}`;
const started = Date.now();
const pass = (label) => console.log(`${String(Date.now() - started).padStart(6)} ms  ${label}`);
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
async function until(check, label, ms = 60000) {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((resolve) => setTimeout(resolve, 20))) {
    const value = await check();
    if (value) return value;
  }
  throw new Error(`Timed out: ${label}`);
}
const start = async (message, options = {}) => {
  const { id } = await api('POST', '/api/runs', { cwd, message, model: 'fixture/demo', ...options });
  return app.runs.get(id);
};
const events = (run, kind) => run.events.map((event) => event.item).filter((item) => item.kind === kind);
const outputs = (run) => JSON.stringify(events(run, 'tool_end').map((item) => item.result));
const finished = async (run) => {
  await until(() => run.finished, 'the end of the run');
  assert.equal(run.status, 'completed', run.error);
  return run;
};
const pending = (run) => until(() => run.interactions.find((item) => item.status === 'pending'), 'a request');
const respond = (run, request, response) =>
  api('POST', `/api/runs/${run.id}/interactions`, { id: request.id, response });
const transcript = async (run) =>
  (await app.store.history(run.sessionId)).messages
    .filter((message) => ['user', 'assistant'].includes(message.role) && message.text)
    .map((message) => message.text);

try {
  let run = await start('Pose une question', { allowQuestions: true });
  let request = await pending(run);
  assert.equal(request.title, QUESTION.question);
  assert.deepEqual(
    request.optionDetails.slice(0, 2).map((option) => option.label),
    ['Vue compacte', 'Vue détaillée'],
  );
  pass('first question on screen (includes the first Python start)');
  // The agent ended its turn: nothing runs while the user thinks.
  await until(() => events(run, 'status').at(-1)?.status === 'turn_end', 'the end of the turn');
  const calls = provider.requests.length;
  await new Promise((resolve) => setTimeout(resolve, 1500));
  assert.equal(provider.requests.length, calls);
  assert.equal(run.status, 'running');
  await respond(run, request, { value: request.options[0] });
  await assert.rejects(respond(run, request, { value: request.options[0] }), { status: 409 });
  await finished(run);
  const answer = `Question de l’agent — ${QUESTION.question}\n→ Vue compacte`;
  assert.deepEqual(await transcript(run), [
    'Pose une question',
    'Il reste un choix à préciser.',
    'Bonjour du moteur Rust. Résultat : \'Shown to the user. The answer will arrive as a message: end your turn once nothing else is left to do.\'',
    answer,
    `C’est noté : ${answer}`,
  ]);
  pass('question: turn ended while waiting, answer delivered as a message and kept in the history');

  const system = JSON.stringify(provider.requests[0].messages[0]);
  assert.match(system, /question\(questions: \[\{question: str, options: \[\{label: str, description: str\}\]\}\]\)/);
  assert.match(system, /roadmap_read\(target\?: /);
  assert.doesNotMatch(system, /new_conversation/);

  run = await start('Pose deux questions', { allowQuestions: true });
  request = await pending(run);
  assert.equal(request.kind, 'questions');
  await respond(run, request, { values: [{ text: 'Ni l’une ni l’autre' }, { skipped: true }] });
  await finished(run);
  assert.match((await transcript(run)).at(-1), /→ Ni l’une ni l’autre[\s\S]*→ Question passée/);
  pass('two questions: free text and skipped');

  run = await start('Pose une question', { allowQuestions: true });
  await pending(run);
  await api('POST', `/api/runs/${run.id}/stop`);
  await until(() => run.finished, 'the stop');
  assert.equal(run.status, 'stopped');
  assert.equal(run.interactions[0].status, 'cancelled');
  run = await start('Pose une question', { allowQuestions: false });
  await finished(run);
  assert.match(outputs(run), /turned questions off/);
  assert.equal(run.interactions.length, 0);
  pass('question: stop while waiting, questions turned off');

  run = await start('/goal Pose une question', { allowQuestions: true });
  request = await pending(run);
  await until(() => events(run, 'goal').at(-1)?.goal?.status === 'paused', 'the goal on hold');
  await respond(run, request, { value: request.options[1] });
  const resumed = () => events(run, 'goal').findLastIndex((item) => item.goal?.status === 'active') > 1;
  await until(resumed, 'the goal again');
  await api('POST', `/api/runs/${run.id}/stop`);
  await until(() => run.finished, 'the stop');
  pass('goal: on hold during the question, then resumed');

  run = await finished(await start('Crée la roadmap'));
  let roadmap = await api('GET', `/api/roadmap?cwd=${encodeURIComponent(cwd)}`);
  let [plan] = (roadmap.document || roadmap).plans;
  assert.equal(plan.title, 'Plan du moteur Rust');
  assert.deepEqual(plan.steps.map((step) => step.text), ['Première étape', 'Deuxième étape']);
  assert.ok(JSON.stringify(plan.sessions).includes(run.sessionId), 'the plan is linked to its conversation');
  pass('Roadmap: created by the agent');

  run = await start('Avance sur la roadmap');
  await until(() => app.roadmapBridge.snapshot(cwd).activity.length === 1, 'the activity on the plan');
  await finished(run);
  assert.deepEqual(app.roadmapBridge.snapshot(cwd).activity, []);
  roadmap = await api('GET', `/api/roadmap?cwd=${encodeURIComponent(cwd)}`);
  [plan] = (roadmap.document || roadmap).plans;
  assert.deepEqual(plan.steps.map((step) => step.done), [true, false]);
  pass('Roadmap: activity shown during the work only, step checked');

  await finished(await start('Confie la roadmap'));
  const child = JSON.stringify(provider.requests.filter((item) => JSON.stringify(item.messages).includes('Lis la roadmap en sous-agent')).at(-1).messages);
  assert.match(child, /Plan du moteur Rust/);
  assert.match(child, /Only the main agent can question the user/);
  pass('sub-agent: reads the Roadmap, cannot question the user');

  run = await finished(await start('Cherche dans les connaissances'));
  assert.match(outputs(run), /[1-9]\d* True True/, outputs(run));
  pass('project knowledge: earlier conversation found and read');

  run = await finished(await start('Arguments invalides'));
  assert.match(outputs(run), /Invalid arguments: .*Expected roadmap_read\(/);
  pass('invalid arguments are explained');

  const count = async () => (await readdir(sessionDir)).filter((name) => name.endsWith('.jsonl')).length;
  const policy = (agentSessionCreation) => api('PATCH', '/api/studio-preferences', { agentSessionCreation });
  let before = await count();
  await policy('deny');
  run = await finished(await start('Ouvre une conversation'));
  assert.match(outputs(run), /did not allow/);
  assert.equal(await count(), before + 1);
  before = await count();
  await policy('ask');
  run = await start('Ouvre une conversation');
  request = await pending(run);
  assert.match(request.title, /nouvelle conversation/);
  await respond(run, request, { confirmed: false });
  await finished(run);
  assert.match(outputs(run), /did not allow/);
  assert.equal(await count(), before + 1);
  before = await count();
  run = await start('Ouvre une conversation');
  await respond(run, await pending(run), { confirmed: true });
  await finished(run);
  assert.match(outputs(run), /ouverte/);
  assert.equal(await count(), before + 2);
  pass('a new conversation follows the setting of the user: refused, asked, allowed');
} catch (error) {
  console.error(root);
  throw error;
} finally {
  await app.close();
  provider.server.closeAllConnections();
  provider.server.close();
}
console.log('Rust engine tools integration PASS', root);
process.exit(0);
