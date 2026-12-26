// Studio's own tools with the real Rust engine and the real Studio server: questions, Roadmap,
// sub-agents, permission to open a conversation. Local model, isolated folders, no cost.
// npm run setup:runtime && node scripts/test-rust-tools-native.mjs
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp } from '../server.mjs';
import { QUESTION, rustHome, rustProvider, rustTestEnvironment } from './fixtures/rust-studio.mjs';

const provider = await rustProvider();
const { root, cwd, agentHome, sessionDir } = await rustHome(provider.baseUrl);
const environment = rustTestEnvironment({
  PRIME_AGENT_GUI_KERNEL_ROOT: process.env.PRIME_STUDIO_TEST_KERNEL_ROOT || root,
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
const of = (sessionId) => [...app.runs.values()].filter((run) => run.sessionId === sessionId);
const events = (run, kind) => run.events.since(0).entries.map((event) => event.item).filter((item) => item.kind === kind);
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
    answer,
    `C’est noté : ${answer}`,
  ]);
  pass('question: turn ended while waiting, answer delivered as a message and kept in the history');

  run = await start('Pose une question', { allowQuestions: true });
  request = await pending(run);
  await until(() => events(run, 'status').at(-1)?.status === 'turn_end', 'the end of the turn');
  await api('POST', `/api/live/sessions/${run.sessionId}/messages`, { cwd, message: 'Clé refusée', mode: 'steer', requestId: 'refused-key-request' });
  await until(() => /Clé de test refusée/.test(JSON.stringify(run.events.since(0).entries)), 'the error of the model');
  await respond(run, request, { value: request.options[1] });
  await finished(run);
  pass('an error of the model, then a good answer: the turn is a success');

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

  // Around Studio's own function, the setting still applies.
  await policy('deny');
  run = await finished(await start('Contourne Studio'));
  const [, hidden] = /([0-9a-f]{8}-[0-9a-f-]{27})/.exec(outputs(run));
  const around = await until(() => of(hidden)[0], 'the hidden conversation');
  await until(() => around.finished, 'its end');
  assert.equal(around.status, 'stopped');
  pass('a conversation opened behind the back of Studio is stopped');

  await policy('allow');
  const done = async () => {
    const { document, plans } = await api('GET', `/api/roadmap?cwd=${encodeURIComponent(cwd)}`);
    return (plans || document.plans)[0].steps.filter((step) => step.done).length;
  };
  const reopen = async () => {
    roadmap = await api('GET', `/api/roadmap?cwd=${encodeURIComponent(cwd)}`);
    [plan] = (roadmap.document || roadmap).plans;
    const [step] = plan.steps;
    await api('POST', '/api/roadmap', {
      cwd,
      action: 'step.check',
      planId: plan.id,
      stepId: step.id,
      done: false,
      expectedRevision: roadmap.revision,
    });
    assert.equal(await done(), 0);
  };
  await reopen();
  const main = await finished(await start('Confie à une conversation'));
  const [, id] = /relecture ([0-9a-f-]{36}) fixture\/demo True/.exec(outputs(main));
  const [opened] = of(id);
  assert.ok(opened, 'the conversation is a run of Studio');
  assert.equal(opened.cwd, cwd);
  await finished(opened);
  assert.equal(await done(), 1, 'it reaches the Roadmap');
  const { projects } = await api('GET', '/api/bootstrap');
  assert.deepEqual(projects.map((project) => project.cwd), [cwd], 'one folder, one project');
  assert.equal(projects[0].sessions.find((session) => session.id === id).title, 'relecture');
  pass('conversation opened by an agent: in its project, live, with the tools of Studio');

  await reopen();
  await finished(await start('Relance la conversation', { sessionId: main.sessionId }));
  const woken = await until(() => of(id)[1], 'the conversation woken by the message');
  await finished(woken);
  assert.equal(woken.prompt, '');
  assert.equal(await done(), 1);
  const [incoming] = events(woken, 'message');
  assert.equal(incoming.message.agentMessage?.text, 'Avance sur la roadmap');
  assert.ok(Date.parse(woken.startedAt) <= Date.parse(woken.events.since(0).entries[0].item.at || new Date()));
  assert.deepEqual(
    [events(woken, 'tool_end').length, events(woken, 'text').map((item) => item.delta).join('')],
    [1, 'Bonjour du moteur Rust. Résultat : coché\n'],
  );
  pass('conversation woken by the message of another agent: followed live, with the tools of Studio');
  await finished(await start('Bonjour', { sessionId: id }));
  const instructions = provider.requests
    .map(({ messages }) => JSON.stringify(messages[0]))
    .filter((system) => system.includes(`${id}.jsonl`));
  assert.match(instructions[0], new RegExp(`receiver_name=.{1,3}${main.sessionId}`));
  assert.deepEqual(new Set(instructions), new Set([instructions[0]]), 'the same with each message');
  pass('the user goes on with that conversation, which still knows who opened it');

  // A name is an address: the engine refuses it twice, and the agent deals with it alone.
  const { sequence } = await api('GET', '/api/desktop-notifications');
  run = await finished(await start('Confie à une conversation'));
  assert.match(outputs(run), /is unavailable: an agent of that name already exists/);
  const { events: announced } = await api('GET', `/api/desktop-notifications?after=${sequence}`);
  assert.deepEqual(announced.map((event) => event.sessionId), [run.sessionId]);
  pass('a name already taken: explained to the agent, not announced to the user');

  const chief = await finished(await start('Demande deux comptes rendus'));
  // The user writes in the meantime: the agents can still reach their chief.
  await finished(await start('Bonjour', { sessionId: chief.sessionId }));
  // The engine can deliver both in one notice.
  const reports = () =>
    of(chief.sessionId)
      .slice(2)
      .flatMap((item) => events(item, 'message'))
      .flatMap((item) => item.message.agentMessage?.text.match(/Compte rendu prêt/g) || []).length;
  await until(() => reports() === 2 && of(chief.sessionId).every((item) => item.finished), 'the reports');
  const helpers = (await api('GET', '/api/bootstrap')).projects[0].sessions.filter((session) => /^compte-rendu-/.test(session.title));
  assert.equal(helpers.length, 2);
  for (const { id: helper } of helpers) assert.match(outputs(of(helper)[0]), /envoyé/);
  pass('two conversations opened together report to the one that opened them');

  // Idle, they stay in the engine to receive messages: Windows then keeps their folder open.
  const git = (...args) =>
    execFileSync('git', ['-c', 'user.name=Studio', '-c', 'user.email=studio@example.com', ...args], { cwd });
  git('init', '--quiet');
  git('commit', '--quiet', '--allow-empty', '-m', 'Start');
  const { worktree } = await api('POST', '/api/worktrees', { cwd, name: 'copie' });
  const inside = await finished(await start('Ouvre une conversation', { cwd: worktree.path }));
  assert.match(outputs(inside), /ouverte/);
  await until(() => [...app.runs.values()].every((item) => item.finished), 'the conversations of the worktree');
  const { worktree: current } = await api('GET', `/api/worktrees/${worktree.id}?cwd=${encodeURIComponent(cwd)}`);
  await api('POST', `/api/worktrees/${worktree.id}/remove`, { cwd, revision: current.revision, confirm: true });
  await assert.rejects(readdir(worktree.path), { code: 'ENOENT' });
  pass('a worktree can be removed while its conversations wait for messages');

  await api('PATCH', '/api/sessions', { id, archived: true });
  run = await finished(await start('Relance la conversation', { sessionId: main.sessionId }));
  assert.match(outputs(run), /No sibling matches/);
  pass('an archived conversation no longer receives messages');

  // Except for the one that Studio had to stop, the engine keeps them all as they were.
  for (const name of await readdir(sessionDir))
    if (!name.includes(hidden))
      assert.doesNotMatch(await readFile(join(sessionDir, name), 'utf8'), /"status":"archived"/, name);
  pass('released conversations are not archived for the engine');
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
