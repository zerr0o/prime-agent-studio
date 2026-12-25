import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { agentEnvironment, discoverEngine } from '../lib/engine.mjs';

const BINARY = process.platform === 'win32' ? 'prime-agent.exe' : 'prime-agent';

test('the engine: the chosen one, then the one of Studio, then one of the user, never one before 0.10', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'studio-engine-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const engine = async (name, version, file = BINARY) => {
    await mkdir(join(root, name), { recursive: true });
    await writeFile(join(root, name, 'package.json'), JSON.stringify({ name: 'prime-agent', version }));
    await writeFile(join(root, name, file), '');
    return join(root, name, file);
  };
  const [chosen, bundled, installed] = [
    await engine('chosen', '0.10.11-beta.7'),
    await engine('bundled', '0.10.10'),
    await engine('installed', '0.11.0'),
  ];
  const old = await engine('old', '0.9.8', 'cli.js');
  await engine('old', '0.9.8');
  const env = { PATH: [join(root, 'nothing'), join(root, 'old'), join(root, 'installed')].join(delimiter) };
  const found = (first, second) => discoverEngine(first, env, second)?.path;
  assert.deepEqual(discoverEngine(chosen, env, join(root, 'bundled')), {
    path: chosen,
    dir: join(root, 'chosen'),
    version: '0.10.11-beta.7',
  });
  assert.equal(found(join(root, 'chosen'), join(root, 'bundled')), chosen, 'its folder is enough');
  assert.equal(found(undefined, join(root, 'bundled')), bundled);
  assert.equal(found(old, join(root, 'bundled')), bundled, 'the engine of a Studio before 6 is left alone');
  assert.equal(found(undefined, join(root, 'missing')), installed);
  assert.equal(discoverEngine(old, { PATH: '' }, join(root, 'missing')), null);
});

test('the environment of the engine: nothing of another Studio, everything of the user', () => {
  const env = {
    PATH: 'bin',
    OPENAI_API_KEY: 'key',
    PRIME_AGENT_KERNEL_PYTHON: 'python',
    PRIME_AGENT_INTERNAL_DAEMON_WORKER_TOKEN: 'token',
    PRIME_STUDIO_TOOLS: '{}',
    PI_PACKAGE_DIR: 'package',
    NODE_OPTIONS: [
      '--import="file:///C:/Other/studio/runtime/kernel-loader.mjs"',
      "--import='C:\\FOREIGN\\STUDIO\\RUNTIME\\SUBAGENT-LOADER.MJS'",
      '--require "C:/Other/studio/runtime/windows-hidden.cjs"',
      '--import="file:///C:/tools/a  b/my-loader.mjs"',
      '--max-old-space-size=4096',
    ].join(' '),
  };
  assert.deepEqual(agentEnvironment({ env, agentHome: 'home', sessionDir: 'sessions' }), {
    PATH: 'bin',
    OPENAI_API_KEY: 'key',
    NO_COLOR: '1',
    FORCE_COLOR: '0',
    PRIME_AGENT_CODING_AGENT_DIR: 'home',
    PRIME_AGENT_SESSION_DIR: 'sessions',
    NODE_OPTIONS: '--import="file:///C:/tools/a  b/my-loader.mjs" --max-old-space-size=4096',
  });
  if (process.platform === 'win32')
    assert.deepEqual(agentEnvironment({ env: { Path: 'bin' } }), { PATH: 'bin', NO_COLOR: '1', FORCE_COLOR: '0' });
  const only = { NODE_OPTIONS: '--require="C:/Other/studio/runtime/windows-hidden.cjs"' };
  assert.equal('NODE_OPTIONS' in agentEnvironment({ env: only }), false);
});
