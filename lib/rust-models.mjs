import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { withoutStudioModels } from './jsonc.mjs';
import { META_CREDENTIAL_ENV, META_PROVIDER_ID, metaProviderConfig } from './meta-provider.mjs';
import {
  MUSE_API,
  MUSE_API_VERSION,
  MUSE_BASE_URL,
  MUSE_CODE_MODELS,
  MUSE_CODE_PROVIDER_ID,
} from './muse-oauth-provider.mjs';
import { MODEL_ENV } from './model-env.mjs';
import { replaceFile } from './replace-file.mjs';
import { ANTHROPIC_CLAUDE_CODE_CLIENT_VERSION, STUDIO_MODELS } from './studio-models.mjs';

// Studio knows some models before the engine does. The Rust engine cannot be patched while it
// runs: models.json is the place it reads additions from. What Studio writes there is listed under
// `studio` in each provider, so that it alone updates it, and takes it back once the engine has it.
const json = async (file) => JSON.parse(await readFile(file, 'utf8'));

/** The list of the engine: the last one it downloaded, else the one it comes with. */
export async function readEngineModels({ agentHome, engineDir }) {
  const downloaded = join(agentHome, 'models', 'provider-model-catalog.v1.json');
  const { payload } = await json(downloaded).catch(() => ({}));
  if (payload?.models) return payload.models;
  return engineDir ? (await json(join(engineDir, 'models.bundled.json'))).models : [];
}

// The engine asks for answers of 32 000 tokens at most, thinking included, unless models.json says
// otherwise. That cuts the long ones, so Studio gives the limit of the model. The engine compacts a
// conversation that much earlier: only where this leaves most of the context to the conversation.
const ENGINE_OUTPUT = 32000;
const outputOf = ({ provider, contextWindow, maxTokens }) =>
  // Codex decides by itself: asking for more would only shorten the conversations.
  provider !== 'openai-codex' && contextWindow >= 5 * maxTokens ? maxTokens : Math.min(maxTokens, ENGINE_OUTPUT);

/** Adds what the user has not defined. A definition of the user always wins. */
export function withStudioModels(config, additions) {
  const providers = { ...config.providers };
  for (const [id, { models = [], headers = {}, outputs = {}, ...base }] of Object.entries(additions)) {
    const provider = { ...providers[id] };
    if (Object.keys(base).length && providers[id]) continue;
    const own = new Set(provider.models?.map((model) => model.id));
    const added = models.filter((model) => !own.has(model.id));
    const names = Object.keys(headers).filter((name) => provider.headers?.[name] === undefined);
    const raised = Object.keys(outputs).filter(
      (model) => !own.has(model) && provider.modelOverrides?.[model]?.maxTokens === undefined,
    );
    if (!added.length && !names.length && !raised.length) continue;
    Object.assign(provider, base);
    if (added.length) provider.models = [...(provider.models || []), ...added];
    if (names.length)
      provider.headers = {
        ...provider.headers,
        ...Object.fromEntries(names.map((name) => [name, headers[name]])),
      };
    if (raised.length) {
      provider.modelOverrides = { ...provider.modelOverrides };
      for (const model of raised)
        provider.modelOverrides[model] = { ...provider.modelOverrides[model], maxTokens: outputs[model] };
    }
    provider.studio = {
      keys: Object.keys(base),
      models: added.map((model) => model.id),
      headers: names,
      outputs: raised,
    };
    providers[id] = provider;
  }
  return { ...config, providers };
}

/** Muse Code, with the models that the subscription opens. Its key is the one of the account: the
 * engine only wants a value here. The subscription pays, not the token. */
const museCode = (served) => ({
  name: 'Muse Code',
  baseUrl: MUSE_BASE_URL,
  api: MUSE_API,
  apiKey: 'MUSE_CODE_ACCOUNT',
  headers: { 'x-api-version': MUSE_API_VERSION },
  models: MUSE_CODE_MODELS.filter(({ id }) => !served || served.has(id)).map((model) => ({
    ...model,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  })),
});

export function createRustModels({ agentHome, engineDir, env, museModels = async () => null }) {
  const file = join(agentHome, 'models.json');
  let last = Promise.resolve();

  async function update() {
    const text = await readFile(file, 'utf8').catch((error) => {
      if (error.code === 'ENOENT') return '{}';
      throw error;
    });
    let config;
    try {
      config = JSON.parse(text);
    } catch {
      return; // With comments: written by hand, Studio does not rewrite it.
    }
    const engine = await readEngineModels({ agentHome, engineDir });
    const known = new Set(engine.map(({ provider, id }) => `${provider}/${id}`));
    const auth = await json(join(agentHome, 'auth.json')).catch(() => ({}));
    const connected = new Set([...Object.keys(auth), ...Object.keys(config.providers || {})]);
    for (const [provider, names] of Object.entries(MODEL_ENV))
      if (names.some((name) => env[name])) connected.add(provider);
    const additions = {};
    // Without the address: the one of the provider applies, or the one that the user gave it.
    for (const { baseUrl, ...model } of STUDIO_MODELS)
      if (!known.has(`${model.provider}/${model.id}`)) {
        const { provider, ...definition } = { ...model, maxTokens: outputOf(model) };
        ((additions[provider] ??= {}).models ??= []).push(definition);
      }
    for (const model of engine)
      if (connected.has(model.provider) && outputOf(model) > ENGINE_OUTPUT)
        ((additions[model.provider] ??= {}).outputs ??= {})[model.id] = model.maxTokens;
    // An account opens the newest Claude models from this version of Claude Code only. The engine
    // announces an older one.
    if (auth.anthropic?.type === 'oauth')
      (additions.anthropic ??= {}).headers = {
        'user-agent': `claude-cli/${ANTHROPIC_CLAUDE_CODE_CLIENT_VERSION}`,
      };
    if (auth[META_PROVIDER_ID] || env[META_CREDENTIAL_ENV]) additions[META_PROVIDER_ID] = metaProviderConfig();
    if (auth[MUSE_CODE_PROVIDER_ID]?.type === 'oauth')
      additions[MUSE_CODE_PROVIDER_ID] = museCode(await museModels());
    const next = withStudioModels(withoutStudioModels(config), additions);
    if (JSON.stringify(next.providers) !== JSON.stringify(config.providers || {}))
      await replaceFile(file, JSON.stringify(next, null, 2) + '\n');
  }

  return {
    /** Before the engine reads the list. One at a time: never two writers. */
    sync: () => (last = last.catch(() => {}).then(update)),
  };
}
