import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';
import { createAgentRuntime } from './agent.mjs';
import { discoverEngine } from './engine.mjs';

// Studio comes with the engine and uv (scripts/prepare-engine.mjs), and the engine installs its
// Python by itself. What a user can lack is a bash, that agents run their commands with.

export function checkNode(version = process.versions.node, platform = process.platform, arch = process.arch) {
  if (platform !== 'win32' || arch !== 'x64') throw new Error('architecture_unsupported');
  const [major, minor] = version.split('.').map(Number);
  if (major < 22 || (major === 22 && minor < 13)) throw new Error('node_incompatible');
}

const agentHomeOf = (env) => env.PRIME_AGENT_CODING_AGENT_DIR || join(homedir(), '.prime', 'agent');

/** The bash that the engine will use: the chosen one, Git for Windows, then the PATH. */
export async function findBash(env = process.env) {
  const settings = await readFile(join(agentHomeOf(env), 'settings.json'), 'utf8')
    .then(JSON.parse)
    .catch(() => null);
  const candidates = [
    settings?.shellPath,
    ...[env.ProgramFiles, env['ProgramFiles(x86)']].map((dir) => dir && join(dir, 'Git', 'bin', 'bash.exe')),
    // The one of System32 opens WSL, another system than the one of the user's projects.
    ...(env.PATH || env.Path || '')
      .split(delimiter)
      .filter((dir) => dir && !/\\(?:system32|windowsapps)\\?$/i.test(dir))
      .map((dir) => join(dir, 'bash.exe')),
  ];
  return candidates.find((path) => path && existsSync(path)) || null;
}

const pythonReady = (dataRoot) =>
  existsSync(join(dataRoot, '.local', 'rust-kernel', 'venv', '.bootstrap-version'));

export async function componentsStatus({ dataRoot, env = process.env }) {
  const engine = discoverEngine(undefined, env);
  const bash = await findBash(env);
  const components = {
    engine: engine
      ? { status: 'ready', version: engine.version, path: engine.path }
      : { status: 'error', error: 'engine_missing' },
    // Installed in the background, or by the first agent that needs it.
    python: { status: pythonReady(dataRoot) ? 'ready' : 'pending' },
    bash: bash ? { status: 'ready', path: bash } : { status: 'error', error: 'bash_missing' },
  };
  const missing = Object.values(components).find(({ status }) => status === 'error');
  return { ready: !missing, components, ...(missing ? { reason: missing.error } : {}) };
}

/** Installs the Python of the engine again when it is not there. */
export async function preparePython({ dataRoot, env = process.env, signal }) {
  if (pythonReady(dataRoot)) return;
  const runtime = createAgentRuntime({ env, kernelRoot: dataRoot });
  try {
    await runtime.enginePython({ signal });
  } finally {
    await runtime.close();
  }
}

export const selectedEnvironment = (dataRoot, env = process.env) => ({
  ...env,
  // The packages that agents install, once for all of them. Preferences, Storage measures and empties
  // this folder: src-tauri/src/storage_scan.rs.
  UV_CACHE_DIR: join(dataRoot, 'engine', 'cache', 'uv'),
  PRIME_AGENT_GUI_KERNEL_ROOT: dataRoot,
  PRIME_STUDIO_DESKTOP_DATA_ROOT: dataRoot,
});
