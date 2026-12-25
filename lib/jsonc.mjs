// Tiny shared JSONC reader for models.json provider-override detection.
// Only node:fs, no UI or heavy imports, safe for workers and extensions.
import { existsSync, readFileSync } from 'node:fs';

export function stripJsonComments(input) {
  return String(input)
    .replace(/"(?:\\.|[^"\\])*"|\/\/[^\n]*/g, (match) => (match[0] === '"' ? match : ''))
    .replace(/"(?:\\.|[^"\\])*"|,(\s*[}\]])/g, (match, tail) => tail ?? match);
}

// models.json without what Studio wrote there for the Rust engine (lib/rust-models.mjs): only the
// part that belongs to the user.
export function withoutStudioModels(config) {
  const providers = {};
  for (const [id, provider] of Object.entries(config?.providers || {})) {
    if (!provider?.studio) {
      providers[id] = provider;
      continue;
    }
    const { studio, ...own } = provider;
    for (const key of studio.keys || []) delete own[key];
    if (own.models) own.models = own.models.filter((model) => !studio.models?.includes(model.id));
    if (own.headers)
      own.headers = Object.fromEntries(
        Object.entries(own.headers).filter(([name]) => !studio.headers?.includes(name)),
      );
    if (own.modelOverrides)
      own.modelOverrides = Object.fromEntries(
        Object.entries(own.modelOverrides).flatMap(([model, { maxTokens, ...rest }]) => {
          if (!studio.outputs?.includes(model)) return [[model, own.modelOverrides[model]]];
          return Object.keys(rest).length ? [[model, rest]] : [];
        }),
      );
    for (const key of ['models', 'headers', 'modelOverrides'])
      if (own[key] && !Object.keys(own[key]).length) delete own[key];
    if (Object.keys(own).length) providers[id] = own;
  }
  return { ...config, providers };
}

// True when models.json defines ANY providers.<providerId> entry. Missing
// file reads false. Unreadable or malformed content fails closed (reads
// true) so a canonical definition can never clobber config we cannot see.
export function hasUserProviderConfig(modelsJsonPath, providerId) {
  try {
    if (typeof modelsJsonPath !== 'string' || !modelsJsonPath) return false;
    if (!existsSync(modelsJsonPath)) return false;
    let raw;
    try {
      raw = readFileSync(modelsJsonPath, 'utf8');
    } catch (error) {
      if (error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) return false;
      return true;
    }
    const { providers } = withoutStudioModels(JSON.parse(stripJsonComments(raw)));
    return providers[providerId] !== undefined;
  } catch {
    return true;
  }
}
