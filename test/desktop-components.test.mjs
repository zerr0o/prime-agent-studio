import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { delimiter, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import {
  checkNode,
  componentsStatus,
  findBash,
  preparePython,
  selectedEnvironment,
} from '../lib/desktop-components.mjs';
import { runComponents } from '../scripts/desktop-components.mjs';
import { acquireLock } from '../scripts/launcher-common.mjs';
import { createTemporary } from './helpers.mjs';

const temporary = createTemporary('studio composants é ');
const file = async (path, text = '') => {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text);
  return path;
};

test('the application is built for Windows x64, with a Node that Studio knows', () => {
  checkNode('22.13.0', 'win32', 'x64');
  checkNode('24.21.0', 'win32', 'x64');
  for (const args of [
    ['24.21.0', 'win32', 'arm64'],
    ['24.21.0', 'linux', 'x64'],
    ['22.12.0', 'win32', 'x64'],
    ['20.6.0', 'win32', 'x64'],
  ])
    assert.throws(() => checkNode(...args));
});

test('the bash of the agents: the chosen one, Git for Windows, then the PATH without the one of WSL', async (t) => {
  const root = await temporary(t);
  const home = join(root, 'agent');
  const env = { PRIME_AGENT_CODING_AGENT_DIR: home, ProgramFiles: join(root, 'Programmes'), PATH: '' };
  assert.equal(await findBash(env), null);
  const wsl = dirname(await file(join(root, 'Windows', 'System32', 'bash.exe')));
  const store = dirname(await file(join(root, 'Microsoft', 'WindowsApps', 'bash.exe')));
  assert.equal(await findBash({ ...env, PATH: [wsl, store].join(delimiter).replaceAll('/', '\\') }), null);
  const tools = await file(join(root, 'outils', 'bash.exe'));
  assert.equal(await findBash({ ...env, PATH: ['', dirname(tools)].join(delimiter) }), tools);
  const git = await file(join(env.ProgramFiles, 'Git', 'bin', 'bash.exe'));
  assert.equal(await findBash({ ...env, PATH: dirname(tools) }), git);
  const chosen = await file(join(root, 'choisi', 'bash.exe'));
  await file(join(home, 'settings.json'), JSON.stringify({ shellPath: chosen }));
  assert.equal(await findBash(env), chosen);
});

test('only what the user has to install holds Studio back: its Python installs itself', async (t) => {
  const root = await temporary(t);
  const engine = join(root, 'engine');
  const cli = await file(join(engine, 'prime-agent.exe'));
  await file(join(engine, 'package.json'), JSON.stringify({ name: 'prime-agent', version: '0.10.10' }));
  const previous = process.env.PRIME_AGENT_CLI;
  process.env.PRIME_AGENT_CLI = cli;
  t.after(() => {
    if (previous === undefined) delete process.env.PRIME_AGENT_CLI;
    else process.env.PRIME_AGENT_CLI = previous;
  });
  const env = { PRIME_AGENT_CODING_AGENT_DIR: join(root, 'agent'), PATH: '' };
  const without = await componentsStatus({ dataRoot: root, env });
  assert.deepEqual([without.ready, without.reason], [false, 'bash_missing']);
  const bash = await file(join(root, 'bash.exe'));
  await file(join(root, 'agent', 'settings.json'), JSON.stringify({ shellPath: bash }));
  const status = await componentsStatus({ dataRoot: root, env });
  assert.deepEqual(status, {
    ready: true,
    components: {
      engine: { status: 'ready', version: '0.10.10', path: cli },
      python: { status: 'pending' },
      bash: { status: 'ready', path: bash },
    },
  });
  await file(join(root, '.local/rust-kernel/venv/.bootstrap-version'), '1');
  assert.equal((await componentsStatus({ dataRoot: root, env })).components.python.status, 'ready');
  await preparePython({ dataRoot: root, env });
  assert.deepEqual(selectedEnvironment(root, { PATH: 'x' }), {
    PATH: 'x',
    UV_CACHE_DIR: join(root, 'engine', 'cache', 'uv'),
    PRIME_AGENT_GUI_KERNEL_ROOT: root,
    PRIME_STUDIO_DESKTOP_DATA_ROOT: root,
  });
});

test('the application knows when the running server is older than itself', async (t) => {
  const resourceDir = await temporary(t);
  await file(join(resourceDir, 'desktop-resource.json'), JSON.stringify({ version: '6.0.0' }));
  const state = async (server, runtime, status = {}) => {
    const result = await runComponents(
      { action: 'status', port: 3088, resourceDir },
      {
        status: async () => ({ ready: true, components: { engine: { version: '0.10.10' } }, ...status }),
        serverStatus: async () => {
          if (server instanceof Error) throw server;
          return { ...server };
        },
        fetch: async () => Response.json(runtime),
      },
    );
    return { restart: result.needsRestart, start: result.needsStart, pending: result.serverUpdatePending, result };
  };
  const engine = { available: true, version: '0.10.10' };
  const current = await state({ running: true, version: '6.0.0' }, engine);
  assert.deepEqual([current.restart, current.start, current.pending], [false, false, false]);
  assert.equal(current.result.server.engineVersion, '0.10.10');
  const old = await state({ running: true, version: '5.1.0' }, { available: true, version: '0.9.8' });
  assert.deepEqual([old.restart, old.start, old.pending], [true, false, true]);
  const without = await state({ running: true, version: '6.0.0' }, { available: false, version: null });
  assert.equal(without.restart, true, 'started before its engine was there');
  const stopped = await state({ running: false }, engine);
  assert.deepEqual([stopped.restart, stopped.start, stopped.pending], [false, true, false]);
  // Nothing useful to restart while something is missing. What is unknown is not a success.
  const missing = await state({ running: true, version: '5.1.0' }, engine, { ready: false });
  assert.deepEqual([missing.restart, missing.result.needsUpdate], [false, true]);
  const unknown = await state(new Error('C:/private path'), engine);
  assert.equal(unknown.restart, true);
  assert.equal(unknown.result.server.error, 'server_status_failed');
  await assert.rejects(runComponents({ action: 'prepare' }), /action_invalid/);
  // As the application starts it: one answer, or one code.
  const script = fileURLToPath(new URL('../scripts/desktop-components.mjs', import.meta.url));
  const { stdout } = await promisify(execFile)(process.execPath, [script, JSON.stringify({ action: 'prepare' })]);
  assert.deepEqual(JSON.parse(stdout), { failure: { error: 'action_invalid' } });
});

test('a living installation lock cannot expire; an abandoned lock is recovered', async (t) => {
  const lock = join(await temporary(t), 'install.lock');
  await writeFile(lock, JSON.stringify({ pid: process.pid, createdAt: Date.now() - 999999 }));
  await assert.rejects(acquireLock({ lock }, { timeout: 150 }), /cours/);
  assert.equal(JSON.parse(await readFile(lock)).pid, process.pid);
  await writeFile(lock, JSON.stringify({ pid: 2147483647, createdAt: Date.now() - 999999 }));
  const release = await acquireLock({ lock }, { timeout: 1000 });
  await release();
  await assert.rejects(stat(lock), { code: 'ENOENT' });
});
