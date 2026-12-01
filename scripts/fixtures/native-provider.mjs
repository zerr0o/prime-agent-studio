import { createServer } from 'node:http';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAgentRuntime } from '../../lib/agent.mjs';
import { createStore } from '../../lib/store.mjs';

export function sseFrame(res, body, delta, finishReason = null) {
  res.write(
    `data: ${JSON.stringify({
      id: 'chatcmpl-image-fixture',
      object: 'chat.completion.chunk',
      created: 1,
      model: body.model,
      choices: [{ index: 0, delta, finish_reason: finishReason }],
    })}\n\n`,
  );
}

export async function createNativeProviderFixture({ onRequest = null, onError = null } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'prime-image-routing-native-'));
  const cwd = join(root, 'project'),
    agentHome = join(root, 'agent'),
    sessionDir = join(root, 'sessions');
  await Promise.all([cwd, agentHome, sessionDir].map((path) => mkdir(path, { recursive: true })));
  const requests = [];
  const provider = createServer(async (req, res) => {
    try {
      let raw = '';
      for await (const part of req) raw += part;
      const body = JSON.parse(raw);
      requests.push(body);
      if (onRequest) await onRequest({ req, res, body, requests });
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      sseFrame(res, body, { role: 'assistant', content: 'Fixture answer.' });
      sseFrame(res, body, {}, 'stop');
      res.end('data: [DONE]\n\n');
    } catch (error) {
      if (onError) onError(error);
      res.destroy(error);
    }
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
          models: ['plain', 'vision'].map((id) => ({
            id,
            name: id,
            reasoning: false,
            input: id === 'vision' ? ['text', 'image'] : ['text'],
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
      defaultModel: 'plain',
      imageModel: 'fixture/vision',
      defaultThinkingLevel: 'off',
      autoRefine: { enabled: false },
      compaction: { enabled: false },
      retry: { enabled: false },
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
  return { root, cwd, agentHome, sessionDir, requests, provider, runtime, store };
}
