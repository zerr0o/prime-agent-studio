// Computer Use with the real Rust engine and the real Studio server. The desktop is false: no
// screenshot of this computer, no mouse, no keyboard. Local model, no account, no cost.
// PRIME_RUST_CLI=<path to prime-agent.exe> node scripts/test-rust-computer-native.mjs
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp } from '../server.mjs';
import { rustHome, rustProvider, rustTestEnvironment } from './fixtures/rust-studio.mjs';
import { png } from './fixtures/png.mjs';

const cliPath = process.env.PRIME_RUST_CLI;
if (!cliPath) throw new Error('Set PRIME_RUST_CLI to the prime-agent binary.');
const provider = await rustProvider();
const { root, cwd, agentHome, sessionDir } = await rustHome(provider.baseUrl, { models: ['demo', 'bureau'] });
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

// A window of 3200 x 1800 on screen, captured at half its size: larger than what the engine
// leaves as it is, and with too many details to compress well.
const size = { width: 1600, height: 900 };
const screenshot = png(size, randomBytes(size.width * size.height)).toString('base64');
const desktop = { acts: [], stops: 0 };
const bounds = { x: 100, y: 50, width: 3200, height: 1800 };
const window = { id: 'w1', title: 'Essai', processName: 'essai.exe', processId: 1, bounds, foreground: true };
const driver = {
  async request({ method, params }) {
    if (method === 'status') return { supported: true, hotkey: null };
    if (method === 'windows') return { windows: [window], foreground: 'w1' };
    if (method === 'observe')
      return {
        image: { data: screenshot, mimeType: 'image/png' },
        frame: { ...size, bounds, windowId: 'w1' },
        desktopBounds: { x: 0, y: 0, width: 3840, height: 2160 },
        foregroundWindowId: 'w1',
      };
    desktop.acts.push(params);
    return { executed: params.actions.length };
  },
  async stop() {
    desktop.stops++;
  },
  async close() {},
};
const app = createApp({ initialCwd: cwd, agentHome, sessionDir, dataDir, computerDriver: async () => driver });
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
const finished = async (run, status = 'completed') => {
  await until(() => run.finished, 'the end of the run');
  assert.equal(run.status, status, run.error);
  return run;
};
const systemOf = (request) => JSON.stringify(request.messages[0]);
/** What the model received in the sub-agents that have this task. */
const received = (task) =>
  provider.requests.filter(({ messages }) =>
    messages.some(({ role, content }) => role === 'user' && JSON.stringify(content).includes(task)),
  );
const owner = async () => (await api('GET', '/api/computer-use')).owner;

try {
  let run = await finished(await start('Regarde le bureau'));
  const { sessionId } = run;
  assert.match(systemOf(provider.requests[0]), /ask the user to turn on Computer Use/);
  assert.match(JSON.stringify(provider.requests.at(-1).messages.at(-1)), /Computer Use is off/);
  pass('Computer Use off: the agent says how to turn it on, nothing is captured');

  await api('PATCH', '/api/studio-preferences', { computerModel: 'fixture/bureau', computerThinking: 'low' });
  let calls = provider.requests.length;
  await finished(await start('Regarde le bureau', { sessionId, computerUse: true }));
  const system = systemOf(provider.requests[calls]);
  assert.match(system, /rlm\.spawn\(task, name=[^)]*fixture\/bureau[^)]*low/);
  assert.doesNotMatch(system, /computer_observe|turn on Computer Use/);
  assert.match(JSON.stringify(provider.requests.at(-1).messages.at(-1)), /Delegate this desktop task/);
  await finished(await start('Confie le bureau à un autre modèle', { sessionId }));
  assert.match(JSON.stringify(received('Regarde le bureau.').at(-1).messages.at(-1)), /requires a subagent using fixture\/bureau/);
  assert.equal(desktop.acts.length, 0);
  pass('on: the main agent and another model are sent to the model chosen for the desktop');

  run = await finished(await start('Confie le bureau', { sessionId }));
  const child = received('Clique au milieu.').findLast(({ model }) => model === 'bureau');
  const answers = JSON.stringify(child.messages.slice(1));
  assert.match(answers, /computer_act\(frameId: str, actions: /);
  assert.match(answers, /The desktop is yours/);
  assert.match(answers, /actions 1 1600/);
  // Byte for byte: otherwise the clicks would miss their target.
  assert.equal(answers.split(screenshot).length - 1, 2);
  const [{ actions }] = desktop.acts;
  assert.deepEqual([actions[0].type, actions[0].x, actions[0].y], ['click', 1700, 950]);
  await until(async () => !(await owner()), 'the desktop to be free');
  pass('a sub-agent sees the exact screenshot, clicks in the right place, then frees the desktop');

  run = await start('Confie une longue tâche', { sessionId });
  await until(owner, 'the sub-agent on the desktop');
  await api('POST', '/api/computer-use/stop', {});
  await finished(run);
  assert.equal(await owner(), null);
  assert.match(JSON.stringify(received('Attends une fenêtre.').at(-1).messages.at(-1)), /Computer Use/);
  pass('the emergency stop reaches the sub-agent, and the conversation goes on');

  // Turned on again in the same conversation, while the agent works.
  calls = provider.requests.length;
  run = await start('Relis les consignes', { sessionId });
  await until(() => provider.requests.length > calls, 'the agent at work');
  await api('POST', '/api/computer-use', { sessionId, runId: run.id, enabled: true });
  await finished(run);
  assert.match(systemOf(provider.requests[calls]), /ask the user to turn on Computer Use/);
  assert.match(JSON.stringify(provider.requests.at(-1).messages.at(-1)), /The user turned Computer Use on.*fixture\/bureau/);
  pass('turned on during a turn: the agent finds it out at once');

  run = await start('Confie une longue tâche n° 2', { sessionId });
  await until(owner, 'the sub-agent on the desktop');
  const stopping = Date.now();
  await api('POST', `/api/runs/${run.id}/stop`);
  await finished(run, 'stopped');
  assert.equal(await owner(), null);
  assert.ok(Date.now() - stopping < 6000);
  pass(`stopping the turn frees the desktop: ${Date.now() - stopping} ms`);
} catch (error) {
  console.error(root);
  throw error;
} finally {
  await app.close();
  provider.server.closeAllConnections();
  provider.server.close();
}
console.log('Rust engine Computer Use integration PASS', root);
process.exit(0);
