// Only desktop program copies live here. Never infer ownership from a directory's age alone.
import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { lstat, open, readFile, readdir, rename, rm } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { acquireLock, isDirectInvocation, writeJson } from '../scripts/launcher-common.mjs';

const identity = /^[a-f0-9]{64}$/;
const recent = '.recent.json';
const studioFiles = ['LICENSE', 'index.html', 'package.json', 'package-lock.json', 'server.mjs'];
const studioDirs = ['assets', 'lib', 'node_modules', 'public', 'runtime', 'scripts'];
// The versions before the Rust engine do not have it.
const engineDir = 'engine';

async function jsonFile(path) {
  const info = await lstat(path);
  if (!info.isFile() || info.nlink !== 1 || info.size > 65536) throw new Error('Unexpected metadata');
  return JSON.parse(await readFile(path, 'utf8'));
}

async function validRoot(versions) {
  return basename(versions) === 'versions' && (await lstat(dirname(versions))).isDirectory() &&
    (await lstat(versions)).isDirectory();
}

async function inspectCopy(versions, id) {
  const dir = join(versions, id);
  if (!identity.test(id) || !(await lstat(dir)).isDirectory()) return;
  const ready = await jsonFile(join(dir, 'ready.json'));
  if (ready.identity !== id || !/^\d+\.\d+\.\d+(?:-(?:beta|dev)\.\d+(?:\.local\.\d+)?)?$/.test(ready.version) ||
      !/^v\d+\.\d+\.\d+$/.test(ready.node)) return;
  const studio = join(dir, 'studio');
  if (!(await lstat(studio)).isDirectory() || !(await lstat(join(dir, 'node.exe'))).isFile()) return;
  const pkg = await jsonFile(join(studio, 'package.json'));
  if (pkg.name !== 'prime-agent-studio' || pkg.version !== ready.version) return;
  const files = await readdir(dir);
  if (files.some((name) => !['ready.json', 'studio', 'node.exe'].includes(name) &&
      !(name === 'repair-2.8.1.json' && ready.version === '2.8.0'))) return;
  const entries = await readdir(studio, { withFileTypes: true });
  const expected = studioFiles.length + studioDirs.length + Number(entries.some(({ name }) => name === engineDir));
  if (entries.length !== expected || !entries.every((entry) =>
    (entry.isFile() && studioFiles.includes(entry.name)) ||
    (entry.isDirectory() && [...studioDirs, engineDir].includes(entry.name)))) return;
  return { id, time: (await lstat(join(dir, 'ready.json'))).mtimeMs };
}

// A junction, a transcript or user storage anywhere inside a bundle disqualifies the whole copy.
async function programOnly(dir) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (/^(?:\.prime|\.local|data|sessions?|session-artifacts|attachments|conversations?|workspace\.json)$|\.(?:jsonl|sqlite3?|db|pastudio)$/i.test(entry.name)) return false;
    if (entry.isDirectory()) {
      if (!(await programOnly(join(dir, entry.name)))) return false;
    } else if (!entry.isFile()) return false;
  }
  return true;
}

// What the versions before 6 ran their agents with. Not engine/cache/uv: the agents still use it.
const oldEngine = [
  '.local/kernel-venv', '.local/kernel-ready.json', 'engine/python', 'engine/uv', 'engine/npm',
  'engine/cache/npm', 'engine/staging', 'engine/installation.json', 'engine/prepared.json', 'engine/prime-agent',
];
const hasOldEngine = (root) => existsSync(join(root, oldEngine.at(-1)));

/** Refuses when one of these programs runs: Windows then denies this open. Nothing is written. */
async function refuseRunning(folder, program) {
  for (const name of await readdir(folder).catch(() => [])) {
    const path = join(folder, name, program);
    if (existsSync(path)) await (await open(path, 'r+')).close();
  }
}

/** Goes with the last copy of Studio that needs it: until then, going back to that version works. */
export async function pruneOldEngine(versions) {
  const root = dirname(versions);
  if (!(await validRoot(versions)) || !hasOldEngine(root)) return;
  const copies = (await readdir(versions)).filter((id) => identity.test(id));
  if (!copies.length || copies.some((id) => !existsSync(join(versions, id, 'studio', engineDir)))) return;
  // A Python that an agent left running: the next launch tries again.
  await refuseRunning(join(root, 'engine/python'), 'python.exe');
  await refuseRunning(join(root, '.local/kernel-venv'), 'Scripts/python.exe');
  for (const name of oldEngine) {
    const path = join(root, name);
    const retired = `${path}.retired-${randomUUID()}`;
    await rename(path, retired).catch((error) => { if (error.code !== 'ENOENT') throw error; });
    await rm(retired, { recursive: true, force: true, maxRetries: 2 });
  }
}

