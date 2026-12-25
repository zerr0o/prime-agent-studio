import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { discoverEngine } from './engine.mjs';
import { stripJsonComments } from './jsonc.mjs';
import { readEngineModels } from './rust-models.mjs';

/** Every provider that Studio can connect and its models: the ones of the engine, then the ones
 * of models.json. Credentials stay with `auth`. */
export async function createProviderRegistry({ auth, agentHome, native, engineDir = discoverEngine()?.dir }) {
  const models = new Map();
  const names = { ...native.BUILT_IN_PROVIDER_DISPLAY_NAMES };
  const add = (provider, list) => {
    for (const { id } of list || []) models.set(`${provider}/${id}`, { provider, id });
  };
  let configured = {};
  let error;
  for (const { provider, id } of await readEngineModels({ agentHome, engineDir })) add(provider, [{ id }]);
  try {
    configured = JSON.parse(stripJsonComments(await readFile(join(agentHome, 'models.json'), 'utf8'))).providers || {};
    for (const [provider, value] of Object.entries(configured)) add(provider, value?.models);
  } catch (cause) {
    if (cause.code !== 'ENOENT') error = cause;
  }
  return {
    getAll: () => [...models.values()],
    getError: () => error,
    getProviderDisplayName: (id) =>
      auth.getOAuthProviders().find((provider) => provider.id === id)?.name || names[id] || id,
    /** The saved credential first, then the key given in models.json. */
    getProviderAuthStatus(id) {
      const status = auth.getAuthStatus(id);
      const key = configured[id]?.apiKey;
      if (status.source || typeof key !== 'string' || !key) return status;
      if (key.startsWith('!')) return { configured: true, source: 'models_json_command' };
      return { configured: true, source: process.env[key] ? 'environment' : 'models_json_key' };
    },
    registerProvider(id, { name, models: list, oauth }) {
      if (oauth) native.registerOAuthProvider({ ...oauth, id });
      names[id] = name || id;
      add(id, list);
    },
  };
}
