import test from 'node:test';
import { stripJsonComments } from '../lib/jsonc.mjs';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { META_PROVIDER_ID, META_PROVIDER_NAME, META_BASE_URL, META_CREDENTIAL_ENV, META_API, META_CONTEXT_WINDOW, META_MAX_TOKENS, META_MODEL_IDS, META_MODELS, META_REAL_AUTH_SOURCES, metaProviderConfig, ensureMetaProvider, hasUserMetaConfig, isMetaPlaceholderStatus } from '../lib/meta-provider.mjs';
import { MODEL_APIS } from '../lib/model-config.mjs';

test('canonical Meta spec matches verified Model API contract', async () => {
  assert.equal(META_PROVIDER_ID, 'meta');
  assert.equal(META_BASE_URL, 'https://api.meta.ai/v1');
  assert.equal(META_CREDENTIAL_ENV, 'MODEL_API_KEY');
  assert.ok(MODEL_APIS.includes(META_API), 'canonical api must be Studio-supported');
  assert.deepEqual(META_MODEL_IDS, ['muse-spark-1.3', 'muse-spark-1.3-contributor', 'muse-wonder-1.0']);
  assert.deepEqual(META_MODELS.map((model) => model.id), META_MODEL_IDS);
  assert.equal(META_CONTEXT_WINDOW, 1048576);
  assert.equal(META_MAX_TOKENS, 131072);
  for (const model of META_MODELS) {
    assert.equal(model.reasoning, true);
    // Never map any level to none: Muse Spark rejects reasoning none with HTTP 400.
    assert.ok(!Object.values(model.thinkingLevelMap || {}).includes('none'));
    assert.equal(model.thinkingLevelMap.off, null);
    assert.deepEqual(model.input, ['text', 'image']);
    assert.equal(model.contextWindow, 1048576);
    assert.equal(model.maxTokens, 131072);
  }
  const standard = META_MODELS[0].thinkingLevelMap;
  assert.equal(standard.max, 'max');
  assert.equal(META_MODELS[1].thinkingLevelMap.max, undefined);
  assert.deepEqual(META_MODELS[0].cost, { input: 1.25, output: 4.25, cacheRead: 0.15, cacheWrite: 0 });
  assert.deepEqual(META_MODELS[1].cost, { input: 0.1, output: 0.2, cacheRead: 0.002, cacheWrite: 0 });
  assert.match(META_MODELS[1].name, /training allowed/);
  // Muse Wonder: Standard only on Model API (no Contributor variant), minimal..max.
  assert.equal(META_MODELS[2].name, 'Muse Wonder');
  assert.equal(META_MODELS[2].thinkingLevelMap.max, 'max');
  assert.deepEqual(META_MODELS[2].cost, { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 0 });
  assert.equal(META_MODEL_IDS.includes('muse-wonder-full-1.0'), false, 'Wonder Full is Muse Code only');
  const { formatMessage } = await import('../public/i18n-core.js');
  for (const language of ['en', 'fr']) {
    const guidance = formatMessage('providers.meta_guidance', {}, language);
    assert.equal(typeof guidance, 'string');
    assert.match(guidance, /MODEL_API_KEY/);
    assert.match(guidance, /Contributor/);
    assert.doesNotMatch(guidance, /\u2014/);
  }
  assert.equal(JSON.stringify(metaProviderConfig()).includes('LLM|'), false);
  assert.ok(META_REAL_AUTH_SOURCES.has('stored'));
  assert.ok(META_REAL_AUTH_SOURCES.has('environment'));
});

test('provider config carries native-required fields with fresh copies', () => {
  const config = metaProviderConfig();
  assert.equal(config.name, META_PROVIDER_NAME);
  assert.equal(config.baseUrl, META_BASE_URL);
  assert.equal(config.apiKey, META_CREDENTIAL_ENV);
  assert.equal(config.api, META_API);
  assert.equal(config.models.length, META_MODELS.length);
  for (const model of config.models) {
    assert.ok(typeof model.id === 'string' && model.id);
    assert.ok(typeof model.name === 'string' && model.name);
    assert.equal(typeof model.reasoning, 'boolean');
    assert.ok(Array.isArray(model.input) && model.input.length > 0);
    assert.ok(model.contextWindow > 0 && model.maxTokens > 0);
  }
  config.models[0].id = 'mutated';
  assert.notEqual(metaProviderConfig().models[0].id, 'mutated');
});

test('ensureMetaProvider registers once and keeps user definitions', () => {
  let registered = null;
  const empty = {
    find: () => undefined,
    registerProvider: (name, config) => {
      registered = { name, config };
    },
  };
  assert.equal(ensureMetaProvider(empty), true);
  assert.equal(registered.name, 'meta');
  assert.equal(registered.config.baseUrl, META_BASE_URL);

  const existing = {
    find: (provider, id) => (provider === 'meta' && id === 'muse-spark-1.3' ? { id } : undefined),
    registerProvider: () => {
      throw new Error('must not override user config');
    },
  };
  assert.equal(ensureMetaProvider(existing), false);

  const viaAll = {
    getAll: () => [{ provider: 'meta', id: 'custom' }],
    registerProvider: () => {
      throw new Error('must not override user config');
    },
  };
  assert.equal(ensureMetaProvider(viaAll), false);
  assert.equal(ensureMetaProvider(null), false);
  assert.equal(ensureMetaProvider({}), false);
});

