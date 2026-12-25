// What an installation with Prime Agent 0.9.8 leaves behind, taken over by the real Rust engine:
// default model, accounts, models of the user, MCP servers and conversations. The accounts are
// false and Claude is a local server: nothing leaves this computer.
// npm run setup:runtime && node scripts/test-rust-migration-native.mjs
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createAgentRuntime } from '../lib/agent.mjs';
import { getImageDimensions } from '../runtime/computer-use-image-safety.mjs';
import { png } from './fixtures/png.mjs';
import { rustHome, rustProvider, rustTestEnvironment } from './fixtures/rust-studio.mjs';

const provider = await rustProvider();
const { root, cwd, agentHome, sessionDir } = await rustHome(provider.baseUrl);
const started = Date.now();
const pass = (label) => console.log(`${String(Date.now() - started).padStart(6)} ms  ${label}`);

const requests = [];
const claude = createServer(async (request, response) => {
  let raw = '';
  for await (const chunk of request) raw += chunk;
  const body = JSON.parse(raw || '{}');
  requests.push({ headers: request.headers, body });
  response.writeHead(200, { 'content-type': 'text/event-stream' });
  const send = (type, data) => response.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
  send('message_start', {
    message: { id: 'msg_1', type: 'message', role: 'assistant', model: body.model, content: [], usage: { input_tokens: 10, output_tokens: 1 } },
  });
  send('content_block_start', { index: 0, content_block: { type: 'text', text: '' } });
  send('content_block_delta', { index: 0, delta: { type: 'text_delta', text: 'Reprise faite.' } });
  send('content_block_stop', { index: 0 });
  send('message_delta', { delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 3 } });
  send('message_stop', {});
  response.end();
});
await new Promise((resolve) => claude.listen(0, '127.0.0.1', resolve));

const later = Date.now() + 30 * 24 * 3600 * 1000;
const auth = {
  anthropic: { type: 'oauth', refresh: 'faux', access: 'sk-ant-oat01-faux', expires: later },
  meta: { type: 'api_key', key: 'fausse-cle' },
  // As Studio saved it for 0.9.8: the account and its key together.
  'muse-code': {
    type: 'oauth',
    access: JSON.stringify({ oauthAccessToken: 'faux-compte', apiKey: 'fausse-cle-muse' }),
    refresh: 'faux-compte',
    expires: later,
    accountId: 'faux',
  },
  'mcp:Notes': {
    type: 'oauth',
    access: 'faux',
    refresh: 'faux',
    expires: later,
    endpoint: 'https://notes.example/mcp',
    clientId: 'client',
    clientSecret: 'secret',
    clientAuthMethod: 'client_secret_basic',
  },
};
await writeFile(join(agentHome, 'auth.json'), JSON.stringify(auth));
const settings = {
  ...JSON.parse(await readFile(join(agentHome, 'settings.json'), 'utf8')),
  defaultProvider: 'anthropic',
  defaultModel: 'claude-opus-5-6',
  defaultThinkingLevel: 'max',
  recentModels: ['anthropic/claude-sonnet-5-6', 'openai-codex/gpt-6.3-astra'],
  mcpServers: { Notes: { type: 'http', url: 'https://notes.example/mcp', oauth: true, oauthScopes: ['read'] } },
};
await writeFile(join(agentHome, 'settings.json'), JSON.stringify(settings));
// The user sends Claude through an address of their own: the models that Studio adds follow.
const models = JSON.parse(await readFile(join(agentHome, 'models.json'), 'utf8'));
models.providers.anthropic = { baseUrl: `http://127.0.0.1:${claude.address().port}` };
await writeFile(join(agentHome, 'models.json'), JSON.stringify(models));

