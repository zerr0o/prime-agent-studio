import { readFileSync, statSync } from 'node:fs';
import { basename, delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const BINARY = process.platform === 'win32' ? 'prime-agent.exe' : 'prime-agent';

/** The engine and uv, next to Studio: scripts/prepare-engine.mjs puts them there. */
export const ENGINE_DIR = join(ROOT, 'engine');

/** Prime Agent is a binary from 0.10, with its files around it. Studio cannot use an older one. */
function inspect(path) {
  try {
    if (statSync(path).isDirectory()) path = join(path, BINARY);
    if (!statSync(path).isFile() || /\.(?:[cm]?js|cmd|bat|ps1)$/i.test(path)) return null;
    const dir = dirname(resolve(path));
    const { name, version } = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
    const [major, minor] = String(version).split('.').map(Number);
    if (name !== 'prime-agent' || !(major > 0 || minor >= 10)) return null;
    return { path: resolve(path), dir, version: String(version) };
  } catch {
    return null;
  }
}

/** The engine to use: a chosen one, else the one of Studio, else one that the user installed. */
export function discoverEngine(chosen = process.env.PRIME_AGENT_CLI, env = process.env, bundled = ENGINE_DIR) {
  const installed = (env.PATH || '').split(delimiter).filter(Boolean);
  for (const candidate of [chosen, bundled, ...installed.map((dir) => join(dir, BINARY))]) {
    const engine = candidate && inspect(candidate);
    if (engine) return engine;
  }
  return null;
}

// What another Studio, or an agent of it, can leave in the environment.
const PRIVATE = /^(?:PRIME_AGENT_INTERNAL_|PRIME_GUI_|PRIME_STUDIO_(?:(?:LISTEN|TAILSCALE|UPDATES|IMAGE|BUILD|BROWSER)$|TOOLS|SUBAGENT_POLICY|METRICS_DIR|SESSION_PACKAGE|KERNEL_|POLICY_CLI_ROOT|TRANSPORT_PACKAGE|RELAY_PACKAGE|KNOWLEDGE_CONFIG|ROADMAP_CONFIG|COMPUTER_USE_CONFIG|BROWSER_LANGUAGE)|PI_PACKAGE_DIR$|PRIME_AGENT_KERNEL_)/;
const LOADERS = new Set([
  'session-preferences-loader.mjs',
  'daemon-stream-loader.mjs',
  'transport-loader.mjs',
  'kernel-loader.mjs',
  'subagent-loader.mjs',
  'studio-rpc-loader.mjs',
  'headless-loader.mjs',
  'windows-hidden.cjs',
]);

/** The environment of the engine and of the programs that Studio starts for it. */
export function agentEnvironment({ agentHome, sessionDir, env = process.env } = {}) {
  const result = { ...env, NO_COLOR: '1', FORCE_COLOR: '0' };
  for (const name of Object.keys(result)) {
    if (PRIVATE.test(name)) delete result[name];
    // Windows often calls it Path, and a copy of the environment tells them apart.
    else if (process.platform === 'win32' && name !== 'PATH' && name.toUpperCase() === 'PATH') {
      result.PATH ??= result[name];
      delete result[name];
    }
  }
  if (agentHome) result.PRIME_AGENT_CODING_AGENT_DIR = agentHome;
  if (sessionDir) result.PRIME_AGENT_SESSION_DIR = sessionDir;
  if (typeof result.NODE_OPTIONS === 'string') {
    // Studio before the Rust engine loaded its code in every Node through this variable.
    const cleaned = result.NODE_OPTIONS.replace(
      /--(?:import|require)(?:=|\s+)("[^"]*"|'[^']*'|\S+)/g,
      (option, value) =>
        LOADERS.has(basename(value.replace(/["']/g, '').replaceAll('\\', '/')).toLowerCase()) ? '' : option,
    ).trim();
    if (cleaned) result.NODE_OPTIONS = cleaned;
    else delete result.NODE_OPTIONS;
  }
  return result;
}
