// Real Prime Agent engine with a local deterministic provider: which skills each
// agent level sees, and that the choice of a session never changes afterwards.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAgentRuntime } from '../lib/agent.mjs';
import { createSubagentDefaultsStore } from '../lib/subagent-defaults.mjs';

const root = await mkdtemp(join(tmpdir(), 'prime-skills-native-'));
const cwd = join(root, 'project'), agentHome = join(root, 'agent'), sessionDir = join(agentHome, 'sessions');
await Promise.all([cwd, sessionDir].map((path) => mkdir(path, { recursive: true })));
const SKILLS = ['alpha', 'beta', 'gamma'];
for (const name of SKILLS) {
  await mkdir(join(agentHome, 'skills', name), { recursive: true });
  await writeFile(join(agentHome, 'skills', name, 'SKILL.md'),
    `---\nname: ${name}\ndescription: Fixture "${name}" & <more>.\n---\n\nBODY_OF_${name.toUpperCase()}\n`);
}
const defaults = createSubagentDefaultsStore({ dataDir: join(root, 'data') });
const deadline = setTimeout(() => { console.error('Skills fixture exceeded 180 seconds'); process.exit(1); }, 180000);
const requests = [], spawned = new Set();
const text = (message) => (typeof message?.content === 'string' ? message.content : JSON.stringify(message?.content || ''));
const provider = createServer(async (req, res) => {
  let raw = '';
  for await (const chunk of req) raw += chunk;
  const body = JSON.parse(raw);
  const users = body.messages.filter((m) => m.role === 'user').map(text).join('\n');
  const marker = users.match(/(?:GRANDCHILD|CHILD|ROOT)_[A-Z]+/g)?.at(-1);
  requests.push({ marker, users, system: body.messages.filter((m) => ['system', 'developer'].includes(m.role)).map(text).join('\n') });
  let code;
  if (marker && !marker.startsWith('GRANDCHILD') && marker !== 'ROOT_AGAIN' && !spawned.has(marker)) {
    spawned.add(marker);
    const child = marker.startsWith('ROOT') ? marker.replace('ROOT', 'CHILD') : `GRAND${marker}`;
    code = `import rlm\nawait rlm.spawn("${child}", name="${child.toLowerCase().replaceAll('_', '-')}")\nprint("ADMITTED")`;
  }
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  const frame = (delta, finish_reason = null) => res.write(`data: ${JSON.stringify({ id: 'fixture', object: 'chat.completion.chunk',
    created: 1, model: body.model, choices: [{ index: 0, delta, finish_reason }] })}\n\n`);
  frame({ role: 'assistant' });
  if (code) frame({ tool_calls: [{ index: 0, id: `call_${marker}`, type: 'function', function: { name: 'ipython', arguments: JSON.stringify({ code }) } }] });
  else frame({ content: 'Fixture completed.' });
  frame({}, code ? 'tool_calls' : 'stop');
  res.end('data: [DONE]\n\n');
});
await new Promise((done) => provider.listen(0, '127.0.0.1', done));
await writeFile(join(agentHome, 'models.json'), JSON.stringify({ providers: { fixture: {
  api: 'openai-completions', baseUrl: `http://127.0.0.1:${provider.address().port}/v1`, apiKey: 'fixture-only',
  models: [{ id: 'parent', name: 'parent', reasoning: false, input: ['text'], contextWindow: 131072, maxTokens: 4096 }],
} } }));
await writeFile(join(agentHome, 'auth.json'), '{}');
await writeFile(join(agentHome, 'settings.json'), JSON.stringify({ defaultProvider: 'fixture', defaultModel: 'parent',
  autoRefine: { enabled: false }, compaction: { enabled: false }, retry: { enabled: false }, telemetry: { enabled: false, noticeShown: true } }));
const createRuntime = () => createAgentRuntime({ agentHome, sessionDir, subagentPolicyFile: defaults.file,
  env: { ...process.env, PRIME_AGENT_TELEMETRY: '0' } });