test('placeholder detection only fires for canonical registration without credential', () => {
  assert.equal(
    isMetaPlaceholderStatus({
      canonical: true,
      source: 'models_json_key',
      stored: false,
      envSet: false,
    }),
    true,
  );
  assert.equal(
    isMetaPlaceholderStatus({ canonical: true, source: 'stored', stored: true, envSet: false }),
    false,
  );
  assert.equal(
    isMetaPlaceholderStatus({
      canonical: true,
      source: 'models_json_key',
      stored: false,
      envSet: true,
    }),
    false,
  );
  assert.equal(
    isMetaPlaceholderStatus({
      canonical: false,
      source: 'models_json_key',
      stored: false,
      envSet: false,
    }),
    false,
  );
});

test('ensureMetaProvider honors any registry meta entry and explicit user flag', () => {
  // Arbitrary custom id visible only through getAll (native registries expose both).
  const customOnly = {
    getAll: () => [{ provider: 'meta', id: 'my-custom' }],
    find: () => undefined,
    registerProvider: () => {
      throw new Error('must not overwrite arbitrary custom meta');
    },
  };
  assert.equal(ensureMetaProvider(customOnly), false);
  assert.equal(ensureMetaProvider(customOnly, { hasUserConfig: false }), false);

  // Explicit models.json flag wins even when the registry looks empty.
  let called = false;
  assert.equal(
    ensureMetaProvider(
      {
        getAll: () => [],
        find: () => undefined,
        registerProvider: () => {
          called = true;
        },
      },
      { hasUserConfig: true },
    ),
    false,
  );
  assert.equal(called, false);

  // Legacy registries without getAll keep the canonical-id check.
  let legacyRegistered = false;
  assert.equal(
    ensureMetaProvider({
      find: (provider, id) => (id === 'muse-spark-1.3-contributor' ? { id } : undefined),
    }),
    false,
  );
  assert.equal(
    ensureMetaProvider({
      find: () => undefined,
      registerProvider: () => {
        legacyRegistered = true;
      },
    }),
    true,
  );
  assert.equal(legacyRegistered, true);
});

test('user override detection is JSONC-aware and fails closed', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'prime-studio-meta-jsonc-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'models.json');
  assert.equal(hasUserMetaConfig(join(dir, 'missing.json')), false);
  assert.equal(hasUserMetaConfig(null), false);

  // Comments and trailing commas must not hide a user meta entry.
  await writeFile(
    file,
    `{
      // user custom Meta endpoint
      "providers": {
        "meta": {
          "baseUrl": "https://custom.invalid/v1", // trailing comma below
        },
      },
    }`,
  );
  assert.equal(hasUserMetaConfig(file), true);

  // Empty object and name-only entries also count as overrides.
  await writeFile(file, JSON.stringify({ providers: { meta: {} } }));
  assert.equal(hasUserMetaConfig(file), true);
  await writeFile(file, JSON.stringify({ providers: { openai: {} } }));
  assert.equal(hasUserMetaConfig(file), false);

  // Malformed content fails closed: never let canonical clobber the unknown.
  await writeFile(file, '{ "providers": {');
  assert.equal(hasUserMetaConfig(file), true);
  assert.equal(stripJsonComments('// c\n{"a":1,}').includes('//'), false);
});

test('provider listing exposes Meta with native auth storage and preserves peers', async (t) => {
  const { createProviderAuth } = await import('../lib/provider-auth.mjs');
  const agentHome = await mkdtemp(join(tmpdir(), 'prime-studio-meta-auth-'));
  t.after(() => rm(agentHome, { recursive: true, force: true }));
  const previousEnv = process.env.MODEL_API_KEY;
  delete process.env.MODEL_API_KEY;
  t.after(() => {
    if (previousEnv === undefined) delete process.env.MODEL_API_KEY;
    else process.env.MODEL_API_KEY = previousEnv;
  });
  await writeFile(
    join(agentHome, 'auth.json'),
    JSON.stringify({
      'mcp:notes': { type: 'oauth', access: 'mcp-private', refresh: 'r', expires: 0 },
      openai: { type: 'api_key', key: 'peer-secret' },
    }),
  );
  const store = await createProviderAuth({ agentHome });
  const listed = store.list();
  const meta = listed.providers.find((entry) => entry.id === 'meta');
  assert.ok(meta, 'meta must appear without manual custom setup');
  assert.ok(meta.methods.includes('api_key'));
  assert.equal(meta.models, META_MODELS.length);
  assert.equal(meta.configured, false);
  assert.doesNotMatch(JSON.stringify(listed), /peer-secret|mcp-private/);

  const saved = await store.save({
    provider: 'meta',
    revision: meta.revision,
    kind: 'key',
    value: 'test-meta-secret',
  });
  assert.equal(saved.saved, true);
  assert.doesNotMatch(JSON.stringify(saved), /test-meta-secret/);
  const onDisk = JSON.parse(await readFile(join(agentHome, 'auth.json'), 'utf8'));
  assert.equal(onDisk.meta.key, 'test-meta-secret');
  assert.equal(onDisk.openai.key, 'peer-secret');
  assert.deepEqual(onDisk['mcp:notes'].access, 'mcp-private');

  const fresh = await createProviderAuth({ agentHome });
  const configured = fresh.list().providers.find((entry) => entry.id === 'meta');
  assert.equal(configured.configured, true);
  assert.equal(configured.stored, true);
  assert.equal(configured.source, 'stored');

  fresh.remove({ provider: 'meta', revision: configured.revision });
  const after = JSON.parse(await readFile(join(agentHome, 'auth.json'), 'utf8'));
  assert.equal('meta' in after, false);
  assert.equal(after.openai.key, 'peer-secret');
});
