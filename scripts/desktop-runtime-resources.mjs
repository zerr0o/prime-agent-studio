import { lstat, readFile, readdir } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';

// Runtime entrypoints include child-process workers and native Windows helpers, not just the launcher.
export const desktopRuntimeScripts = [
  'start-server.mjs',
  'launcher-common.mjs',
  'desktop-start.mjs',
  'desktop-control.mjs',
  'desktop-server-identity.mjs',
  'desktop-components.mjs',
  'component-probe.mjs',
  'stop-server.mjs',
  'desktop-runtime-resources.mjs',
  'command-catalog-worker.mjs',
  'model-catalog-worker.mjs',
  'git-suggest-worker.mjs',
  'kernel-catalog-worker.mjs',
  'native-skill-resources.mjs',
  'studio-knowledge-worker.mjs',
  'provider-auth-worker.mjs',
  'mcp-probe-worker.mjs',
  'mcp-oauth-worker.mjs',
  'mcp-probe.py',
  'open-directory.ps1',
  'open-terminal.ps1',
  'open-file.ps1',
  'run-file.ps1',
  'pick-directory.ps1',
];

// Catch missing relative modules and file-backed worker/helper references before packaging.
export async function verifyDesktopRuntimeResources(studioRoot) {
  const root = resolve(studioRoot);
  for (const name of desktopRuntimeScripts) {
    if (!(await lstat(join(root, 'scripts', name))).isFile())
      throw new Error(`Missing desktop runtime: ${name}`);
  }
  // PowerShell loads this C# renderer at runtime, outside the JS import graph.
  for (const name of ['computer-use-worker.ps1', 'computer-use-overlay.cs']) {
    const info = await lstat(join(root, 'runtime', name)).catch(() => null);
    if (!info?.isFile()) throw new Error(`Missing desktop resource runtime/${name}`);
  }
  async function scan(folder) {
    for (const entry of await readdir(folder, { withFileTypes: true })) {
      if (entry.name === 'node_modules') continue;
      const path = join(folder, entry.name);
      if (entry.isDirectory()) {
        await scan(path);
        continue;
      }
      if (!/\.(mjs|js)$/.test(entry.name)) continue;
      const source = await readFile(path, 'utf8');
      for (const match of source.matchAll(
        /['"]((?:\.{1,2}\/|scripts\/)[^'"\r\n]+\.(?:mjs|js|ps1|py))['"]/g,
      )) {
        const reference = resolve(match[1].startsWith('scripts/') ? root : dirname(path), match[1]);
        if (!reference.startsWith(root + sep)) throw new Error(`Desktop reference escapes bundle: ${path}`);
        const info = await lstat(reference).catch(() => null);
        if (!info?.isFile()) throw new Error(`Missing desktop resource ${match[1]} referenced by ${path}`);
      }
    }
  }
  await scan(root);
}
