import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAgentRuntime, normalizeEvent } from '../lib/agent.mjs';
import { createModelAvailability } from '../lib/model-availability.mjs';

/** The runtime over an engine that answers what the test needs. */
async function setup(t, engine = {}, options = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'prime-gui-runtime-'));
  const runtime = createAgentRuntime({
    agentHome: join(dir, 'agent'),
    sessionDir: join(dir, 'sessions'),
    env: {},
    engine: { models: async () => null, liveEndpoint: () => null, close: async () => {}, ...engine },
    ...options,
  });
  t.after(async () => {
    await runtime.close();
    await rm(dir, { recursive: true, force: true });
  });
  await mkdir(runtime.agentHome, { recursive: true });
  return { dir, runtime };
}

test('model catalogue returns a positive allowlist and never credential-bearing config', async (t) => {
  const { runtime } = await setup(t);
  const secret = 'SECRET_MUST_NOT_LEAVE_SERVER';
  await writeFile(
    join(runtime.agentHome, 'models.json'),
    JSON.stringify({
      providers: {
        custom: {
          apiKey: secret,
          baseUrl: `https://host.invalid/?token=${secret}`,
          headers: { Authorization: secret },
          models: [
            {
              id: 'test-model',
              name: 'Test Model',
              reasoning: true,
              contextWindow: 8192,
              headers: { token: secret },
              apiKey: secret,
              compat: { customSecret: secret },
            },
          ],
        },
      },
    }),
  );
  await writeFile(
    join(runtime.agentHome, 'auth.json'),
    JSON.stringify({ custom: { token: secret, refresh: secret } }),
  );
  await writeFile(
    join(runtime.agentHome, 'settings.json'),
    JSON.stringify({
      defaultProvider: 'custom',
      defaultModel: 'test-model',
      defaultThinkingLevel: 'low',
      apiKey: secret,
    }),
  );
  const catalog = await runtime.getModels();
  assert.equal(catalog.models.length, 1);
  assert.deepEqual(catalog.configuredProviders, ['custom']);
  assert.equal(catalog.default.model, 'custom/test-model');
  assert.equal(catalog.models[0].contextWindow, 8192);
  assert.equal(JSON.stringify(catalog).includes(secret), false);
});

test('a remembered model does not imply a configured provider', async (t) => {
  const { runtime } = await setup(t);
  await writeFile(
    join(runtime.agentHome, 'settings.json'),
    JSON.stringify({ defaultProvider: 'past', defaultModel: 'remembered', recentModels: ['previous/model'] }),
  );
  const catalog = await runtime.getModels();
  assert.equal(catalog.default.model, 'past/remembered');
  assert.deepEqual(catalog.configuredProviders, []);
});

test('model picker uses the models of the engine, keeps missing recent/default choices unavailable and projects safe fields', async (t) => {
  const { runtime } = await setup(t, {
    models: async () => [
      {
        id: 'new-model',
        provider: 'prime-inference',
        name: 'Live model',
        reasoning: true,
        thinkingLevels: ['low', 'high', 'malicious'],
        input: ['text'],
        contextWindow: 32000,
        headers: { Authorization: 'never expose me' },
        apiKey: 'never expose me',
      },
    ],
  });
  await writeFile(
    join(runtime.agentHome, 'settings.json'),
    JSON.stringify({
      defaultProvider: 'prime-inference',
      defaultModel: 'retired',
      recentModels: ['prime-inference/internal/no-longer-authorized'],
    }),
  );
  // The engine decides: a private model of models.json that it refuses does not come back.
  await writeFile(
    join(runtime.agentHome, 'models.json'),
    JSON.stringify({ providers: { 'prime-inference': { models: [{ id: 'internal/hidden' }] } } }),
  );
  const result = await runtime.getModels();
  const model = (end) => result.models.find((m) => m.id.endsWith(end));
  assert.equal(result.default.model, 'prime-inference/retired');
  assert.equal(model('/retired').availability, 'unavailable');
  assert.equal(model('/no-longer-authorized').availability, 'unavailable');
  assert.equal(model('/hidden'), undefined);
  assert.deepEqual(model('/new-model').thinkingLevels, ['low', 'high']);
  assert.equal(JSON.stringify(result).includes('never expose me'), false);
});