// Get only generation ids, not command lines. Require the running worker itself as a positive control.
async function inUse(current) {
  if (process.platform !== 'win32') throw new Error('No process inventory');
  const { stdout } = await promisify(execFile)(
    join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe'),
    ['-NoProfile', '-NonInteractive', '-Command', String.raw`
      $ErrorActionPreference = 'Stop'
      Get-CimInstance Win32_Process | ForEach-Object {
        [regex]::Matches("$($_.ExecutablePath) $($_.CommandLine)", '(?i)[\\/]versions[\\/]([a-f0-9]{64})[\\/]') |
          ForEach-Object { $_.Groups[1].Value.ToLowerInvariant() }
      }`],
    { windowsHide: true, timeout: 10000 },
  );
  const active = new Set(stdout.trim().split(/\s+/));
  if (!active.has(current)) throw new Error('Incomplete process inventory');
  return active;
}

// Called under desktop-setup.lock, after the new server has answered with the expected PID and instance.
export async function rememberLaunch(versions, current, launch = spawn) {
  if (!(await validRoot(versions)) || !(await inspectCopy(versions, current))) return;
  const state = join(versions, recent);
  const previous = await jsonFile(state).catch((e) => { if (e.code !== 'ENOENT') throw e; });
  if (previous !== undefined && (!identity.test(previous?.current) ||
      (previous.previous !== undefined && !identity.test(previous.previous)))) return;
  const ids = (await readdir(versions)).filter((id) => identity.test(id) && id !== current);
  let last = previous?.current === current ? previous.previous : previous?.current;
  if (!ids.includes(last)) {
    // First launch after upgrading from a release without a successful-start record.
    const copies = await Promise.all(ids.map((id) => inspectCopy(versions, id).catch(() => null)));
    last = copies.filter(Boolean).sort((a, b) => b.time - a.time)[0]?.id;
  }
  if (previous?.current !== current || previous?.previous !== last) await writeJson(state, { current, previous: last });
  if (process.platform !== 'win32' || ((!last || ids.length < 2) && !hasOldEngine(dirname(versions)))) return;
  // Run outside the launcher's response path. No inherited pipes, credentials or user data arguments.
  const dir = join(versions, current);
  const child = launch(join(dir, 'node.exe'), [join(dir, 'studio/lib/desktop-retention.mjs')], {
    cwd: dir, windowsHide: true, detached: true, stdio: 'ignore',
    env: { SystemRoot: process.env.SystemRoot, TEMP: process.env.TEMP },
  });
  child.on('error', () => {});
  child.unref();
}

export async function pruneCopies(versions, current, inventory = inUse) {
  if (!(await validRoot(versions)) || !(await inspectCopy(versions, current))) return;
  const state = join(versions, recent);
  const record = await jsonFile(state);
  if (record.current !== current || !identity.test(record.previous) || record.previous === current ||
      !(await inspectCopy(versions, record.previous))) return;
  const active = await inventory(current);
  for (const id of await readdir(versions)) {
    if (!identity.test(id) || id === current || id === record.previous || active.has(id)) continue;
    const dir = join(versions, id);
    const retired = join(versions, `${id}.retired-${randomUUID()}`);
    try {
      if (!(await inspectCopy(versions, id)) || !(await programOnly(dir))) continue;
      // A concurrent rollback must win. Hold the launch lock only for the atomic move, not the recursive delete.
      const release = await acquireLock({ lock: join(dirname(versions), 'desktop-setup.lock') }, { timeout: 500 });
      try {
        if (!(await validRoot(versions))) return;
        const latest = await jsonFile(state);
        if (latest.current !== current || latest.previous !== record.previous) return;
        // CIM may miss another Windows session or a launch after the snapshot.
        // Windows also blocks renaming the parent while our own handle is open.
        if (!(await inspectCopy(versions, id))) continue;
        const image = await open(join(dir, 'node.exe'), 'r+');
        await image.close(); // No writes: a running executable denies this open.
        await rename(dir, retired);
      } finally {
        await release();
      }
      await rm(retired, { recursive: true, maxRetries: 2 });
    } catch { /* Incomplete, inaccessible or in use: never force removal. */ }
  }
}

if (isDirectInvocation(import.meta.url)) {
  // The worker takes no paths from the command line or environment.
  const self = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
  if (process.platform === 'win32' && resolve(process.execPath).toLowerCase() === join(self, 'node.exe').toLowerCase()) {
    await pruneCopies(dirname(self), basename(self)).catch(() => {});
    await pruneOldEngine(dirname(self)).catch(() => {});
  }
}
