import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { hasUserProviderConfig, withoutStudioModels } from '../lib/jsonc.mjs';
import { createModelConfigStore } from '../lib/model-config.mjs';
import { createRustModels, withStudioModels } from '../lib/rust-models.mjs';
import { STUDIO_MODELS } from '../lib/studio-models.mjs';

const OPUS = 'claude-opus-5-6';
const named = (provider, id) => ({ provider, id });
const everything = STUDIO_MODELS.map(({ provider, id }) => named(provider, id));

async function home(t, { catalog = [], auth = {}, models, env = {} } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'prime-studio-rust-models-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const agentHome = join(root, 'agent');
  const engineDir = join(root, 'engine');
  await mkdir(join(agentHome, 'models'), { recursive: true });
  await mkdir(engineDir);
  const file = join(agentHome, 'models.json');
  const write = (path, value) => writeFile(path, typeof value === 'string' ? value : JSON.stringify(value));
  const bundled = (list) => write(join(engineDir, 'models.bundled.json'), { models: list });
  await bundled(catalog);
  await write(join(agentHome, 'auth.json'), auth);
  if (models) await write(file, models);
  return {
    agentHome,
    engineDir,
    file,
    bundled,
    downloaded: (list) =>
      write(join(agentHome, 'models', 'provider-model-catalog.v1.json'), { payload: { models: list } }),
    signIn: (value) => write(join(agentHome, 'auth.json'), value),
    write: (value) => write(file, value),
    read: async () => JSON.parse(await readFile(file, 'utf8')),
    ...createRustModels({ agentHome, engineDir, env }),
  };
}
const ids = (config, provider) => (config.providers[provider]?.models || []).map(({ id }) => id);

test('only the models that the engine lacks are added, and taken back once it has them', async (t) => {
  const place = await home(t, { catalog: everything.filter(({ id }) => id !== OPUS) });
  await place.sync();
  const config = await place.read();
  assert.deepEqual(Object.keys(config.providers), ['anthropic']);
  assert.deepEqual(ids(config, 'anthropic'), [OPUS]);
  const [model] = config.providers.anthropic.models;
  assert.equal(model.contextWindow, 1000000);
  assert.equal(model.api, 'anthropic-messages');
  // The address of the provider applies, also when the user changed it.
  assert.equal(model.baseUrl, undefined);
  assert.equal(config.providers.anthropic.headers, undefined);

  // The list that the engine downloads comes before the one it is delivered with.
  await place.downloaded(everything);
  await place.sync();
  assert.deepEqual((await place.read()).providers, {});
});

test('the definitions of the user stay as they are', async (t) => {
  const models = {
    note: 'à moi',
    providers: {
      ollama: { api: 'openai-completions', baseUrl: 'http://127.0.0.1:1/v1', apiKey: 'x', models: [{ id: 'local' }] },
      anthropic: { baseUrl: 'https://proxy.example', models: [{ id: OPUS, name: 'Mon Opus' }] },
      meta: { baseUrl: 'https://meta.example' },
    },
  };
  const place = await home(t, {
    catalog: everything.filter(({ id }) => id !== OPUS && id !== 'claude-sonnet-5-6'),
    auth: { meta: { type: 'api_key', key: 'x' } },
    models,
  });
  await place.sync();
  const config = await place.read();
  assert.deepEqual(ids(config, 'anthropic'), [OPUS, 'claude-sonnet-5-6']);
  assert.equal(config.providers.anthropic.models[0].name, 'Mon Opus');
  assert.equal(config.providers.anthropic.baseUrl, 'https://proxy.example');
  assert.deepEqual(config.providers.meta, models.providers.meta);
  assert.deepEqual(withoutStudioModels(config), models);

  // Nothing new: the file is not written again.
  const { mtimeMs } = await stat(place.file);
  await place.sync();
  assert.equal((await stat(place.file)).mtimeMs, mtimeMs);
  await place.bundled(everything);
  await place.sync();
  assert.deepEqual(await place.read(), models);
});

test('a model added by hand next to those of Studio is kept', () => {
  const config = withStudioModels({ providers: {} }, { anthropic: { models: [{ id: OPUS }] } });
  config.providers.anthropic.models.push({ id: 'le-mien' });
  assert.deepEqual(withoutStudioModels(config), {
    providers: { anthropic: { models: [{ id: 'le-mien' }] } },
  });
});

