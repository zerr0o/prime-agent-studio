// Real Prime Agent and Python, isolated accounts/sessions and a local deterministic provider.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, writeFile, readFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAgentRuntime } from '../lib/agent.mjs';
import { createLiveSessionClient } from '../lib/live-session-client.mjs';
import { createSubagentDefaultsStore } from '../lib/subagent-defaults.mjs';
import { createStore } from '../lib/store.mjs';
import { createSessionInspector } from '../lib/session-inspector.mjs';
import { createMetrics } from '../lib/metrics.mjs';

const root = await mkdtemp(join(tmpdir(), 'prime-subagent-native-'));
const cwd = join(root, 'project'),
  agentHome = join(root, 'agent'),
  sessionDir = join(agentHome, 'sessions');
await Promise.all(
  [cwd, agentHome, sessionDir, join(cwd, '.prime/agent')].map((p) => mkdir(p, { recursive: true })),
);
await writeFile(join(cwd, '.prime/agent/APPEND_SYSTEM.md'), 'EXISTING_APPEND_PROMPT_MUST_SURVIVE');
const defaults = createSubagentDefaultsStore({ dataDir: join(root, 'data') });
let policy = await defaults.set({ revision: '', policy: {
  model: 'fixture/default', thinking: 'high', level3: { model: 'fixture/nested', thinking: 'low' },
} });
const deadline = setTimeout(() => { console.error('Native subagent fixture exceeded 120 seconds'); process.exit(1); }, 120000);
const requests = [],
  events = [],
  spawned = new Set();
