// The packaged application away from the source files: its own Node, engine, uv and Python answer to a
// local model. No account, no paid call.
//   npm run desktop:resources && npm run test:desktop-runtime
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyDesktopRuntimeResources } from './desktop-runtime-resources.mjs';

const studio = resolve(process.argv[2] || '.desktop-build/studio');
await verifyDesktopRuntimeResources(studio);
const outside = await mkdtemp(join(tmpdir(), 'studio-packaged-'));
const env = { ...process.env, PRIME_STUDIO_TEST_RUNTIME_ROOT: studio };
delete env.PRIME_AGENT_CLI;
try {
  for (const name of ['test-commands-native.mjs', 'test-continuation-native.mjs', 'test-claude-native.mjs'])
    execFileSync(join(dirname(studio), 'node.exe'), [join(dirname(fileURLToPath(import.meta.url)), name)], {
      cwd: outside,
      env,
      stdio: 'inherit',
      windowsHide: true,
    });
} finally {
  await rm(outside, { recursive: true, force: true });
}
