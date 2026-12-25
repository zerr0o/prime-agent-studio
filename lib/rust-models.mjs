import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { withoutStudioModels } from './jsonc.mjs';
import { META_CREDENTIAL_ENV, META_PROVIDER_ID, metaProviderConfig } from './meta-provider.mjs';
import { replaceFile } from './replace-file.mjs';
import { ANTHROPIC_CLAUDE_CODE_CLIENT_VERSION, STUDIO_MODELS } from './studio-models.mjs';

// Studio knows some models before the engine does. The Rust engine cannot be patched while it
// runs: models.json is the place it reads additions from. What Studio writes there is listed under
// `studio` in each provider, so that it alone updates it, and takes it back once the engine has it.
const json = async (file) => JSON.parse(await readFile(file, 'utf8'));

/** Adds what the user has not defined. A definition of the user always wins. */
export function withStudioModels(config, additions) {
  const providers = { ...config.providers };
  for (const [id, { models = [], headers = {}, ...base }] of Object.entries(additions)) {
    const provider = { ...providers[id] };
    if (Object.keys(base).length && providers[id]) continue;
    const own = new Set(provider.models?.map((model) => model.id));
    const added = models.filter((model) => !own.has(model.id));
    const names = Object.keys(headers).filter((name) => provider.headers?.[name] === undefined);
    if (!added.length && !names.length) continue;
    Object.assign(provider, base);
    if (added.length) provider.models = [...(provider.models || []), ...added];
    if (names.length)
      provider.headers = {
        ...provider.headers,
        ...Object.fromEntries(names.map((name) => [name, headers[name]])),
      };
    provider.studio = {
      keys: Object.keys(base),
      models: added.map((model) => model.id),
      headers: names,
    };
    providers[id] = provider;
  }
  return { ...config, providers };
}

export function createRustModels({ agentHome, engineDir, env }) {
  const file = join(agentHome, 'models.json');
  let last = Promise.resolve();

  /** The list of the engine: the last one it downloaded, else the one it comes with. */
  async function engineModels() {
    const downloaded = join(agentHome, 'models', 'provider-model-catalog.v1.json');
    const { payload } = await json(downloaded).catch(() => ({}));
    return payload?.models || (await json(join(engineDir, 'models.bundled.json'))).models;
  }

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
    const known = new Set((await engineModels()).map(({ provider, id }) => `${provider}/${id}`));
    const auth = await json(join(agentHome, 'auth.json')).catch(() => ({}));
    const additions = {};
    // Without the address: the one of the provider applies, or the one that the user gave it.
    for (const { provider, baseUrl, ...model } of STUDIO_MODELS)
      if (!known.has(`${provider}/${model.id}`)) (additions[provider] ??= { models: [] }).models.push(model);
    // An account opens the newest Claude models from this version of Claude Code only. The engine
    // announces an older one.
    if (auth.anthropic?.type === 'oauth')
      (additions.anthropic ??= {}).headers = {
        'user-agent': `claude-cli/${ANTHROPIC_CLAUDE_CODE_CLIENT_VERSION}`,
      };
    if (auth[META_PROVIDER_ID] || env[META_CREDENTIAL_ENV]) additions[META_PROVIDER_ID] = metaProviderConfig();
    const next = withStudioModels(withoutStudioModels(config), additions);
    if (JSON.stringify(next.providers) !== JSON.stringify(config.providers || {}))
      await replaceFile(file, JSON.stringify(next, null, 2) + '\n');
  }

  return {
    /** Before the engine reads the list. One at a time: never two writers. */
    sync: () => (last = last.catch(() => {}).then(update)),
  };
}