let releaseChildren = false;
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
async function until(check, timeout = 60000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const result = await check();
    if (result) return result;
    await sleep(60);
  }
  throw new Error(`Native subagent fixture timed out. Events: ${JSON.stringify(events.slice(-3))}`);
}
const provider = createServer(async (req, res) => {
  let raw = '';
  for await (const chunk of req) raw += chunk;
  const body = JSON.parse(raw);
  requests.push(body);
  const lastUser = body.messages.findLast((m) => m.role === 'user');
  const prompt = typeof lastUser?.content === 'string' ? lastUser.content : JSON.stringify(lastUser?.content);
  const phase = prompt?.includes('ROOT_FIRST') ? 'first' : prompt?.includes('ROOT_SECOND') ? 'second' : null;
  let code;
  if (phase && !spawned.has(phase)) {
    spawned.add(phase);
    code =
      phase === 'first'
        ? 'import rlm\na = await rlm.spawn("CHILD_DEFAULT_FIRST", name="policy-default", role="explore")\nb = await rlm.spawn("CHILD_EXPLICIT", model="fixture/explicit", thinking="off", name="policy-explicit", role="legacy-unknown")\nprint("CHILDREN_ADMITTED")'
        : 'import rlm\na = await rlm.spawn("CHILD_PROJECT_SECOND", name="policy-project")\nprint("CHILD_ADMITTED")';
  }
  // Emit a real 0.9.5 progress note before holding this child open for inspection.
  if (!phase && body.model === 'default' && !spawned.has('progress-note')) {
    spawned.add('progress-note');
    code =
      'import rlm\nawait rlm.spawn("GRANDCHILD", name="policy-nested")\nresult = await rlm.progress_note("NATIVE_PROGRESS_MARKER")\nassert result.accepted\nprint("PROGRESS_RECORDED")';
  }
  if (!phase && !code) await until(() => releaseChildren);
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  const frame = (delta, finish_reason = null) =>
    res.write(
      `data: ${JSON.stringify({ id: `fixture-${requests.length}`, object: 'chat.completion.chunk', created: 1, model: body.model, choices: [{ index: 0, delta, finish_reason }] })}\n\n`,
    );
  frame({ role: 'assistant' });
  if (code) {
    frame({
      tool_calls: [
        {
          index: 0,
          id: `call_${phase}`,
          type: 'function',
          function: { name: 'ipython', arguments: JSON.stringify({ code }) },
        },
      ],
    });
    frame({}, 'tool_calls');
  } else {
    frame({ content: 'Fixture completed.' });
    frame({}, 'stop');
  }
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
        models: ['parent', 'default', 'explicit', 'project', 'nested'].map((id) => ({
          id,
          name: id,
          reasoning: true,
          input: ['text'],
          contextWindow: 131072,
          maxTokens: 4096,
        })),
      },
    },
  }),
);
await writeFile(join(agentHome, 'auth.json'), '{}');
await writeFile(
  join(agentHome, 'settings.json'),
  JSON.stringify({
    defaultProvider: 'fixture',
    defaultModel: 'parent',
    defaultThinkingLevel: 'medium',
    autoRefine: { enabled: false },
    compaction: { enabled: false },
    retry: { enabled: false },
    telemetry: { enabled: false, noticeShown: true },
  }),
);
const metricsDir = process.env.PRIME_STUDIO_TEST_METRICS ? join(root, 'metrics', 'raw') : undefined;
const expectedMetricSessions = new Set();
const runtime = createAgentRuntime({
  metricsDir,
  agentHome,
  sessionDir,
  subagentPolicyFile: defaults.file,
  env: { ...process.env, PRIME_AGENT_TELEMETRY: '0' },
});
const store = createStore({ sessionDir, dataDir: join(root, 'studio'), initialCwd: cwd });
let client;
try {
  const first = await runtime.start({
    cwd,
    message: 'ROOT_FIRST',
    model: 'fixture/parent',
    thinking: 'medium',
    onEvent: (e) => events.push(e),
  });
  await until(
    () => requests.some((r) => r.model === 'default') && requests.some((r) => r.model === 'explicit'),
  );
  client = createLiveSessionClient(runtime.getLiveEndpoint());
  const live = await until(async () => {
    const snapshot = await client.getInspector(first.sessionId, cwd);
    return snapshot.children.some((child) => child.progressNote === 'NATIVE_PROGRESS_MARKER') && snapshot;
  });
  await until(() => requests.some((r) => r.model === 'nested'));
  const childPrompt = requests.find((r) => r.model === 'default').messages.filter((m) => ['system', 'developer'].includes(m.role));
  assert.match(JSON.stringify(childPrompt), /Your sub-agents \(level 3\): fixture\/nested \u00b7 low/);
  // The live inspector targets root sessions. Check the nested session's native journal.
  const artifacts = join(agentHome, 'session-artifacts', first.sessionId);
  const journals = (await readdir(artifacts, { recursive: true })).filter((name) => name.endsWith('.jsonl'));
  const entries = await Promise.all(journals.map(async (name) => (await readFile(join(artifacts, name), 'utf8')).trim().split('\n').map(JSON.parse)));
  assert.ok(entries.some((rows) => rows[0]?.rlmDepth === 2 && rows.some((row) => row.type === 'thinking_level_change' && row.thinkingLevel === 'low')));
  const progressChild = live.children.find((child) => child.sessionName === 'policy-default');
  assert.equal(progressChild.progressNote, 'NATIVE_PROGRESS_MARKER');
  assert.ok(Number.isFinite(progressChild.lastActivityAt) && progressChild.lastActivityAt > 0);
  assert.equal(live.state.model, 'fixture/parent');
  assert.equal(live.state.thinkingLevel, 'medium');
  assert.equal(live.children.find((c) => c.sessionName === 'policy-default')?.thinkingLevel, 'high');
  assert.equal(live.children.find((c) => c.sessionName === 'policy-explicit')?.thinkingLevel, 'off');
  const firstSystem = JSON.stringify(
    requests[0].messages.filter((m) => ['system', 'developer'].includes(m.role)),
  );
  assert.match(firstSystem, /EXISTING_APPEND_PROMPT_MUST_SURVIVE/);
  assert.match(firstSystem, /## Prime Agent Studio \u2014 subagent defaults/);
  assert.match(firstSystem, /Your sub-agents \(level 2\): fixture\/default \u00b7 high/);
  assert.match(firstSystem, /Their sub-agents \(level 3\): fixture\/nested \u00b7 low/);
  // Same retained root/daemon; a changed project policy updates both the next system prompt and spawn.
  policy = await defaults.set({
    cwd,
    revision: policy.revision,
    policy: { model: 'fixture/project', thinking: 'low' },
  });
  const requestIndex = requests.length;
  await client.send(first.sessionId, cwd, { message: 'ROOT_SECOND', mode: 'follow_up' });
  await until(() => requests.slice(requestIndex).some((r) => r.model === 'project'));
  client.close();
  client = createLiveSessionClient(runtime.getLiveEndpoint());
  const refreshed = await client.getInspector(first.sessionId, cwd);
  assert.equal(refreshed.children.find((c) => c.sessionName === 'policy-project')?.thinkingLevel, 'low');
  assert.equal(refreshed.children.find((c) => c.sessionName === 'policy-default')?.thinkingLevel, 'high');
  const inspectorLive = createSessionInspector({
    store,
    agentHome,
    sessionDir,
    getClient: () => client,
    getRun: () => ({ id: 'live', status: 'running' }),
  });
  const liveView = await inspectorLive.inspect(cwd, first.sessionId);
  const liveStarts = new Map(liveView.agents.map((a) => [a.name, a.startedAt]));
  releaseChildren = true;
  const firstDone = await first.done;
  assert.equal(firstDone.status, 'completed', JSON.stringify(firstDone));
  const inspector = createSessionInspector({
    store,
    agentHome,
    sessionDir,
    getClient: () => null,
    getRun: () => null,
  });
  const saved = await inspector.inspect(cwd, first.sessionId);
  expectedMetricSessions.add(first.sessionId);
  for (const agent of saved.agents) if (agent.sessionId) expectedMetricSessions.add(agent.sessionId);
  assert.equal(saved.agents.find((a) => a.name === 'policy-default')?.thinking, 'high');
  assert.equal(saved.agents.find((a) => a.name === 'policy-explicit')?.thinking, 'off');
  assert.equal(saved.agents.find((a) => a.name === 'policy-project')?.thinking, 'low');
  // SpawnPolicy: historical expected/explicit/actual-at-spawn per child.
  const byName = new Map(saved.agents.map((a) => [a.name, a]));
  assert.equal(saved.agents.find((a) => a.root)?.spawnPolicy, undefined);
  const def = byName.get('policy-default')?.spawnPolicy;
  assert.deepEqual(def?.expected, { model: 'fixture/default', thinking: 'high' });
  assert.deepEqual(def?.actual, { model: 'fixture/default', thinking: 'high' });
  assert.equal(def?.source, 'studio');
  assert.deepEqual(def?.explicit, { model: false, thinking: false });
  assert.equal(def?.depth, 1);
  assert.equal(def?.level, 2);
  const exp = byName.get('policy-explicit')?.spawnPolicy;
  assert.deepEqual(exp?.expected, { model: 'fixture/default', thinking: 'high' });
  assert.deepEqual(exp?.actual, { model: 'fixture/explicit', thinking: 'off' });
  assert.equal(exp?.source, 'explicit');
  assert.deepEqual(exp?.explicit, { model: true, thinking: true });
  const proj = byName.get('policy-project')?.spawnPolicy;
  assert.deepEqual(proj?.expected, { model: 'fixture/project', thinking: 'low' });
  assert.deepEqual(proj?.actual, { model: 'fixture/project', thinking: 'low' });
  assert.equal(proj?.source, 'studio');
  // Real isolated native grandchild via policy-nested delegation.
  const nested = saved.agents.find((a) => a.name === 'policy-nested');
  assert.ok(nested, 'expected a saved grandchild agent');
  assert.equal(nested?.depth, 2);
  assert.equal(nested?.level, 3);
  assert.equal(nested?.parentId, byName.get('policy-default')?.id);
  assert.deepEqual(nested?.spawnPolicy?.expected, { model: 'fixture/nested', thinking: 'low' });
  assert.deepEqual(nested?.spawnPolicy?.actual, { model: 'fixture/nested', thinking: 'low' });
  assert.equal(nested?.spawnPolicy?.source, 'studio');
  // No retroactive hierarchy warning for Studio-applied defaults: configured
  // expected matches actual-at-spawn. Explicit overrides differ by design and
  // carry source/explicit flags instead of a warning.
  for (const agent of saved.agents) {
    const policy = agent.spawnPolicy;
    if (!policy || policy.source !== 'studio') continue;
    if (policy.expected.model) assert.equal(policy.actual.model, policy.expected.model, agent.name);
    if (policy.expected.thinking) assert.equal(policy.actual.thinking, policy.expected.thinking, agent.name);
  }
  // Timing/task hierarchy fields: stable startedAt, bounded task, saved finish.
  const rootAgent = saved.agents.find((a) => a.root);
  assert.equal(rootAgent?.depth, 0);
  assert.equal(rootAgent?.level, 1);
  assert.ok(Number.isFinite(rootAgent?.startedAt));
  assert.match(rootAgent?.task || '', /ROOT_FIRST/);
  for (const [name, want] of [['policy-default', 'CHILD_DEFAULT_FIRST'], ['policy-explicit', 'CHILD_EXPLICIT'], ['policy-project', 'CHILD_PROJECT_SECOND'], ['policy-nested', 'GRANDCHILD']]) {
    const agent = byName.get(name);
    assert.ok(agent, `expected saved agent ${name}`);
    assert.equal(agent.depth, name === 'policy-nested' ? 2 : 1);
    assert.ok(Number.isFinite(agent.startedAt), name);
    assert.match(agent.task || '', new RegExp(want), name);
    assert.ok(!(agent.task || '').includes('Fixture completed'), name);
    assert.ok(Number.isFinite(agent.endedAt), name);
    assert.ok(Number.isFinite(agent.durationMs) && agent.durationMs >= 0, name);
    assert.equal(agent.endedAt - agent.startedAt, agent.durationMs, name);
  }
  // startedAt stays the same once history appears (spawn record first).
  for (const [name, at] of liveStarts) {
    if (name && Number.isFinite(at)) assert.equal(byName.get(name)?.startedAt, at, name);
  }
  const secondRequest = requests
    .slice(requestIndex)
    .find(
      (r) =>
        r.model === 'parent' &&
        JSON.stringify(r.messages.findLast((m) => m.role === 'user')).includes('ROOT_SECOND'),
    );
  const secondSystem = JSON.stringify(
    secondRequest.messages.filter((m) => ['system', 'developer'].includes(m.role)),
  );
  assert.match(secondSystem, /Your sub-agents \(level 2\): fixture\/project/);
  assert.doesNotMatch(secondSystem, /Your sub-agents \(level 2\): fixture\/default/);
  assert.match(secondSystem, /EXISTING_APPEND_PROMPT_MUST_SURVIVE/);
  assert.deepEqual(
    JSON.parse(await readFile(join(agentHome, 'settings.json'), 'utf8')).defaultModel,
    'parent',
  );
  console.log(
    JSON.stringify(
      {
        passed: true,
        checks: [
          'legacy role arguments ignored; general defaults and explicit model/thinking still apply',
          'native defaults applied to Python delegation',
          'explicit model/thinking preserved',
          'live and historical thinking',
          'native progress_note and lastActivityAt reach the live inspector',
          'dynamic per-project system prompt on resumed session',
          'existing prompt and children preserved',
          'spawnPolicy expected/actual-at-spawn with explicit source per child',
          'real native grandchild with depth/level/task/timing plus explicit field',
          'stable startedAt across live and saved views, no retroactive warning',
        ],
        root,
      },
      null,
      2,
    ),
  );
} finally {
  releaseChildren = true;
  client?.close();
  await runtime.close();
  await new Promise((done) => provider.close(done));
  if (metricsDir) {
    const rows = [];
    for (const name of await readdir(metricsDir)) {
      if (!name.endsWith('.jsonl')) continue;
      assert.match(name, /^\d{4}-\d{2}-\d{2}--/, 'Raw files are partitioned by UTC day');
      const content = await readFile(join(metricsDir, name), 'utf8');
      assert.doesNotMatch(content, /ROOT_FIRST|CHILD_DEFAULT_FIRST|NATIVE_PROGRESS_MARKER|Fixture completed|fixture-only|authorization/i);
      rows.push(...content.trim().split('\n').filter(Boolean).map(JSON.parse));
    }
    assert.ok(rows.every((row) => !['agent_start', 'agent_end', 'turn_start'].includes(row.type)), 'Unused lifecycle events are not recorded');
    const requests = rows.filter((row) => row.type === 'message_end');
    assert.ok(expectedMetricSessions.size >= 3, 'The existing fixture must expose its parent and two children');
    for (const id of expectedMetricSessions)
      assert.ok(requests.some((row) => row.sessionId === id), `Missing metrics for session ${id}`);
    assert.equal(new Set(rows.map((row) => row.id)).size, rows.length, 'Event ids must be unique');
    assert.equal(new Set(requests.map((row) => `${row.sessionId}:${row.messageTs}`)).size, requests.length, 'Each provider message is captured once');
    assert.ok(rows.some((row) => row.depth > 0 && row.parentSession), 'Child lineage comes from event context');
    const metrics = createMetrics({ dataDir: root, sessionDir, artifactDir: join(agentHome, 'session-artifacts') });
    try {
      await metrics.refresh();
      const first = await metrics.summary();
      await metrics.refresh();
      const second = await metrics.summary();
      assert.equal(first.totals.messages, requests.length, 'Live events and persisted history must deduplicate');
      assert.equal(second.totals.messages, first.totals.messages, 'Repeated ingestion must be idempotent');
      console.log(JSON.stringify({ metricsPassed: true, sessions: expectedMetricSessions.size, messages: requests.length, records: rows.length, root }, null, 2));
    } finally {
      await metrics.close();
    }
  }
}

clearTimeout(deadline);
