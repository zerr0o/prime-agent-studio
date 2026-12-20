import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, cp, rm, readdir, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import {
  desktopRuntimeScripts,
  verifyDesktopRuntimeResources,
} from '../scripts/desktop-runtime-resources.mjs';
import { startDesktop } from '../scripts/desktop-start.mjs';

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'studio-resource-test-'));
  t.after(async () => {
    assert.equal(dirname(root), resolve(tmpdir()));
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  });
  const resourceDir = join(root, 'resources'),
    studio = join(resourceDir, 'studio'),
    dataRoot = join(root, 'data');
  await mkdir(join(studio, 'scripts'), { recursive: true });
  for (const name of desktopRuntimeScripts) await cp(resolve('scripts', name), join(studio, 'scripts', name));
  return { root, resourceDir, studio, dataRoot };
}
test('packaging validates workers, transitive modules and future file references', async (t) => {
  const f = await fixture(t);
  for (const name of ['server.mjs', 'lib', 'public', 'runtime'])
    await cp(resolve(name), join(f.studio, name), { recursive: true });
  await verifyDesktopRuntimeResources(f.studio);
  await writeFile(
    join(f.studio, 'lib', 'future.mjs'),
    "new URL('../scripts/future-worker.mjs', import.meta.url);",
  );
  await assert.rejects(verifyDesktopRuntimeResources(f.studio), /future-worker/);
  await writeFile(join(f.studio, 'scripts', 'future-worker.mjs'), '// future runtime helper');
  await verifyDesktopRuntimeResources(f.studio);
  await rm(join(f.studio, 'runtime', 'computer-use-overlay.cs'));
  await assert.rejects(verifyDesktopRuntimeResources(f.studio), /computer-use-overlay/);
  await cp(resolve('runtime/computer-use-overlay.cs'), join(f.studio, 'runtime/computer-use-overlay.cs'));
  await verifyDesktopRuntimeResources(f.studio);
  await rm(join(f.studio, 'scripts', 'native-skill-resources.mjs'));
  await assert.rejects(verifyDesktopRuntimeResources(f.studio), /native-skill-resources/);
});
test('upgrading leaves an active 2.8.0 server and its resources untouched', async (t) => {
  const desktop280Identity = '3aaa070e42d268e555a705e67656c5428fc62478c07d86e1ba363be4e96fc6ef';
  const f = await fixture(t),
    generation = join(f.dataRoot, 'versions', desktop280Identity),
    scripts = join(generation, 'studio', 'scripts');
  await mkdir(scripts, { recursive: true });
  await writeFile(
    join(generation, 'ready.json'),
    JSON.stringify({ identity: desktop280Identity, version: '2.8.0' }),
  );
  await writeFile(join(scripts, 'provider-auth-worker.mjs'), 'preserved existing worker');
  await assert.rejects(startDesktop(f, {
    probe: async () => ({ state: 'ready', health: { pid: 123, version: '2.8.0' } }),
    start: () => {
      throw new Error('Must not restart an active server');
    },
  }), /Let its runs finish/);
  assert.equal(
    await readFile(join(scripts, 'provider-auth-worker.mjs'), 'utf8'),
    'preserved existing worker',
  );
  assert.deepEqual(await readdir(scripts), ['provider-auth-worker.mjs']);
  assert.deepEqual((await readdir(generation)).sort(), ['ready.json', 'studio']);
});
test('desktop startup rejects a linked versions directory before probing', async (t) => {
  const f = await fixture(t),
    outside = join(f.root, 'outside');
  await mkdir(outside);
  await mkdir(f.dataRoot);
  await symlink(outside, join(f.dataRoot, 'versions'), process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(
    startDesktop(f, {
      probe: () => assert.fail('Must not probe with a linked versions directory'),
      start: () => assert.fail('Must not start with a linked versions directory'),
    }),
    { message: 'Invalid legacy desktop resource directory' },
  );
  assert.deepEqual(await readdir(outside), []);
});
