// A command that an agent leaves running: the conversation stays open until it ends, and the agent
// then reads its result. Real engine and Python, local model, no account and no cost.
// npm run setup:runtime && node scripts/test-continuation-native.mjs
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

// The packaged application runs this test too, on its own modules.
const runtimeRoot = resolve(
  process.env.PRIME_STUDIO_TEST_RUNTIME_ROOT || fileURLToPath(new URL('..', import.meta.url)),
);
const load = (name) => import(pathToFileURL(join(runtimeRoot, 'lib', name)).href);
const [{ createAgentRuntime }, { createLiveSessionClient }] = await Promise.all([
  load('agent.mjs'),
  load('live-session-client.mjs'),
]);
const root = await mkdtemp(join(tmpdir(), 'studio-continuation-native-'));
const cwd = join(root, 'project');
const agentHome = join(root, 'agent');
await Promise.all([cwd, agentHome].map((path) => mkdir(path, { recursive: true })));
const flag = (name) => join(cwd, name);
await writeFile(
  flag('background.py'),
  `from pathlib import Path
import time
Path('alive').write_text('alive')
deadline = time.monotonic() + 90
while not Path('release').exists() and time.monotonic() < deadline:
    time.sleep(0.03)
Path('exited').write_text('exited')
print('BACKGROUND_RESULT')
`,
);
const leave = `import sys
short = await bash(f'"{sys.executable}" -c "print(2372)"')
assert short.exit_code == 0 and '2372' in short.output
job = bash(f'"{sys.executable}" background.py')
await rlm.progress_note('Waiting for the command')
while not __import__('os').path.exists('seen'):
    await __import__('asyncio').sleep(0.05)
print('LEFT_RUNNING')`;
const requests = [];
const provider = createServer(async (req, res) => {
  let raw = '';
  for await (const chunk of req) raw += chunk;
  const { model, messages } = JSON.parse(raw);
  const user = JSON.stringify(messages.findLast((message) => message.role === 'user').content);
  const last = messages.at(-1).role === 'tool' ? messages.at(-1).content : user;
  requests.push(last);
  const code = last !== user ? null : /DELEGATE/.test(user)
    ? "worker = await rlm.spawn('LEAVE a command running.', name='worker')\nprint('DELEGATED')"
    : /LEAVE/.test(user) ? leave
    : /bash-done/.test(user) ? 'print(job.output())' : null;
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  const frame = (delta, finish_reason = null) =>
    res.write(
      `data: ${JSON.stringify({ id: `continuation-${requests.length}`, object: 'chat.completion.chunk', created: 1, model, choices: [{ index: 0, delta, finish_reason }] })}\n\n`,
    );
  frame({ role: 'assistant' });
  if (code)
    frame({
      tool_calls: [
        { index: 0, id: `call-${requests.length}`, type: 'function', function: { name: 'ipython', arguments: JSON.stringify({ code }) } },
      ],
    });
  else frame({ content: 'Turn over.' });
  frame({}, code ? 'tool_calls' : 'stop');
  res.end('data: [DONE]\n\n');
});
await new Promise((done) => provider.listen(0, '127.0.0.1', done));
await writeFile(join(agentHome, 'auth.json'), '{}');
await writeFile(
  join(agentHome, 'models.json'),
  JSON.stringify({
    providers: {
      fixture: {
        api: 'openai-completions',
        baseUrl: `http://127.0.0.1:${provider.address().port}/v1`,
        apiKey: 'fixture-only',
        models: [{ id: 'continuation', name: 'Continuation', reasoning: false, input: ['text'], contextWindow: 131072, maxTokens: 4096 }],
      },
    },
  }),
);
await writeFile(
  join(agentHome, 'settings.json'),
  JSON.stringify({
    defaultProvider: 'fixture',
    defaultModel: 'continuation',
    autoRefine: { enabled: false },
    compaction: { enabled: false },
    retry: { enabled: false },
    telemetry: { enabled: false, noticeShown: true },
  }),
);
const pause = (ms) => new Promise((done) => setTimeout(done, ms));
async function until(check, label, timeout = 90000) {
  for (const end = Date.now() + timeout; Date.now() < end; await pause(50)) {
    const value = await check();
    if (value) return value;
  }
  throw new Error(`Timed out: ${label}. ${JSON.stringify(requests).slice(-1500)}`);
}
const runtime = createAgentRuntime({
  agentHome,
  sessionDir: join(agentHome, 'sessions'),
  kernelRoot: process.env.PRIME_STUDIO_TEST_KERNEL_ROOT || root,
  env: { ...process.env, PRIME_AGENT_TELEMETRY: '0' },
});
const checks = [];
let client;
try {
  for (const [message, who] of [
    ['LEAVE a command running.', 'the agent'],
    ['DELEGATE it.', 'its sub-agent'],
  ]) {
    await Promise.all(['alive', 'seen', 'exited', 'release'].map((name) => rm(flag(name), { force: true })));
    requests.length = 0;
    const events = [];
    const handle = await runtime.start({
      cwd,
      message,
      model: 'fixture/continuation',
      thinking: 'off',
      onEvent: (event) => events.push(event),
    });
    let result;
    void handle.done.then((value) => (result = value));
    await until(() => result || existsSync(flag('alive')), 'background command');
    if (who !== 'the agent') {
      client = createLiveSessionClient(runtime.getLiveEndpoint());
      await until(async () => {
        const { children } = await client.getInspector(handle.sessionId, cwd);
        return children[0]?.progressNote === 'Waiting for the command';
      }, 'note of the sub-agent', 15000);
      client.close();
      client = null;
    }
    await writeFile(flag('seen'), '');
    await until(() => result || requests.at(-1) === 'LEFT_RUNNING\n', 'end of the turn');
    // Long enough for Studio to look at the engine several times.
    await pause(4000);
    assert.equal(result, undefined, `${who} still has a command running`);
    assert.equal(existsSync(flag('exited')), false);
    await writeFile(flag('release'), '');
    assert.equal((await handle.done).status, 'completed', result?.error);
    assert.equal(await readFile(flag('exited'), 'utf8'), 'exited', 'the command ended by itself');
    assert.ok(requests.some((text) => /bash-done/.test(text)), `${who} hears about it`);
    assert.match(requests.at(-1), /^BACKGROUND_RESULT/, `${who} reads the result`);
    assert.equal(events.filter((event) => event.kind === 'done').length, 1);
    checks.push(`A command left running by ${who} holds the conversation, and its end wakes ${who}`);
  }
  console.log(JSON.stringify({ passed: true, checks }));
} finally {
  client?.close();
  await Promise.all(['seen', 'release'].map((name) => writeFile(flag(name), '')));
  await runtime.close();
  provider.closeAllConnections();
  await new Promise((done) => provider.close(done));
  await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 }).catch(() => {});
}