test('private endpoints stay outside the public check, with or without the list of the engine', async (t) => {
  let listed = [
    { provider: 'openrouter', id: 'private/local', openRouterPublic: false },
    { provider: 'openrouter', id: 'minimax/minimax-m3:free', openRouterPublic: true },
  ];
  const { runtime } = await setup(
    t,
    { models: async () => listed },
    {
      modelAvailability: createModelAvailability({
        fetchImpl: async () => Response.json({ data: [{ id: 'minimax/minimax-m3' }] }),
      }),
    },
  );
  const availability = (result, end) => result.models.find((m) => m.id.endsWith(end)).availability;
  await runtime.getModels();
  await new Promise((done) => setImmediate(done));
  let result = await runtime.getModels();
  assert.equal(availability(result, '/local'), undefined);
  assert.equal(availability(result, ':free'), 'unavailable');
  assert.equal(JSON.stringify(result).includes('openRouterPublic'), false);
  listed = null;
  await writeFile(
    join(runtime.agentHome, 'models.json'),
    `{
    // Native configuration may contain comments and trailing commas.
    "providers": {"openrouter": {"baseUrl": "https://openrouter.ai/api/v1", "models": [
      {"id": "private/local", "baseUrl": "http://127.0.0.1:1234/v1"},
      {"id": "minimax/minimax-m3:free"},
    ]}},
  }`,
  );
  result = await runtime.getModels();
  assert.equal(availability(result, '/local'), undefined);
  assert.equal(availability(result, ':free'), 'unavailable');
  assert.equal(JSON.stringify(result).includes('127.0.0.1:1234'), false);
});

test('malformed options are rejected before the engine sees them', async (t) => {
  const { dir, runtime } = await setup(t, { start: () => assert.fail('Must not start') });
  await assert.rejects(runtime.start({ cwd: dir, message: 'ok', thinking: '--unsafe' }), /réflexion/);
  await assert.rejects(runtime.start({ cwd: dir, message: 'ok', sessionId: '../outside' }), /Identifiant/);
  await assert.rejects(runtime.start({ cwd: join(dir, 'missing'), message: 'ok' }), /introuvable/);
  await assert.rejects(runtime.start({ cwd: dir, message: ' ' }), /vide/);
  assert.deepEqual(
    normalizeEvent({
      type: 'message_update',
      assistantMessageEvent: { type: 'toolcall_delta', delta: 'args' },
    }),
    [],
  );
});

test('live custom notices forward only allowlisted goal context kinds', async () => {
  const continued = normalizeEvent({
    type: 'message_end',
    message: {
      role: 'custom', customType: 'goal_context', display: true,
      details: { kind: 'continuation', secret: 'MUST_NOT_LEAK' }, content: 'Continued',
    },
  })[0].message;
  assert.equal(continued.customType, 'goal_context');
  assert.equal(continued.contextKind, 'continuation');
  assert.equal('details' in continued, false);
  const budgeted = normalizeEvent({
    type: 'message_end',
    message: {
      role: 'custom', customType: 'goal_context', display: true,
      details: { kind: 'budget_limit' }, content: 'Budget',
    },
  })[0].message;
  assert.equal(budgeted.contextKind, 'budget_limit');
  const unknown = normalizeEvent({
    type: 'message_end',
    message: {
      role: 'custom', customType: 'goal_context', display: true,
      details: { kind: 'future_kind' }, content: 'Future',
    },
  })[0].message;
  assert.equal('contextKind' in unknown, false);
  const other = normalizeEvent({
    type: 'message_end',
    message: {
      role: 'custom', customType: 'fixture', display: true,
      details: { kind: 'continuation' }, content: 'Other',
    },
  })[0].message;
  assert.equal('contextKind' in other, false);
});

test('closing the runtime stops its runs and refuses the pending and the next ones', async (t) => {
  const cancelled = [];
  const { dir, runtime } = await setup(t, {
    start: ({ input }) => {
      let end;
      const done = new Promise((resolve) => (end = resolve));
      return { done, cancel: async () => end(cancelled.push(input.message)) };
    },
  });
  await runtime.start({ cwd: dir, message: 'running' });
  const rejected = assert.rejects(runtime.start({ cwd: dir, message: 'must not run' }), /arrêt/);
  await runtime.close();
  await rejected;
  assert.deepEqual(cancelled, ['running']);
  await assert.rejects(runtime.start({ cwd: dir, message: 'closed' }), /arrêt/);
});
