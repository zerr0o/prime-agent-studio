// The layout of the canvas, common to every device: the other half of public/canvas-sync.js.
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { MAX_ITEMS, pathKey } from '../public/canvas-layout.js';
import { cleanShared } from '../public/canvas-sync.js';
import { HttpError } from './store.mjs';

// Removed windows, and projects without a window, kept for the devices that come back later.
const MAX_KEPT = 1000;

export function createCanvasStore(dataDir, now = Date.now) {
  const file = join(dataDir, 'canvas-layout.json');
  let loaded = null;
  let writes = Promise.resolve();
  function load() {
    loaded ||= read().catch((error) => {
      loaded = null;
      throw error;
    });
    return loaded;
  }
  async function read() {
    try {
      const { id, revision, entries } = JSON.parse(await readFile(file, 'utf8'));
      if (typeof id !== 'string' || !Number.isInteger(revision)) throw new SyntaxError('unexpected content');
      const kept = Object.entries(entries).flatMap(([key, { rev, at, value }]) => {
        const clean = value && cleanShared(key, value);
        return value && !clean ? [] : [[key, { rev, at, value: clean }]];
      });
      return { id, revision, entries: Object.fromEntries(kept) };
    } catch (error) {
      // Under another identity, every device joins its own layout to this empty one again.
      if (error.code && error.code !== 'ENOENT') throw error;
      if (!error.code) {
        console.warn(`[canvas] layout set aside: ${error.message}`);
        await rename(file, `${file}.bad`);
      }
      return { id: randomUUID(), revision: 0, entries: {} };
    }
  }
  /** What a device that knows `since` has not seen. */
  function news({ id, revision, entries }, known) {
    const since = known.id === id && known.since <= revision ? Number(known.since) || 0 : 0;
    const fresh = Object.entries(entries).filter(([, { rev }]) => rev > since);
    return { id, revision, entries: Object.fromEntries(fresh) };
  }
  function apply(doc, changes) {
    const entries = new Map(Object.entries(doc.entries));
    const rev = doc.revision + 1;
    let windows = [...entries].filter(([key, { value }]) => value && !key.startsWith('p:')).length;
    let changed = false;
    for (const { key, value: raw, seen, age } of changes) {
      if (typeof key !== 'string') continue;
      const value = raw && cleanShared(key, raw);
      const known = entries.get(key);
      // The place of a project outlives its last window.
      if (raw ? !value : !known?.value || key.startsWith('p:')) continue;
      const at = Number.isFinite(age) ? now() - Math.max(0, age) : 0;
      // Changed elsewhere since this device last looked: a removal stays, the last change
      // wins, and so does what was already there for a device that did not know it.
      if (known && known.rev !== seen) {
        if (known.value ? known.at > (seen ? at : 0) : seen) continue;
      }
      if (!key.startsWith('p:')) {
        if (value && !known?.value && windows >= MAX_ITEMS) continue;
        windows += !!value - !!known?.value;
      }
      entries.set(key, { rev, at, value });
      changed = true;
    }
    if (!changed) return doc;
    const live = new Set([...entries.values()].map(({ value }) => value?.w && `p:${pathKey(value.cwd)}`));
    const idle = [...entries].filter(
      ([key, { value }]) => !value || (key.startsWith('p:') && !live.has(key)),
    );
    for (const [key] of idle.sort((a, b) => b[1].rev - a[1].rev).slice(MAX_KEPT)) entries.delete(key);
    return { id: doc.id, revision: rev, entries: Object.fromEntries(entries) };
  }
  return {
    async head() {
      const { id, revision } = await load();
      return { id, revision };
    },
    read: async (known) => news(await load(), known),
    /** Applies the changes of a device, and answers what the others changed. */
    async patch({ id, since, changes }) {
      if (!Array.isArray(changes) || changes.length > MAX_KEPT || changes.some((change) => !change))
        throw new HttpError(400, 'Invalid canvas layout.');
      const save = writes.then(async () => {
        const doc = await load();
        // It knows another layout, or a later one than this copy put back: it reads this one first.
        const next = id === doc.id && since <= doc.revision ? apply(doc, changes) : doc;
        if (next === doc) return doc;
        await mkdir(dataDir, { recursive: true });
        await writeFile(`${file}.tmp`, JSON.stringify(next), 'utf8');
        await rename(`${file}.tmp`, file);
        loaded = Promise.resolve(next);
        return next;
      });
      writes = save.catch(() => {});
      return news(await save, { id, since });
    },
  };
}