const id = '01a2aeaa-1aa1-775a-9c89-34c0aa4070e5';
const at = (second) => new Date(Date.UTC(2026, 11, 1, 10, 0, second)).toISOString();
const sessionFile = join(sessionDir, `${id}.jsonl`);
const signed = { type: 'thinking', thinking: 'Je réfléchis.', thinkingSignature: 'signature-de-claude' };
const saved = [
  { type: 'session', version: 3, id, timestamp: at(0), cwd, rlmDepth: 0 },
  { type: 'model_change', id: 'a1', parentId: null, provider: 'anthropic', modelId: 'claude-opus-5-6' },
  { type: 'thinking_level_change', id: 'a2', parentId: 'a1', thinkingLevel: 'max' },
  { type: 'custom', customType: 'studio.shared-memories', data: { sharedMemories: false }, id: 'a3', parentId: 'a2' },
  { type: 'message', id: 'a4', parentId: 'a3', message: { role: 'user', content: [{ type: 'text', text: 'Le mot secret est mirabelle.' }], timestamp: Date.parse(at(4)) } },
  {
    type: 'message',
    id: 'a5',
    parentId: 'a4',
    message: {
      role: 'assistant',
      content: [signed, { type: 'text', text: 'Noté.' }],
      api: 'anthropic-messages',
      provider: 'anthropic',
      model: 'claude-opus-5-6',
      usage: { input: 10, output: 3, cacheRead: 0, cacheWrite: 0, totalTokens: 13, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
      stopReason: 'stop',
      timestamp: Date.parse(at(5)),
    },
  },
].map((entry, index) => JSON.stringify({ ...entry, timestamp: at(index) })).join('\n') + '\n';
await writeFile(sessionFile, saved);

// A sub-agent of this conversation, recorded as the previous engine did: plain Windows paths, in a
// file named after them.
const childId = '01a2aeaa-2bb2-775a-9c89-34c0aa4070e5';
const childFolder = join(agentHome, 'session-artifacts', id, 'sub-0ld0ld00');
const childFile = join(childFolder, `${childId}.jsonl`);
await mkdir(childFolder, { recursive: true });
await writeFile(
  childFile,
  [
    { type: 'session', version: 3, id: childId, timestamp: at(1), cwd, parentSession: sessionFile, rlmDepth: 1 },
    { type: 'model_change', id: 'b1', parentId: null, timestamp: at(1), provider: 'fixture', modelId: 'demo' },
    {
      type: 'message',
      id: 'b2',
      parentId: 'b1',
      timestamp: at(2),
      message: { role: 'user', content: [{ type: 'text', text: 'Compte les pages.' }], timestamp: Date.parse(at(2)) },
    },
  ]
    .map((entry) => JSON.stringify(entry))
    .join('\n') + '\n',
);
await mkdir(join(agentHome, 'rlm-ledger'), { recursive: true });
await writeFile(
  join(agentHome, 'rlm-ledger', '0123456789abcdef.jsonl'),
  [
    { v: 1, op: 'meta', at: at(0), sessionsDir: sessionDir },
    { v: 1, op: 'spawn', at: at(1), childId: 'sub-0ld0ld00', parent: sessionFile, child: childFile, depth: 1, name: 'ancien' },
  ]
    .map((row) => JSON.stringify(row))
    .join('\n') + '\n',
);

const runtime = createAgentRuntime({
  agentHome,
  sessionDir,
  kernelRoot: process.env.PRIME_STUDIO_TEST_KERNEL_ROOT || root,
  env: rustTestEnvironment({ PI_OFFLINE: '1' }),
});
try {
  const list = await runtime.getModels();
  const byId = new Map(list.models.map((model) => [model.id, model]));
  assert.equal(list.default.model, 'anthropic/claude-opus-5-6');
  for (const name of ['anthropic/claude-opus-5-6', 'anthropic/claude-sonnet-5-6']) {
    const model = byId.get(name);
    assert.equal(model?.availability, undefined, `${name} is available`);
    assert.equal(model.contextWindow, 1000000);
    assert.ok(model.thinkingLevels.includes('max'));
    assert.deepEqual(model.input, ['text', 'image']);
  }
  assert.equal(list.models.filter(({ provider }) => provider === 'meta').length, 3);
  assert.equal(byId.get('muse-code/muse-spark-1.3-contributor').availability, undefined);
  // No account: the model that this account would open stays unavailable.
  assert.equal(byId.get('openai-codex/gpt-6.3-astra').availability, 'unavailable');
  pass('The default model and the models that Studio added are still there.');

  const run = await runtime.start({
    cwd,
    message: 'Quel est le mot secret ?',
    model: 'anthropic/claude-opus-5-6',
    thinking: 'max',
    sessionFile,
  });
  const { status } = await run.done;
  assert.equal(status, 'completed');
  const { headers, body } = requests.at(-1);
  assert.equal(body.model, 'claude-opus-5-6');
  assert.equal(headers.authorization, 'Bearer sk-ant-oat01-faux');
  assert.equal(headers['user-agent'], 'claude-cli/2.1.321');
  assert.match(headers['anthropic-beta'], /oauth-2025-04-20/);
  assert.equal(body.thinking.type, 'adaptive');
  assert.equal(body.output_config.effort, 'max');
  // The engine alone would cut the answers, thinking included, at 32 000 tokens.
  assert.equal(body.max_tokens, 128000);
  assert.match(JSON.stringify(body.messages), /mirabelle/);
  assert.match(JSON.stringify(body.messages), /signature-de-claude/);
  const text = await readFile(sessionFile, 'utf8');
  assert.ok(text.startsWith(saved), 'nothing of the old conversation was rewritten');
  assert.match(text, /Reprise faite\./);
  pass('An old conversation goes on with this model, its account and its full history.');

  const found = await runtime.start({ cwd, message: 'Retrouve ton ancien sous-agent', model: 'fixture/demo', sessionFile });
  assert.equal((await found.done).status, 'completed');
  assert.match(await readFile(sessionFile, 'utf8'), /session_name='ancien'.*message delivered/);
  const wentOn = () =>
    provider.requests
      .map(({ messages }) => JSON.stringify(messages))
      .some((text) => text.includes('Compte les pages.') && text.includes('Où en es-tu ?'));
  for (const end = Date.now() + 15000; !wentOn() && Date.now() < end; )
    await new Promise((resolve) => setTimeout(resolve, 50));
  assert.ok(wentOn());
  assert.match(await readFile(childFile, 'utf8'), /Où en es-tu \?/);
  assert.equal((await readdir(join(agentHome, 'rlm-ledger'))).length, 2);
  pass('It finds its sub-agent of before, which goes on with its own history.');

  const image = { type: 'image', mimeType: 'image/png', data: png({ width: 2560, height: 1440 }, Buffer.alloc(2560 * 1440, 90)).toString('base64') };
  await (await runtime.start({ cwd, message: 'Décris', model: 'fixture/demo', images: [image] })).done;
  const [, mimeType, data] = /data:(image\/[a-z]+);base64,([^"]+)/.exec(JSON.stringify(provider.requests.at(-1).messages));
  assert.equal(getImageDimensions({ mimeType, data }).width, 2000);
  pass('A large image is reduced before it leaves.');

  // Muse Code answers on its own address: the local server takes its place.
  const file = join(agentHome, 'models.json');
  const local = `http://127.0.0.1:${claude.address().port}`;
  await writeFile(file, (await readFile(file, 'utf8')).replaceAll('https://api.meta.ai/v1', local));
  await (await runtime.start({ cwd, message: 'Bonjour', model: 'muse-code/muse-spark-1.3-contributor' })).done;
  const muse = requests.at(-1).body;
  assert.equal(muse.model, 'muse-spark-1.3-contributor');
  // The level of the user, as far as this model goes. It keeps nothing of a conversation: its
  // reasoning has to travel with it.
  assert.equal(muse.reasoning.effort, 'xhigh');
  assert.equal(muse.store, false);
  assert.deepEqual(muse.include, ['reasoning.encrypted_content']);
  assert.equal(requests.at(-1).headers.authorization, 'Bearer fausse-cle-muse');
  assert.equal(requests.at(-1).headers['x-api-version'], '1.0.0');
  pass('Muse Code answers with the key of its account.');

  const text2 = await runtime.complete({ system: 'Écris en un mot.', user: 'Résume.', model: 'fixture/demo', timeout: 30000 });
  assert.match(text2, /\S/);
  assert.match(await runtime.enginePython(), /python/);
  pass('One answer outside any conversation, and the Python of the engine.');

  auth['muse-code'].access = 'fausse-cle-muse';
  assert.deepEqual(JSON.parse(await readFile(join(agentHome, 'auth.json'), 'utf8')), auth);
  assert.deepEqual(
    JSON.parse(await readFile(join(agentHome, 'settings.json'), 'utf8')).mcpServers,
    settings.mcpServers,
  );
  pass('Accounts and MCP servers are unchanged.');
  console.log('Rust engine migration integration PASS', root);
} finally {
  await runtime.close();
  for (const server of [provider.server, claude]) {
    server.closeAllConnections();
    server.close();
  }
}
