// A conversation with Claude, message after message: the engine always sends again what Claude has
// already read, so it stays in the cache and the earlier reasoning stays valid. When something has
// to change, the conversation goes on without that reasoning, and the user sees nothing of it.
// Real engine and Python, simulated Claude, no account and no cost.
// npm run setup:runtime && node scripts/test-claude-native.mjs
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { strictClaude } from './fixtures/strict-claude.mjs';

// The packaged application runs this test too, on its own modules.
const runtimeRoot = resolve(
  process.env.PRIME_STUDIO_TEST_RUNTIME_ROOT || fileURLToPath(new URL('..', import.meta.url)),
);
const { createAgentRuntime } = await import(pathToFileURL(join(runtimeRoot, 'lib', 'agent.mjs')).href);
const root = await mkdtemp(join(tmpdir(), 'studio-claude-native-'));
const cwd = join(root, 'project');
const agentHome = join(root, 'agent');
await Promise.all([cwd, agentHome].map((path) => mkdir(path, { recursive: true })));

let steps = 0;
const claude = await strictClaude(({ text, results }) => {
  const count = /STEPS (\d+)/.exec(text);
  if (count && !steps) steps = Number(count[1]) + 1;
  if (steps > 1) return { code: `left = ${--steps}\nprint("word " * 9000)` };
  const code = /<<<([\s\S]+)>>>/.exec(text)?.[1];
  return !results.length && code ? { code } : { text: 'Done.' };
});
const definition = (id, contextWindow, maxTokens) => ({
  id,
  name: id,
  api: 'anthropic-messages',
  reasoning: true,
  thinkingLevelMap: { off: null },
  input: ['text', 'image'],
  contextWindow,
  maxTokens,
});
await writeFile(join(agentHome, 'auth.json'), '{}');
await writeFile(
  join(agentHome, 'models.json'),
  JSON.stringify({
    providers: {
      anthropic: {
        baseUrl: claude.url,
        apiKey: 'fixture-only',
        models: [definition('claude-opus-5-6', 1000000, 128000), definition('claude-sonnet-5-6', 80000, 8000)],
      },
    },
  }),
);
await writeFile(
  join(agentHome, 'settings.json'),
  JSON.stringify({ autoRefine: { enabled: false }, telemetry: { enabled: false, noticeShown: true } }),
);
const start = () =>
  createAgentRuntime({
    agentHome,
    sessionDir: join(agentHome, 'sessions'),
    kernelRoot: process.env.PRIME_STUDIO_TEST_KERNEL_ROOT || root,
    env: { ...process.env, PRIME_AGENT_TELEMETRY: '0' },
  });
let runtime = start();
const checks = [];
let sessionId, sent;

async function say(message, { model = 'claude-opus-5-6' } = {}) {
  const events = [];
  claude.requests.length = 0;
  const handle = await runtime.start({
    cwd,
    message,
    sessionId,
    model: `anthropic/${model}`,
    thinking: 'low',
    onEvent: (event) => events.push(event),
  });
  const result = await handle.done;
  ({ sessionId } = handle);
  assert.equal(result.status, 'completed', result.error);
  assert.doesNotMatch(JSON.stringify(events), /bound to a different conversation/, 'the user sees no refusal');
  return claude.requests.filter(({ refused }) => refused).length;
}
/** The first request of a message starts with all that the previous message sent. */
async function goesOn(message) {
  const previous = sent;
  assert.equal(await say(message), 0, message);
  const [first] = claude.requests;
  if (previous) {
    assert.equal(first.base, previous.base, `${message}: same instructions`);
    assert.deepEqual(first.blocks.slice(0, previous.blocks.length), previous.blocks, `${message}: same beginning`);
  }
  // Sub-agents send requests too: those of the conversation all start alike.
  sent = claude.requests.findLast(({ blocks }) => blocks[1] === first.blocks[1]);
}
const history = () => readFile(join(agentHome, 'sessions', `${sessionId}.jsonl`), 'utf8');

try {
  await goesOn('<<<x = 41\nprint(x)>>>');
  await goesOn('<<<print(x + 1)>>>');
  const slow = process.platform === 'win32' ? 'ping -n 3 127.0.0.1' : 'sleep 2';
  await goesOn(`<<<job = bash("${slow}")\nprint("left")>>>`);
  await goesOn('And now?');
  await runtime.close();
  runtime = start();
  await goesOn('After a restart of Studio');
  await goesOn('<<<print(rlm.harness.create_memory(title="Colour", content="Blue").title)>>>');
  await goesOn('It gets the new memories');
  await goesOn('And keeps the old ones');
  checks.push('Each message sends again what Claude has already read, unchanged');

  await goesOn('<<<worker = await rlm.spawn("Say <" + "<<print(1)>" + ">>", name="worker")\nprint(worker.name)>>>');
  await goesOn(
    '<<<print(await agent_message.send("Again", receiver_role="child", receiver_name="worker"))>>>',
  );
  checks.push('A sub-agent hears from a later message of the conversation');

  await writeFile(join(cwd, 'AGENTS.md'), 'Always answer in French.\n');
  assert.equal(await say('<<<print(x + 2)>>>'), 1, 'Claude refuses once');
  assert.doesNotMatch(await history(), /bound to a different conversation/);
  assert.match(await history(), /"thinking":"Thought\."/, 'the user can still read the reasoning');
  sent = null;
  await goesOn('Again');
  await goesOn('And again');
  checks.push('With other instructions, the conversation goes on without the earlier reasoning');

  const long = 'word '.repeat(40000);
  await goesOn(`One ${long}`);
  await goesOn(`Two ${long}`);
  await say('/compact');
  assert.equal(await say('Shorter'), 1, 'what is left has another beginning');
  sent = null;
  for (const message of ['Three', 'Four', 'Five']) await goesOn(message);
  checks.push('A compaction moves the conversation once');

  sessionId = undefined;
  const refusals = await say('/goal STEPS 9', { model: 'claude-sonnet-5-6' });
  assert.ok(refusals > 0, 'a compaction during the work');
  assert.match(claude.requests.at(-1).reply.text, /Done/);
  assert.equal(steps, 1, 'every step');
  const entries = (await history()).trim().split('\n').map((line) => JSON.parse(line));
  const goals = entries.filter(({ customType }) => customType === 'thread_goal_state').map(({ data }) => data.status);
  assert.ok(!goals.includes('error'), 'the goal goes on');
  checks.push('After a compaction in the middle of a goal, the agent ends its work');
  console.log(JSON.stringify({ passed: true, checks }));
} finally {
  await runtime.close();
  await claude.close();
  await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 }).catch(() => {});
}
