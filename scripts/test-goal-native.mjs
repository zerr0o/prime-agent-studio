// Goals through the Studio adapter: real installed engine and Python, fake local model.
// No user account, session, daemon or project is used.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAgentRuntime } from '../lib/agent.mjs';
import { createLiveSessionClient } from '../lib/live-session-client.mjs';
import { engineMessage } from '../lib/commands.mjs';
import { createStore } from '../lib/store.mjs';

const root = await mkdtemp(join(tmpdir(), 'prime-goal-native-'));
const cwd = join(root, 'project'),
  agentHome = join(root, 'agent'),
  sessionDir = join(agentHome, 'sessions');
await Promise.all([cwd, sessionDir].map((path) => mkdir(path, { recursive: true })));
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
async function until(check, label, timeout = 90000) {
  for (const deadline = Date.now() + timeout; Date.now() < deadline; await sleep(40)) {
    const value = await check();
    if (value) return value;
  }
  throw new Error(`Timed out: ${label}`);
}
async function bounded(promise, label) {
  let timer;
  const guard = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`Timed out: ${label}`)), 90000);
  });
  return Promise.race([promise, guard]).finally(() => clearTimeout(timer));
}

// The model answers "ok" until `script` says otherwise for the next request.
const requests = [];
let script = () => ({});
const provider = createServer(async (req, res) => {
  let raw = '';
  for await (const chunk of req) raw += chunk;
  const { messages } = JSON.parse(raw);
  const text = (content) =>
    typeof content === 'string' ? content : content.map((part) => part.text || '').join('\n');
  requests.push(text(messages.findLast((message) => message.role === 'user').content));
  const { code, status, delay = 30 } = script(messages.at(-1).role === 'tool');
  if (status) {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    const message =
      status === 429 ? 'You have hit your usage limit. Try again in 20 minutes' : 'Fixture refusal';
    return res.end(JSON.stringify({ error: { message, type: 'fixture' } }));
  }
  await sleep(delay);
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  const frame = (delta, finish_reason = null) =>
    res.write(
      `data: ${JSON.stringify({ id: 'x', object: 'chat.completion.chunk', created: 1, model: 'm', choices: [{ index: 0, delta, finish_reason }] })}\n\n`,
    );
  frame({ role: 'assistant' });
  if (code)
    frame({
      tool_calls: [
        {
          index: 0,
          id: `call_${requests.length}`,
          type: 'function',
          function: { name: 'ipython', arguments: JSON.stringify({ code }) },
        },
      ],
    });
  else frame({ content: 'ok' });
  frame({}, code ? 'tool_calls' : 'stop');
  res.end('data: [DONE]\n\n');
});
await new Promise((done) => provider.listen(0, '127.0.0.1', done));
await writeFile(
  join(agentHome, 'models.json'),
  JSON.stringify({
    providers: {
      fixture: {
        api: 'openai-completions',
        baseUrl: `http://127.0.0.1:${provider.address().port}/v1`,
        apiKey: 'fixture-only',
        models: [
          {
            id: 'm',
            name: 'Fixture',
            reasoning: false,
            input: ['text'],
            contextWindow: 131072,
            maxTokens: 4096,
          },
        ],
      },
    },
  }),
);
await writeFile(join(agentHome, 'auth.json'), '{}');
await writeFile(
  join(agentHome, 'settings.json'),
  JSON.stringify({
    defaultProvider: 'fixture',
    defaultModel: 'm',
    defaultThinkingLevel: 'off',
    autoRefine: { enabled: false },
    compaction: { enabled: false },
    // Quick failures, and a quota reset long enough to park the session.
    retry: { enabled: true, maxRetries: 0, provider: { waitForUsage: { maxWaitMs: 500 } } },
    telemetry: { enabled: false, noticeShown: true },
  }),
);
const runtime = createAgentRuntime({
  agentHome,
  sessionDir,
  kernelRoot: root,
  env: { ...process.env, PRIME_AGENT_TELEMETRY: '0' },
});
const store = createStore({ sessionDir, dataDir: join(root, 'data') });
const checks = [];
const check = (name) => {
  checks.push(name);
  console.log('ok - ' + name);
};
async function run(message, { sessionId, allowQuestions = true } = {}) {
  const events = [];
  const goals = [];
  const sessionFile = sessionId && (await store.history(sessionId)).file;
  const handle = await bounded(
    runtime.start({
      cwd,
      message: engineMessage(message),
      model: 'fixture/m',
      thinking: 'off',
      allowQuestions,
      sessionId,
      sessionFile,
      onEvent: (event) =>
        (event.kind === 'goal' ? goals : events).push(event.kind === 'goal' ? event.goal : event),
    }),
    'start',
  );
  return { handle, events, goals, first: requests.length };
}
let client;
try {
  // 1. A goal that idles stops by itself, in both engine modes.
  for (const allowQuestions of [true, false]) {
    requests.length = 0;
    const objective = 'Première ligne\n- deuxième ligne\n- troisième';
    const idle = await run(`/goal ${objective}`, { allowQuestions });
    const done = await bounded(idle.handle.done, 'idle goal');
    assert.equal(done.status, 'completed', done.error);
    assert.equal(requests.length, 4, 'the first answer, then exactly three idle continuations');
    assert.ok(requests[0].includes(objective), 'the model reads the line breaks of the objective');
    assert.deepEqual(
      idle.goals.map((goal) => [goal.status, goal.continuations]),
      [
        ['active', 0],
        ['active', 1],
        ['active', 2],
        ['active', 3],
        ['paused', 3],
      ],
    );
    assert.equal(idle.goals.at(-1).idle, true);
    const saved = await store.history(idle.handle.sessionId);
    assert.equal(saved.goal.status, 'paused');
    assert.equal(saved.goal.idle, true);
    assert.equal(saved.goal.objective, objective);
    assert.ok(saved.title.startsWith('Première ligne - deuxième'), saved.title);
    const command = saved.messages.find((message) => message.customType === 'session_slash_command');
    assert.equal(command.text, `/goal ${objective}`);
    assert.deepEqual(
      saved.messages.filter((message) => message.continuation).map((message) => message.continuation),
      [1, 2, 3],
    );
    assert.ok(saved.messages.find((message) => message.customType === 'session_slash_command_result').echo);
    if (!allowQuestions) continue;
    // Resuming is the user's choice: the count starts again.
    const resumed = await run('/goal resume', { sessionId: idle.handle.sessionId });
    assert.equal((await bounded(resumed.handle.done, 'resumed idle goal')).status, 'completed');
    assert.equal(resumed.goals.at(-1).continuations, 6);
    assert.equal(resumed.goals.at(-1).idle, true);
    assert.deepEqual(
      (await store.history(idle.handle.sessionId)).messages.flatMap((message) => message.continuation || []),
      [1, 2, 3, 4, 5, 6],
      'the line of a resume is not a continuation',
    );
  }
  check('An idle goal pauses itself after three continuations, multi-line objective intact');

  // 2. Stop during Python: nothing restarts, the next message is accepted, resuming keeps the counters.
  const gate = join(cwd, 'gate');
  const busy = `from pathlib import Path\nimport time\nPath(${JSON.stringify(gate)}).write_text('ready')\nfor _ in range(1200):\n    time.sleep(0.05)`;
  for (const allowQuestions of [true, false]) {
    await rm(gate, { force: true });
    requests.length = 0;
    script = (afterTool) => (afterTool ? {} : { code: busy });
    const stopped = await run('/goal Objectif interrompu', { allowQuestions });
    await until(
      () =>
        readFile(gate).then(
          () => true,
          () => false,
        ),
      'busy Python',
    );
    const id = stopped.handle.sessionId;
    assert.equal((await bounded(stopped.handle.cancel(), 'stop')).status, 'stopped');
    script = () => ({});
    assert.equal((await store.history(id)).goal.status, 'paused', 'an interrupted goal reads as paused');
    requests.length = 0;
    const message = await run('Bonjour', { sessionId: id, allowQuestions });
    const answered = await bounded(message.handle.done, 'message after stop');
    assert.equal(answered.status, 'completed', answered.error);
    assert.equal(requests.length, 1, 'an ordinary message never restarts the goal');
    requests.length = 0;
    const resumed = await run('/goal resume', { sessionId: id, allowQuestions });
    await until(() => resumed.goals.some((goal) => goal.continuations >= 2), 'resumed goal');
    assert.equal(resumed.goals[0].status, 'active');
    assert.equal(resumed.goals[0].id, stopped.goals[0].id, 'same goal, same counters');
    await bounded(resumed.handle.done, 'resumed goal end');
  }
  check('Stop holds the goal, the next message is accepted and does not restart it');

  // 3. Pause and resume during a run, with the answer in progress.
  script = () => ({ delay: 400 });
  requests.length = 0;
  const live = await run('/goal Objectif en direct');
  await until(() => live.goals.some((goal) => goal.continuations === 1), 'first continuation');
  client = createLiveSessionClient(runtime.getLiveEndpoint());
  await client.send(live.handle.sessionId, cwd, { message: '/goal pause', mode: 'steer' });
  assert.equal((await bounded(live.handle.done, 'live pause')).status, 'completed');
  assert.equal(live.goals.at(-1).status, 'paused');
  assert.equal(live.goals.at(-1).idle, undefined);
  client.close();
  client = null;
  check('A live pause ends the run without another model call');

  // 4. A provider error leaves a goal that can be resumed with its counters.
  requests.length = 0;
  let calls = 0;
  script = () => (++calls === 2 ? { status: 400 } : {});
  const failed = await run('/goal Objectif en erreur');
  assert.equal((await bounded(failed.handle.done, 'failing goal')).status, 'failed');
  assert.equal(failed.goals.at(-1).status, 'error');
  assert.match(failed.goals.at(-1).error, /Fixture refusal/);
  const retried = await run('/goal resume', { sessionId: failed.handle.sessionId });
  await until(() => retried.goals.some((goal) => goal.continuations >= 2), 'retried goal');
  assert.equal(retried.goals[0].status, 'active');
  await bounded(retried.handle.done, 'retried goal end');
  check('A goal stopped by an error resumes');

  // A spent quota parks the engine, which the closed run never wakes: the goal waits too.
  calls = 0;
  script = () => (++calls === 2 ? { status: 429 } : {});
  const parked = await run('/goal Objectif sans quota');
  assert.equal((await bounded(parked.handle.done, 'quota')).status, 'failed');
  assert.equal((await store.history(parked.handle.sessionId)).goal.status, 'paused');
  requests.length = 0;
  const later = await run('Bonjour', { sessionId: parked.handle.sessionId });
  assert.equal((await bounded(later.handle.done, 'message after quota')).status, 'completed');
  assert.equal(requests.length, 1);
  check('A goal stopped by a spent quota waits for the user');

  // 5. A goal created then completed by the agent itself.
  calls = 0;
  script = (afterTool) =>
    afterTool
      ? {}
      : { code: ++calls === 1 ? 'await goal.create("Créé par l’agent")' : 'await goal.complete()' };
  const own = await run('Travaille en autonomie');
  assert.equal((await bounded(own.handle.done, 'agent goal')).status, 'completed');
  assert.deepEqual([...new Set(own.goals.map((goal) => goal.status))], ['active', 'complete']);
  assert.equal((await store.history(own.handle.sessionId)).goal.status, 'complete');
  const after = await run('Merci', { sessionId: own.handle.sessionId });
  script = () => ({});
  await bounded(after.handle.done, 'message after completion');
  assert.equal(
    (await store.history(own.handle.sessionId)).goal,
    null,
    'a reached goal leaves with the next message',
  );
  check('A goal created by the agent is followed until completion');
  console.log(JSON.stringify({ passed: true, checks }));
} finally {
  client?.close();
  await runtime.close();
  provider.closeAllConnections();
  await new Promise((done) => provider.close(done));
  await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 }).catch(() => {});
}
