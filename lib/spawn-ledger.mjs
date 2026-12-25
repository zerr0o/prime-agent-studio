import { createHash } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { mkdir, open, readdir, readFile, stat } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { cwdKey, plainPath } from './store.mjs';

// The engine records in rlm-ledger/ which conversation started which sub-agent: one file per
// folder of conversations, one line per event. Studio reads it for the Agents tab, and writes in
// it the sub-agents of an imported project.
const folderOf = (agentHome) => join(agentHome, 'rlm-ledger');
const samePath = (a, b) => cwdKey(plainPath(a)) === cwdKey(plainPath(b));

/** The Rust engine writes Windows paths in their extended form. */
function extended(path) {
  if (process.platform !== 'win32' || path.startsWith('\\\\?\\')) return path;
  return path.startsWith('\\\\') ? `\\\\?\\UNC\\${path.slice(2)}` : `\\\\?\\${path}`;
}
/** The real path, or the one of the closest folder that exists. */
function realPath(path) {
  const missing = [];
  for (let existing = resolve(plainPath(path)); ; existing = dirname(existing)) {
    try {
      return extended(join(realpathSync.native(existing), ...missing));
    } catch {
      if (dirname(existing) === existing) return extended(resolve(path));
      missing.unshift(basename(existing));
    }
  }
}
const ledgerPath = (agentHome, sessionDir) =>
  join(folderOf(agentHome), `${createHash('sha256').update(realPath(sessionDir)).digest('hex').slice(0, 16)}.jsonl`);

async function readRows(file) {
  const rows = [];
  for (const line of (await readFile(file, 'utf8')).split('\n')) {
    try {
      if (line.trim()) rows.push(JSON.parse(line));
    } catch {
      // The last line can still be in flight.
    }
  }
  return rows;
}

/** The rows of every file about this folder, by file. */
async function readLedgers(agentHome, sessionDir) {
  const found = new Map();
  for (const name of await readdir(folderOf(agentHome)).catch(() => [])) {
    if (!name.endsWith('.jsonl')) continue;
    const file = join(folderOf(agentHome), name);
    const rows = await readRows(file);
    const meta = rows.find((row) => row.op === 'meta');
    if (!meta || samePath(meta.sessionsDir, sessionDir)) found.set(file, rows);
  }
  return found;
}

/** The delegations of this folder whose two conversations still exist. */
export async function readSpawnEdges(agentHome, sessionDir) {
  const edges = new Map();
  for (const rows of (await readLedgers(agentHome, sessionDir)).values())
    for (const row of rows) {
      if (!row.child) continue;
      const child = plainPath(row.child);
      if (row.op === 'spawn') edges.set(child, { ...row, child, parent: plainPath(row.parent) });
      else if (row.op === 'rename' && edges.has(child)) edges.get(child).name = row.name;
      else if (row.op === 'delete') edges.delete(child);
    }
  const exists = (path) =>
    stat(path).then(
      (info) => info.isFile(),
      () => false,
    );
  const alive = await Promise.all(
    [...edges.values()].map(async (edge) => (await exists(edge.child)) && (await exists(edge.parent))),
  );
  return [...edges.values()].filter((_edge, index) => alive[index]);
}

async function append(file, sessionDir, rows) {
  await mkdir(dirname(file), { recursive: true });
  const handle = await open(file, 'a+');
  try {
    const { size } = await handle.stat();
    const at = new Date().toISOString();
    const lines = rows.map((row) => JSON.stringify({ v: 1, at, ...row }) + '\n');
    if (!size) lines.unshift(JSON.stringify({ v: 1, op: 'meta', at, sessionsDir: realPath(sessionDir) }) + '\n');
    // After a crash, the last line can lack its end.
    else if ((await handle.read(Buffer.alloc(1), 0, 1, size - 1)).buffer[0] !== 10) lines.unshift('\n');
    await handle.appendFile(lines.join(''));
    await handle.sync();
  } finally {
    await handle.close();
  }
}

/** The record of the engine, to add sub-agents to it. */
export function createSpawnLedger(agentHome, sessionDir) {
  const file = ledgerPath(agentHome, sessionDir);
  return {
    ledgerPath: file,
    liveEdges: () => readSpawnEdges(agentHome, sessionDir),
    async appendSpawn({ childId, parent, child, depth, name }) {
      const other = (await readSpawnEdges(agentHome, sessionDir)).find((edge) => samePath(edge.child, child));
      if (other && other.childId !== childId) throw new Error(`This conversation already belongs to ${other.childId}.`);
      const row = { op: 'spawn', childId, parent: realPath(parent), child: realPath(child), depth, name };
      await append(file, sessionDir, [row]);
    },
    appendDelete: ({ childId, child, reason }) =>
      append(file, sessionDir, [{ op: 'delete', childId, child: realPath(child), reason }]),
    async flush() {},
  };
}

/**
 * The engine before Rust wrote plain Windows paths, in a file of another name: the Rust engine
 * would not know the sub-agents of older conversations. Copies what is missing, before it starts.
 */
export async function takeOverLedger(agentHome, sessionDir) {
  const file = ledgerPath(agentHome, sessionDir);
  const ledgers = await readLedgers(agentHome, sessionDir);
  const keyOf = ({ op, childId, child, name, reason }) =>
    [op, childId, cwdKey(plainPath(child || '')), name, reason].join('\0');
  const known = new Set((ledgers.get(file) || []).map(keyOf));
  ledgers.delete(file);
  const missing = [...ledgers.values()]
    .flat()
    .filter((row) => row.op !== 'meta' && row.child && !known.has(keyOf(row)))
    .map((row) => ({
      ...row,
      child: extended(row.child),
      ...(row.parent ? { parent: extended(row.parent) } : {}),
    }));
  if (missing.length) await append(file, sessionDir, missing);
  return missing.length;
}
