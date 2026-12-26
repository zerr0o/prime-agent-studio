// The user's sub-agent settings with the real Rust engine and the real Studio server: one model
// and one thinking level per level, the skills of the main agent, and the personal instructions
// that replace the global memories. Local models, isolated folders, no cost.
// npm run setup:runtime && node scripts/test-rust-subagents-native.mjs
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createLiveSessionClient } from '../lib/live-session-client.mjs';
import { createApp } from '../server.mjs';
import { rustHome, rustProvider, rustTestEnvironment } from './fixtures/rust-studio.mjs';

const provider = await rustProvider();
const { root, cwd, agentHome, sessionDir } = await rustHome(provider.baseUrl, {
  models: ['demo', 'niveau2', 'niveau3', 'explicite', 'projet'],
});
const environment = rustTestEnvironment({
  PRIME_AGENT_GUI_KERNEL_ROOT: process.env.PRIME_STUDIO_TEST_KERNEL_ROOT || root,
  // The policy of another Studio must stay out of this one.
  PRIME_STUDIO_SUBAGENT_POLICY: join(root, 'autre.json'),
});
for (const name of Object.keys(process.env)) if (!(name in environment)) delete process.env[name];
Object.assign(process.env, environment);
await writeFile(join(root, 'autre.json'), 'illisible');
await writeFile(join(agentHome, 'APPEND_SYSTEM.md'), 'CONSIGNE PERSONNELLE');
const SKILLS = ['alpha', 'beta', 'gamma'];
for (const name of SKILLS) {
  await mkdir(join(agentHome, 'skills', name), { recursive: true });
  await writeFile(
    join(agentHome, 'skills', name, 'SKILL.md'),
    `---\r\nname: ${name}\r\ndescription: Fixture "${name}" & <more>.\r\ndisable-model-invocation: false\r\n---\r\n\r\nBODY_OF_${name.toUpperCase()}\r\n`,
  );
}
const harness = join(agentHome, 'harness');
await mkdir(harness);
const entry = (kind, id, content) => ({
  id, kind, content, title: id, path: 'general', scope: 'global', reference: {}, arguments: {}, metadata: {},
  source: 'agent', version: 1, created_at: '2026-12-01T00:00:00.000Z', updated_at: '2026-12-01T00:00:00.000Z',
});
await writeFile(
  join(harness, 'harness_state.json'),
  JSON.stringify({
    schema: 1,
    entries: {
      prompt: { regle: entry('prompt', 'regle', 'NOTE_GLOBALE') },
      memory: { voisine: entry('memory', 'voisine', 'MEMOIRE_VOISINE') },
      skill: {},
      subagent: {},
    },
    refinements: [{ id: 'r1', trigger: 'REFINEMENT_VOISIN', changes: [], created_at: '2026-12-01T00:00:00.000Z' }],
  }),
);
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
const output = (run) => JSON.stringify(run.events.since(0).entries.map(({ item }) => item).filter((item) => item.kind === 'tool_end'));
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

  // Every skill is listed without a choice, and nothing is said about them.
  const everything = [...provider.requests[0].messages[0].content.matchAll(/<name>([^<]*)<\/name>/g)].map((m) => m[1]);
  assert.ok(SKILLS.every((name) => everything.includes(name)));
  const { commands } = await api('GET', `/api/commands?cwd=${encodeURIComponent(cwd)}`);
  const mine = commands.filter(({ source, builtin }) => source === 'skill' && !builtin).map(({ name }) => name.slice(6));
  const builtin = everything.filter((name) => !mine.includes(name) && name !== 'prime-studio');

  assert.match(systemOf('demo'), /Your sub-agents \(level 2\): fixture\/niveau2 · high/);
  assert.match(systemOf('demo'), /Their sub-agents \(level 3\): fixture\/niveau3 · low/);
  for (const model of ['demo', 'niveau2', 'niveau3']) {
    assert.match(systemOf(model), /CONSIGNE PERSONNELLE/, model);
    assert.equal(systemOf(model).split('<name>prime-studio</name>').length, 2, model);
  }
  pass('instructions: the hierarchy, the skill of Studio once, the own file of the user');

  const everyLevel = ['demo', 'niveau2', 'niveau3'];
  const contextOf = (request) => JSON.stringify(request.messages);
  for (const request of provider.requests) {
    assert.match(contextOf(request), /NOTE_GLOBALE/);
    assert.doesNotMatch(contextOf(request), /VOISINE?|voisine/);
  }
  const asideFile = join(harness, 'memories-aside.json');
  assert.match(await readFile(asideFile, 'utf8'), /MEMOIRE_VOISINE[^]*REFINEMENT_VOISIN/);
  const instructions = await api('GET', '/api/personal-instructions');
  assert.deepEqual([instructions.text, instructions.aside], ['', { count: 1, path: asideFile }]);
  pass('global memories: out of every conversation, kept in a file; global notes stay');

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

  const since = (index) => {
    const requests = provider.requests.slice(index);
    const of = (model) => requests.find((request) => request.model === model);
    return {
      listed: (model) =>
        [...of(model).messages[0].content.matchAll(/<name>([^<]*)<\/name>/g)].map((match) => match[1]),
      system: (model) => of(model).messages[0].content,
      task: (model) => JSON.stringify(of(model).messages.findLast((message) => message.role === 'user')),
    };
  };
  let index = provider.requests.length;
  await policy('/api/subagent-defaults', null, { cwd });
  const inherit = await turn('Délègue sur trois niveaux', { skills: ['alpha'] });
  assert.equal(inherit.status, 'completed', inherit.error);
  let seen = since(index);
  const visible = seen.listed('demo');
  // Skills of the computer (~/.agents) are hidden too; those of the engine never are.
  assert.deepEqual(visible.filter((name) => !['alpha', 'prime-studio'].includes(name)), builtin);
  assert.ok(visible.includes('alpha'));
  // This engine cannot hide a skill from a sub-agent: they see all of them, and Studio says so.
  for (const model of ['niveau2', 'niveau3']) assert.ok(SKILLS.every((name) => seen.listed(model).includes(name)), model);
  assert.ok((await api('GET', '/api/version')).without.includes('subagent-skills'));
  await policy('/api/subagent-defaults', { ...level2, skills: ['beta'], level3: { ...level3, skills: [] } });
  await turn('Délègue sur trois niveaux', { skills: ['alpha', 'beta'] });
  assert.doesNotMatch(JSON.stringify(provider.requests), /lets you use|may use the built-in/);
  pass('skills: hidden from the main agent only, no instruction to the sub-agents');

  index = provider.requests.length;
  await turn('/skill:beta Bonjour', { sessionId: inherit.sessionId });
  seen = since(index);
  assert.deepEqual(seen.listed('demo'), visible);
  assert.match(seen.task('demo'), /BODY_OF_BETA/);
  assert.ok(seen.task('demo').includes(JSON.stringify(join(agentHome, 'skills', 'beta')).slice(1, -1)));
  pass('skills: the list of a conversation does not change, a hidden skill still answers to its name');

  // Live: what each agent does, at every level, and the end of one that is not a direct sub-agent.
  const running = await api('POST', '/api/runs', { cwd, message: 'Délègue longuement', model: 'fixture/demo' });
  const live = createLiveSessionClient(app.runtime.getLiveEndpoint());
  const seenLive = await (async () => {
    for (const end = Date.now() + 60000; Date.now() < end; await new Promise((resolve) => setTimeout(resolve, 100))) {
      const { sessionId } = app.runs.get(running.id);
      const found = sessionId && (await live.getInspector(sessionId, cwd).catch(() => null));
      if (found?.children.length === 2 && found.children[1].activity) return { ...found, sessionId };
    }
    throw new Error('Timed out: live sub-agents');
  })();
  const [relay, writer] = seenLive.children;
  assert.deepEqual([relay.sessionName, relay.thinkingLevel, relay.activity?.kind], ['relais', 'high', 'waiting']);
  assert.deepEqual([writer.sessionName, writer.parentId, writer.activity.kind], ['rédacteur', relay.id, 'writing']);
  assert.ok(relay.lastActivityAt > Date.now() - 60000 && relay.toolUseCount === 1);
  assert.deepEqual(await live.cancelChild(seenLive.sessionId, cwd, writer.id), { cancelled: true });
  live.close();
  for (const end = Date.now() + 60000; !app.runs.get(running.id).finished; await new Promise((resolve) => setTimeout(resolve, 50)))
    assert.ok(Date.now() < end, 'the conversation ends once its last agent is stopped');
  pass('live agents: what each one does at every level, and any of them can be stopped');

  await api('POST', '/api/personal-instructions', { text: 'CONSIGNE_POUR_TOUS', revision: instructions.revision });
  index = provider.requests.length;
  await turn('Bonjour', { sessionId: inherit.sessionId });
  assert.match(since(index).system('demo'), /CONSIGNE_POUR_TOUS/);
  index = provider.requests.length;
  await turn('Délègue sur trois niveaux');
  seen = since(index);
  for (const model of everyLevel) assert.match(seen.system(model), /CONSIGNE_POUR_TOUS/, model);
  assert.match(seen.system('demo'), /suggest adding it to their personal instructions/);
  pass('personal instructions: from the next message of a conversation, in every agent');

  // The engine wakes a sub-agent at rest a few seconds after a message only: the turn must last.
  const reused = await turn('Crée un ancien');
  index = provider.requests.length;
  await turn('Retrouve ton ancien sous-agent', { sessionId: reused.sessionId });
  const answered = provider.requests
    .slice(index)
    .map(({ messages }) => JSON.stringify(messages))
    .filter((text) => !text.includes('Retrouve ton') && /Compte les pages\..*Où en es-tu \?/.test(text));
  assert.equal(answered.length, 1);
  pass('a later message: the same sub-agent goes on, with its own history');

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
