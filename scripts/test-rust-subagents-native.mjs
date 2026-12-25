// The user's sub-agent settings with the real Rust engine and the real Studio server: one model
// and one thinking level per level of sub-agents. Local models, isolated folders, no cost.
// PRIME_RUST_CLI=<path to prime-agent.exe> node scripts/test-rust-subagents-native.mjs
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp } from '../server.mjs';
import { rustHome, rustProvider, rustTestEnvironment } from './fixtures/rust-studio.mjs';

const cliPath = process.env.PRIME_RUST_CLI;
if (!cliPath) throw new Error('Set PRIME_RUST_CLI to the prime-agent binary.');
const provider = await rustProvider();
const { root, cwd, agentHome, sessionDir } = await rustHome(provider.baseUrl, {
  models: ['demo', 'niveau2', 'niveau3', 'explicite', 'projet'],
});
const environment = rustTestEnvironment({
  PRIME_AGENT_CLI: cliPath,
  PRIME_AGENT_GUI_KERNEL_ROOT: process.env.PRIME_RUST_KERNEL_ROOT || root,
  // The policy of another Studio must stay out of this one.
  PRIME_STUDIO_SUBAGENT_POLICY: join(root, 'autre.json'),
});
for (const name of Object.keys(process.env)) if (!(name in environment)) delete process.env[name];
Object.assign(process.env, environment);
await writeFile(join(root, 'autre.json'), 'illisible');
await writeFile(join(agentHome, 'APPEND_SYSTEM.md'), 'CONSIGNE PERSONNELLE');
const settings = await readFile(join(agentHome, 'settings.json'), 'utf8');
const dataDir = join(root, 'studio');
await mkdir(dataDir, { recursive: true });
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
const policy = async (path, value, extra = {}) => {
  const { revision } = await api('GET', `/api/subagent-defaults?cwd=${encodeURIComponent(cwd)}`);
  return api('POST', path, { revision, policy: value, ...extra });
};
async function turn(message, options = {}) {
  const { id } = await api('POST', '/api/runs', { cwd, message, model: 'fixture/demo', thinking: 'medium', ...options });
  const run = app.runs.get(id);
  for (const end = Date.now() + 90000; !run.finished; await new Promise((resolve) => setTimeout(resolve, 20)))
    if (Date.now() > end) throw new Error(`Timed out: ${message}`);
  return run;
}
const output = (run) => JSON.stringify(run.events.map(({ item }) => item).filter((item) => item.kind === 'tool_end'));
const agentsOf = async (run) => {
  const query = `cwd=${encodeURIComponent(cwd)}&sessionId=${run.sessionId}`;
  const { agents } = await api('GET', `/api/inspector?${query}`);
  return new Map(agents.map((agent) => [agent.name, agent]));
};
const used = (requests) =>
  Object.fromEntries(requests.map((request) => [request.model, request.reasoning_effort || '']));
const systemOf = (model) => JSON.stringify(provider.requests.find((request) => request.model === model).messages[0]);

try {
  await policy('/api/subagent-defaults', {
    model: 'fixture/niveau2',
    thinking: 'high',
    level3: { model: 'fixture/niveau3', thinking: 'low' },
  });
  const first = await turn('Délègue sur trois niveaux');
  assert.equal(first.status, 'completed', first.error);
  assert.match(output(first), /fixture\/niveau2 fixture\/explicite None/);
  assert.deepEqual(used(provider.requests), { demo: 'medium', niveau2: 'high', explicite: 'low', niveau3: 'low' });
  pass('three levels: each with the model and the thinking level of the user; a named model wins');

  assert.match(systemOf('demo'), /Your sub-agents \(level 2\): fixture\/niveau2 · high/);
  assert.match(systemOf('demo'), /Their sub-agents \(level 3\): fixture\/niveau3 · low/);
  for (const model of ['demo', 'niveau2', 'niveau3']) {
    assert.match(systemOf(model), /CONSIGNE PERSONNELLE/, model);
    assert.equal(systemOf(model).split('<name>prime-studio</name>').length, 2, model);
  }
  pass('instructions: the hierarchy, the skill of Studio once, the own file of the user');

  let agents = await agentsOf(first);
  const trace = (name) => {
    const { level, model, thinking, spawnPolicy } = agents.get(name);
    return [level, model, thinking, spawnPolicy.source, spawnPolicy.expected, spawnPolicy.actual];
  };
  const level2 = { model: 'fixture/niveau2', thinking: 'high' };
  const level3 = { model: 'fixture/niveau3', thinking: 'low' };
  const named = { model: 'fixture/explicite', thinking: 'low' };
  assert.deepEqual(trace('niveau-2'), [2, level2.model, 'high', 'studio', level2, level2]);
  assert.deepEqual(trace('niveau-3'), [3, level3.model, 'low', 'studio', level3, level3]);
  assert.deepEqual(trace('explicite'), [2, named.model, 'low', 'explicit', level2, named]);
  assert.equal(agents.get('niveau-3').parentId, agents.get('niveau-2').id);
  pass('Agents tab: levels, models, thinking and the choice of each agent');

  await policy('/api/subagent-defaults', { model: 'fixture/projet', thinking: '' }, { cwd });
  const calls = provider.requests.length;
  const second = await turn('Délègue pour ce projet', { sessionId: first.sessionId });
  assert.equal(second.status, 'completed', second.error);
  assert.deepEqual(used(provider.requests.slice(calls)), { demo: 'medium', projet: 'medium' });
  agents = await agentsOf(second);
  assert.equal(agents.get('niveau-2').model, 'fixture/niveau2');
  assert.deepEqual(agents.get('projet').spawnPolicy.expected, { model: 'fixture/projet', thinking: '' });
  pass('same conversation: the exception of the project applies, the first agents keep their model');

  assert.equal(await readFile(join(agentHome, 'settings.json'), 'utf8'), settings);
  pass('settings of the user unchanged');
} catch (error) {
  console.error(root);
  throw error;
} finally {
  await app.close();
  provider.server.closeAllConnections();
  provider.server.close();
}
console.log('Rust engine sub-agents integration PASS', root);
process.exit(0);