test('Meta and the version of Claude Code follow the accounts', async (t) => {
  const place = await home(t, { catalog: everything });
  await place.sync();
  await assert.rejects(stat(place.file), { code: 'ENOENT' });

  await place.signIn({ anthropic: { type: 'oauth', access: 'x' }, meta: { type: 'api_key', key: 'x' } });
  await place.sync();
  const { anthropic, meta } = (await place.read()).providers;
  assert.match(anthropic.headers['user-agent'], /^claude-cli\/\d+\.\d+\.\d+$/);
  assert.equal(meta.apiKey, 'MODEL_API_KEY');
  assert.equal(meta.models.length, 3);
  // Not a definition of the user, for the rest of Studio.
  assert.equal(hasUserProviderConfig(place.file, 'meta'), false);

  // An API key announces the engine itself.
  await place.signIn({ anthropic: { type: 'api_key', key: 'x' } });
  await place.sync();
  assert.deepEqual((await place.read()).providers, {});
});

test('Muse Code comes with its account, and only with the models that it opens', async (t) => {
  const place = await home(t, { catalog: everything, auth: { 'muse-code': { type: 'oauth', access: 'x', refresh: 'y' } } });
  await place.sync();
  const all = (await place.read()).providers['muse-code'];
  assert.equal(all.api, 'openai-responses');
  assert.equal(all.headers['x-api-version'], '1.0.0');
  assert.equal(all.models.length, 5);
  assert.ok(all.models.every(({ cost }) => cost.input === 0));
  assert.equal(hasUserProviderConfig(place.file, 'muse-code'), false);

  const opened = createRustModels({
    agentHome: place.agentHome,
    engineDir: place.engineDir,
    env: {},
    museModels: async () => new Set(['muse-spark-1.3']),
  });
  await opened.sync();
  assert.deepEqual(ids(await place.read(), 'muse-code'), ['muse-spark-1.3']);
  await place.signIn({});
  await place.sync();
  assert.deepEqual((await place.read()).providers, {});
});

test('long answers: the limit of the model, where the conversation keeps most of the context', async (t) => {
  const model = (provider, id, contextWindow, maxTokens) => ({ provider, id, contextWindow, maxTokens });
  const catalog = [
    ...everything.filter(({ id }) => id !== 'gpt-6.3-astra'),
    model('anthropic', 'long', 1000000, 128000),
    model('anthropic', 'court', 200000, 64000),
    model('anthropic', 'a-moi', 1000000, 128000),
    model('openai-codex', 'long', 1000000, 128000),
    model('groq', 'long', 1000000, 128000),
    model('mistral', 'long', 1000000, 128000),
  ];
  const models = {
    providers: { anthropic: { modelOverrides: { 'a-moi': { maxTokens: 50000 }, long: { name: 'Long' } } } },
  };
  const place = await home(t, {
    catalog,
    models,
    auth: { 'openai-codex': { type: 'oauth' } },
    env: { GROQ_API_KEY: 'x' },
  });
  await place.sync();
  const { providers } = await place.read();
  assert.deepEqual(providers.anthropic.modelOverrides, {
    'a-moi': { maxTokens: 50000 },
    long: { name: 'Long', maxTokens: 128000 },
  });
  assert.deepEqual(providers.groq.modelOverrides, { long: { maxTokens: 128000 } });
  assert.equal(providers.mistral, undefined);
  // An added model: 272 000 tokens of context would leave too little next to 128 000.
  assert.equal(providers['openai-codex'].modelOverrides, undefined);
  assert.equal(providers['openai-codex'].models[0].maxTokens, 32000);
  assert.deepEqual(withoutStudioModels(await place.read()), models);
});

test('a header that the user chose is kept', async (t) => {
  const models = { providers: { anthropic: { headers: { 'user-agent': 'moi/1.0', 'x-equipe': 'a' } } } };
  const place = await home(t, { catalog: everything, auth: { anthropic: { type: 'oauth' } }, models });
  await place.sync();
  assert.deepEqual(await place.read(), models);
});

test('a file with comments is left alone, an unreadable list changes nothing', async (t) => {
  const text = '{\n  // mes modèles\n  "providers": {}\n}\n';
  const place = await home(t, { models: text });
  await place.sync();
  assert.equal(await readFile(place.file, 'utf8'), text);

  await place.write({ providers: {} });
  await place.bundled('abîmé');
  await writeFile(join(place.agentHome, 'models', 'provider-model-catalog.v1.json'), 'abîmé');
  await assert.rejects(place.sync());
  assert.deepEqual(await place.read(), { providers: {} });
  // A failure does not block the next time.
  await place.bundled(everything);
  await place.sync();
});

test('the preferences show and change only the models of the user', async (t) => {
  const place = await home(t, {
    catalog: everything.filter(({ id }) => id !== OPUS),
    models: { providers: { local: { api: 'openai-completions', baseUrl: 'http://127.0.0.1:1/v1', apiKey: 'LOCAL_KEY', models: [{ id: 'un' }] } } },
  });
  await place.sync();
  const store = createModelConfigStore({ agentHome: place.agentHome, env: {} });
  const listed = await store.list();
  assert.deepEqual(listed.models.map(({ id }) => id), ['un']);
  assert.deepEqual(listed.providers, ['local']);
});
