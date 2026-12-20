import { cp, mkdir, readFile, rename, rm, lstat, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { homedir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { rememberLaunch } from '../lib/desktop-retention.mjs';
import { fileURLToPath } from 'node:url';
import { startServer } from './start-server.mjs';
import { acquireLock, probeHealth, parsePort, isDirectInvocation } from './launcher-common.mjs';
import { quickComponentReceipt, selectedEnvironment } from '../lib/desktop-components.mjs';

const resources = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const importedFiles = ['workspace.json', 'subagent-defaults.json', 'lan-access.json', 'attachments'];

export async function importLegacyData(sourceRoot, dataDir) {
  const source = resolve(sourceRoot, '.local');
  if (!existsSync(join(sourceRoot, 'server.mjs')) || !existsSync(join(source, 'workspace.json')))
    throw new Error(
      'Cette installation ne contient pas les données du Studio. / Studio data not found in this installation.',
    );
  const staging = `${dataDir}.import-${randomUUID()}`;
  try {
    await mkdir(staging, { recursive: true });
    for (const name of importedFiles) {
      const path = join(source, name);
      if (!existsSync(path)) continue;
      await cp(path, join(staging, name), {
        recursive: true,
        filter: async (entry) => {
          if ((await lstat(entry)).isSymbolicLink())
            throw new Error(
              'Un lien symbolique empêche la copie des données. / Cannot import symbolic links.',
            );
          return true;
        },
      });
    }
    await writeFile(
      join(staging, 'desktop-import.json'),
      JSON.stringify({ source: sourceRoot, importedAt: new Date().toISOString() }),
    );
    await rename(staging, dataDir);
  } finally {
    if (dirname(staging) === dirname(resolve(dataDir))) await rm(staging, { recursive: true, force: true });
  }
}

export async function startDesktop(
  {
    resourceDir = resources,
    dataRoot,
    port = 3088,
    legacyRoot,
    env = process.env,
    allowUnconfigured = false,
    nativeBootstrap,
  },
  deps = {},
) {
  port = parsePort(port);
  dataRoot = resolve(dataRoot);
  const versions = join(dataRoot, 'versions');
  const info = await lstat(versions).catch((error) => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (info && (!info.isDirectory() || info.isSymbolicLink()))
    throw new Error('Invalid legacy desktop resource directory');
  const probe = deps.probe || probeHealth;
  const initial = await probe(port);
  // Never attach Desktop to a backend that could silently launch a headless target.
  const reused = async (health) => {
    if (health?.nativeBrowserOnly !== true) throw new Error(
      'Ce serveur ne prend pas en charge le navigateur natif exclusif. Laissez ses tâches finir puis arrêtez-le avant de relancer Studio Desktop. / This server does not enforce a native-only browser. Let its runs finish, then stop it and start Studio Desktop again.',
    );
    // Read-only metadata, no engine probe or download on warm reuse.
    const manifest = await readFile(join(resourceDir, 'desktop-resource.json'), 'utf8')
      .then(JSON.parse)
      .catch(() => null);
    return {
      port,
      reused: true,
      pid: health.pid,
      version: health.version,
      ...(manifest?.version && manifest.version !== health.version ? { showUpdates: true } : {}),
    };
  };
  if (initial.state === 'ready') return reused(initial.health);
  if (initial.state !== 'absent')
    throw new Error(
      'Le port du Studio est occupé par un autre service. / Studio port is occupied by another service.',
    );
  await mkdir(dataRoot, { recursive: true });
  // Cold cheap gate (no exec/download): valid receipt starts immediately.
  // Missing/changed/explicit mismatch throws components_required:* so the
  // launcher runs full diagnose only when setup is actually necessary.
  // Warm reuse above never reaches this gate. Explicit Later/background
  // passes allowUnconfigured to open Studio anyway (agents report setup).
  if (!allowUnconfigured) {
    const receipt = await (deps.quickReceipt || quickComponentReceipt)({ dataRoot, env });
    if (!receipt.ok) throw new Error(`components_required:${receipt.reason || 'missing'}`);
  }
  const release = await acquireLock({ lock: join(dataRoot, 'desktop-setup.lock') });
  try {
    const current = await probe(port);
    if (current.state === 'ready') return reused(current.health);
    if (current.state !== 'absent')
      throw new Error('Le port du Studio est occupé. / Studio port is occupied.');
    const manifest = JSON.parse(await readFile(join(resourceDir, 'desktop-resource.json'), 'utf8'));
    if (!/^[a-f0-9]{64}$/.test(manifest.identity)) throw new Error('Invalid desktop resource manifest');
    const generation = join(versions, manifest.identity);
    await mkdir(versions, { recursive: true });
    if (!existsSync(join(generation, 'ready.json'))) {
      const staging = join(versions, `${manifest.identity}.tmp-${randomUUID()}`);
      try {
        await mkdir(staging);
        await cp(join(resourceDir, 'studio'), join(staging, 'studio'), { recursive: true });
        await cp(join(resourceDir, 'node.exe'), join(staging, 'node.exe'));
        await writeFile(join(staging, 'ready.json'), JSON.stringify(manifest));
        await rename(staging, generation);
      } finally {
        if (resolve(staging).startsWith(resolve(versions) + sep))
          await rm(staging, { recursive: true, force: true });
      }
    }
    const dataDir = join(dataRoot, 'data');
    if (!existsSync(dataDir) && legacyRoot) await importLegacyData(resolve(legacyRoot), dataDir);
    const childEnv = {
      ...(await selectedEnvironment(dataRoot, env)),
      PRIME_AGENT_GUI_DATA_DIR: dataDir,
      PRIME_AGENT_GUI_KERNEL_ROOT: dataRoot,
      PRIME_AGENT_GUI_INITIAL_CWD: homedir(),
      PATH: `${generation}${process.platform === 'win32' ? ';' : ':'}${env.PATH || ''}`,
    };
    const result = await (deps.start || startServer)({
      root: join(generation, 'studio'),
      node: join(generation, 'node.exe'),
      port,
      env: childEnv,
      nativeBootstrap,
      // Cold desktop health can take longer than the standalone launcher's 18 s.
      // The shell cannot authenticate until the launcher confirms PID and instance.
      timeout: 60000,
    });
    // A standalone server may have won the port race after either probe above.
    if (result.reused) return reused((await probe(port)).health);
    if (result.reused === false) await rememberLaunch(versions, manifest.identity).catch(() => {});
    return result;
  } finally {
    await release();
  }
}

// Only the shell's inherited stdin may supply proofs, including during a managed restart.
export async function readNativeStdin(args, input = process.stdin) {
  delete args.nativeBootstrap;
  if (args.nativeStdin !== true) return;
  const chunks = [];
  let size = 0;
  for await (const chunk of input) {
    if ((size += chunk.length) > 1024) throw new Error('Invalid desktop bootstrap');
    chunks.push(chunk);
  }
  // JSON.parse errors can include the secret input.
  try { args.nativeBootstrap = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw new Error('Invalid desktop bootstrap'); }
}

if (isDirectInvocation(import.meta.url)) {
  try {
    const args = JSON.parse(process.argv[2] || '{}');
    if (typeof args.dataRoot !== 'string' || !args.dataRoot)
      throw new Error('Desktop data directory missing');
    await readNativeStdin(args);
    const result = await startDesktop(args);
    process.stdout.write(JSON.stringify(result));
  } catch (error) {
    process.stderr.write(error.message);
    process.exitCode = 1;
  }
}
