// Shared isolated Studio bootstrap for UI tests: temp dirs, inert runtime,
// loopback server and cleanup. Never touches user sessions or providers.
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createApp } from '../../server.mjs';

export async function createIsolatedApp({
  prefix,
  runtime,
  cwdName = 'Atelier',
  extraDirs = [],
  appOptions = {},
  seed,
} = {}) {
  if (!prefix) throw new Error('createIsolatedApp requires a tmp prefix');
  const temp = await mkdtemp(join(tmpdir(), prefix));
  const cwd = join(temp, cwdName);
  const agentHome = join(temp, 'agent');
  const sessionDir = join(temp, 'sessions');
  const dataDir = join(temp, 'data');
  const paths = { temp, cwd, agentHome, sessionDir, dataDir };
  await Promise.all(
    [cwd, agentHome, sessionDir, dataDir, ...extraDirs.map((name) => join(temp, name))].map((path) =>
      mkdir(path, { recursive: true }),
    ),
  );
  if (seed) await seed(paths);
  const resolvedRuntime = typeof runtime === 'function' ? await runtime(paths) : runtime;
  const resolvedAppOptions = typeof appOptions === 'function' ? await appOptions(paths) : appOptions;
  const app = createApp({
    initialCwd: cwd,
    agentHome,
    sessionDir,
    dataDir,
    runtime: resolvedRuntime,
    ...resolvedAppOptions,
  });
  await new Promise((done) => app.server.listen(0, '127.0.0.1', done));
  const url = `http://127.0.0.1:${app.server.address().port}`;
  return {
    app,
    url,
    ...paths,
    async close() {
      await app.close();
      assert.equal(dirname(resolve(temp)), resolve(tmpdir()));
      await rm(temp, { recursive: true, force: true, maxRetries: 5 });
    },
  };
}