let runtime = createRuntime();
async function until(check) {
  const end = Date.now() + 60000;
  while (Date.now() < end) {
    const result = check();
    if (result) return result;
    await new Promise((done) => setTimeout(done, 60));
  }
  throw new Error(`Timed out: ${JSON.stringify(requests.map((r) => r.marker))}`);
}
const listed = (request) => [...request.system.matchAll(/<name>([^<]*)<\/name>/g)].map((match) => match[1]);
const own = (request) => listed(request).filter((name) => SKILLS.includes(name));
const seen = (marker) => until(() => requests.find((r) => r.marker === marker));
const HINT = /do not see every skill/;
async function run(message, options = {}) {
  const handle = await runtime.start({ cwd, message, model: 'fixture/parent', ...options });
  const done = await handle.done;
  assert.equal(done.status, 'completed', JSON.stringify(done));
  return handle.sessionId;
}
try {
  // Nothing chosen: unchanged behavior at every level.
  await run('ROOT_DEFAULT');
  for (const marker of ['ROOT_DEFAULT', 'CHILD_DEFAULT', 'GRANDCHILD_DEFAULT']) assert.deepEqual(own(await seen(marker)), SKILLS, marker);
  assert.doesNotMatch((await seen('ROOT_DEFAULT')).system, HINT);

  // Only the conversation is restricted: its subagents inherit the choice.
  const first = await run('ROOT_INHERIT', { skills: ['alpha'] });
  for (const marker of ['ROOT_INHERIT', 'CHILD_INHERIT', 'GRANDCHILD_INHERIT']) {
    assert.deepEqual(own(await seen(marker)), ['alpha'], marker);
    // Skills of the computer (~/.agents) are hidden too; those of the engine never are.
    const others = listed(await seen(marker)).filter((name) => name !== 'alpha');
    assert.ok(['edit', 'agent-message', 'mcp'].every((name) => others.includes(name)), 'engine skills stay listed');
  }

  // Each level has its own choice, and the parent knows that skills are missing below.
  let saved = await defaults.set({ revision: '', policy: { model: '', thinking: '', skills: ['beta'], level3: { model: '', thinking: '', skills: [] } } });
  await run('ROOT_LEVELS', { skills: ['alpha', 'beta'] });
  assert.deepEqual(own(await seen('ROOT_LEVELS')), ['alpha', 'beta']);
  assert.match((await seen('ROOT_LEVELS')).system, HINT);
  assert.deepEqual(own(await seen('CHILD_LEVELS')), ['beta']);
  assert.deepEqual(own(await seen('GRANDCHILD_LEVELS')), []);

  // A level can also show more than its parent. Level 3 inherits level 2.
  saved = await defaults.set({ revision: saved.revision, policy: { model: '', thinking: '', skills: 'all' } });
  await run('ROOT_NONE', { skills: [] });
  assert.deepEqual(own(await seen('ROOT_NONE')), []);
  assert.deepEqual(own(await seen('CHILD_NONE')), SKILLS);
  assert.deepEqual(own(await seen('GRANDCHILD_NONE')), SKILLS);

  // After a full restart the first session keeps its list, whatever is asked now,
  // and a hidden skill can still be called by name.
  await runtime.close();
  runtime = createRuntime();
  await run('/skill:beta ROOT_AGAIN', { sessionId: first, skills: 'all' });
  const again = await seen('ROOT_AGAIN');
  assert.deepEqual(own(again), ['alpha']);
  assert.match(again.users, /BODY_OF_BETA/);
  const systemOf = (request) => request.system.slice(request.system.indexOf('<available_skills>'), request.system.indexOf('</available_skills>'));
  assert.equal(systemOf(again), systemOf(await seen('ROOT_INHERIT')), 'the cached skill list is byte-identical');
  console.log('Skills: default, inheritance, per-level choice, engine skills kept, fixed after restart, /skill:name on a hidden skill OK.');
} finally {
  clearTimeout(deadline);
  await runtime.close();
  await new Promise((done) => provider.close(done));
}
