// The layout of the canvas, common to every device that opens this Studio. One entry per
// window and per project; the last change of each one wins. The zoom, the framing, the
// stacking order and the conversations never sent stay on their device. No DOM here: the
// server checks what it receives with the same code (lib/canvas-store.mjs).
import {
  FRAME,
  GAP,
  MAX_WINDOW,
  MIN_WINDOW,
  boundsOf,
  frameOf,
  freeSlot,
  overlaps,
  pathKey,
} from './canvas-layout.js';
import { isToolPanel } from './docking-layout.js';

const PAUSE = 700;
const SESSION = /^[A-Za-z0-9][A-Za-z0-9_-]{0,199}$/;
const path = (value) =>
  typeof value === 'string' && value && value.length <= 500 && !value.includes('\0') ? value : null;
const at = (value, min = -1e6, max = 1e6) =>
  Number.isFinite(value) ? Math.round(Math.min(max, Math.max(min, value))) : null;

/** What is shared of a window or a project, always written the same way; null when it stays local. */
export function cleanShared(key, raw) {
  const id = key.slice(2);
  const place = { x: at(raw?.x), y: at(raw?.y) };
  if (place.x === null || place.y === null) return null;
  const cwd = path(raw.cwd);
  if (key.startsWith('p:')) return cwd && pathKey(cwd) === id ? { cwd, ...place } : null;
  const rect = {
    ...place,
    w: at(raw.w, MIN_WINDOW.w, MAX_WINDOW.w),
    h: at(raw.h, MIN_WINDOW.h, MAX_WINDOW.h),
  };
  if (rect.w === null || rect.h === null) return null;
  if (key.startsWith('s:'))
    return SESSION.test(id) && cwd
      ? { cwd, execCwd: path(raw.execCwd), title: String(raw.title ?? '').slice(0, 500), ...rect }
      : null;
  if (!key.startsWith('t:') || !isToolPanel(id) || (raw.cwd && !cwd)) return null;
  if (raw.locked !== true) return { cwd: cwd || '', locked: false, target: null, ...rect };
  // Tied to a conversation that is not on the server yet: nobody else could show it.
  const { projectCwd, execCwd, sessionId } = raw.target || {};
  if (!path(projectCwd) || !SESSION.test(sessionId || '')) return null;
  return {
    cwd: cwd || '',
    locked: true,
    target: { projectCwd, execCwd: path(execCwd) || projectCwd, sessionId },
    ...rect,
  };
}
/** Without what this version cannot show, as a tool that Studio no longer has. */
export const cleanEntries = (entries) =>
  Object.fromEntries(
    Object.entries(entries).flatMap(([key, entry]) => {
      const value = entry.value && cleanShared(key, entry.value);
      return entry.value && !value ? [] : [[key, { ...entry, value }]];
    }),
  );

const keyOf = ({ tool, sessionId }) => (tool ? `t:${tool}` : sessionId ? `s:${sessionId}` : null);
const projectKey = (cwd) => `p:${pathKey(cwd)}`;
// Its title and its folder follow the conversation on each device: not a change of the layout.
const sign = (value) =>
  value &&
  JSON.stringify([
    value.x,
    value.y,
    value.w,
    value.h,
    pathKey(value.cwd),
    value.locked,
    value.target?.sessionId,
  ]);

/**
 * The document of the canvas with `keys` as the others have them. Drafts and order stay.
 * `loose`: what moves aside when two layouts joined for the first time lie over each other.
 */
export function mergeLayout(doc, keys, entries, loose = new Set()) {
  const projects = new Map(doc.projects.map((project) => [projectKey(project.cwd), project]));
  const items = new Map(doc.items.map((item) => [keyOf(item) || item.id, item]));
  for (const key of keys) {
    const value = entries[key]?.value;
    if (key.startsWith('p:')) {
      if (value && projects.has(key)) projects.set(key, value);
    } else if (!value) items.delete(key);
    else {
      const { cwd, x, y, w, h } = value;
      const known = items.get(key);
      const tool = key.startsWith('t:') ? key.slice(2) : null;
      items.set(key, {
        id: `c${Math.random().toString(36).slice(2)}${Math.random().toString(36).slice(2)}`,
        type: tool ? 'tool' : 'conversation',
        tool,
        sessionId: tool ? null : key.slice(2),
        nonce: null,
        execCwd: value.execCwd || null,
        gen: null,
        ...known,
        title: known?.title || value.title || '',
        cwd,
        x,
        y,
        w,
        h,
      });
    }
  }
  const used = new Map();
  for (const { cwd } of items.values()) {
    const key = projectKey(cwd);
    if (!cwd || used.has(key)) continue;
    const known = projects.get(key) || entries[key]?.value;
    used.set(key, known || { cwd, ...beside([...items.values()], projects) });
    projects.set(key, used.get(key));
  }
  const windowsOf = (project) => [...items.values()].filter(({ cwd }) => cwd && projectKey(cwd) === project);
  for (const [key, item] of items) {
    if (!loose.has(key) || !item.cwd) continue;
    const others = windowsOf(projectKey(item.cwd)).filter((other) => other !== item);
    if (others.some((other) => overlaps(item, other))) items.set(key, { ...item, ...freeSlot(others, item) });
  }
  const frame = (key) => {
    const { x, y, w, h } = frameOf(windowsOf(key));
    return { x: x + used.get(key).x, y: y + used.get(key).y, w, h };
  };
  for (const [key, { cwd }] of used) {
    if (!loose.has(key)) continue;
    const others = [...used.keys()].filter((other) => other !== key).map(frame);
    if (others.some((other) => overlaps(frame(key), other, GAP)))
      used.set(key, { cwd, ...beside([...items.values()], used) });
  }
  return { ...doc, projects: [...used.values()], items: [...items.values()] };
}
/** Of two layouts joined for the first time, what only the smaller one holds. */
function lesser(ours, theirs) {
  const [mine, other] = [
    Object.keys(ours).filter((key) => ours[key]),
    Object.keys(theirs).filter((key) => theirs[key].value),
  ];
  // Placed without the user, it does not count.
  const real = other.filter((key) => theirs[key].at);
  return new Set(
    real.length < mine.length ? other.filter((key) => !ours[key]) : mine.filter((key) => !theirs[key]?.value),
  );
}
/** A place for one more project: right of everything else. */
function beside(items, projects) {
  const box = boundsOf(
    items.flatMap(({ cwd, x, y, w, h }) => {
      const group = cwd ? projects.get(projectKey(cwd)) : { x: 0, y: 0 };
      return group ? [{ x: x + group.x, y: y + group.y, w, h }] : [];
    }),
  );
  return box
    ? { x: Math.round(box.x + box.w + FRAME.gap + FRAME.pad), y: Math.round(box.y) }
    : { x: 0, y: 0 };
}

/**
 * `read` gives the document of this device, `adopt` receives the one to show instead, if any,
 * after each exchange; `binding` and `bind` read and set what a tool is tied to, `busy` tells
 * that a window is held. `stored` is the last `record`, kept in the same document: an older
 * Studio drops it, and the next one starts again from the union of both layouts.
 */
export function createCanvasSync({ api, read, adopt, binding, bind, busy, readOnly, stored }) {
  // `entries`: the shared layout as last seen here. `pending`: what this device changed since.
  const fresh = (id = '') => ({ id, revision: 0, entries: {}, pending: {} });
  const usable = stored?.id && Number.isInteger(stored.revision) && stored.entries && stored.pending;
  let state = usable
    ? { ...stored, entries: cleanEntries(stored.entries), pending: cleanEntries(stored.pending) }
    : fresh();
  let running = null;
  let timer = 0;
  // Nothing leaves before the server has said who this device is.
  let started = false;
  const waiting = () => !readOnly() && Object.keys(state.pending).length > 0;

  function mine() {
    const doc = read();
    return Object.fromEntries(
      [
        ...doc.projects.map((project) => [projectKey(project.cwd), project]),
        ...doc.items.map((item) => [keyOf(item), item.tool ? { ...item, ...binding(item.tool) } : item]),
      ].flatMap(([key, value]) => (key ? [[key, cleanShared(key, value)]] : [])),
    );
  }
  /** Finds what changed here. An absence is never a removal: only `remove` is. */
  function note(when = Date.now()) {
    const now = mine();
    const { entries, pending } = state;
    for (const [key, value] of Object.entries(now)) {
      if (!value || sign(value) === sign(entries[key]?.value)) delete pending[key];
      else if (sign(value) !== sign(pending[key]?.value)) pending[key] = { value, at: when };
    }
    for (const key of Object.keys(pending)) if (pending[key].value && !(key in now)) delete pending[key];
    if (readOnly()) state.pending = {};
    return now;
  }
  /** Windows gone from here without having been removed. */
  const lost = (now) =>
    Object.keys(state.entries).filter(
      (key) => state.entries[key].value && !key.startsWith('p:') && !(key in now) && !state.pending[key],
    );
  const pause = () => new Promise((done) => setTimeout(done, 200));

  async function turn() {
    while (busy()) await pause();
    note();
    // The first time, reads before it writes anything.
    const sent = state.id ? { ...state.pending } : {};
    const { id, revision: since } = state;
    const changes = Object.entries(sent).map(([key, { value, at }]) => ({
      key,
      value,
      seen: state.entries[key]?.rev ?? null,
      // An age and not a time: the clocks of two devices never agree. Null for what was
      // placed without the user, which gives way to a real layout.
      age: at ? Math.max(0, Date.now() - at) : null,
    }));
    const reply = changes.length
      ? await api('/api/canvas', { method: 'PATCH', body: { id, since, changes } })
      : await api(`/api/canvas?${new URLSearchParams({ id, since })}`);
    while (busy()) await pause();
    take(reply, sent);
  }
  function take(reply, sent) {
    // Never met, or put back from a copy: both layouts are joined.
    const first = reply.id !== state.id || reply.revision < state.revision;
    if (first) state = fresh(reply.id);
    const now = note();
    const { entries, pending } = state;
    const changed = new Set();
    const loose = first ? lesser(now, reply.entries) : new Set();
    for (const [key, { rev, at, value }] of Object.entries(reply.entries)) {
      const own = pending[key];
      entries[key] = { rev, value };
      // Kept here: what the others only removed or placed by themselves, the first time;
      // then what was changed again while the answer was on its way.
      if (own && (first ? !value || !at : value && own.at !== sent[key]?.at)) continue;
      delete pending[key];
      changed.add(key);
    }
    // Refused, as beyond the limit: not asked again until it changes.
    for (const key of Object.keys(sent))
      if (!reply.entries[key] && pending[key]?.at === sent[key].at) {
        entries[key] = { rev: entries[key]?.rev, value: sent[key].value };
        delete pending[key];
      }
    for (const key of lost(now)) changed.add(key);
    for (const key of changed)
      if (key.startsWith('t:') && entries[key].value && !bind(key.slice(2), entries[key].value))
        changed.delete(key);
    state.revision = reply.revision;
    adopt(changed.size ? mergeLayout(read(), changed, entries, loose) : null);
    // What this device shows otherwise by itself is not a change to send: two of them would
    // answer each other for ever.
    const shown = mine();
    for (const key of changed)
      if (shown[key] && entries[key].value && !loose.has(key)) {
        entries[key].value = shown[key];
        delete pending[key];
      }
    note();
  }
  function sync() {
    clearTimeout(timer);
    running ||= (async () => {
      // The answer can leave something to send, as after the first one.
      for (let turns = 0; turns < 3; turns++) {
        await turn();
        if (!waiting()) return;
      }
    })()
      .catch(() => {}) // Offline: the next reading of the overview tries again.
      .finally(() => (running = null));
    return running;
  }
  return {
    sync,
    /** No device has placed anything yet. */
    get vacant() {
      return !!state.id && !state.revision;
    },
    /** What was just placed without the user gives way to a real layout. */
    automatic: () => void note(0),
    /** What to store with the document; the changes are sent after a short pause. */
    record() {
      note();
      if (started && waiting()) {
        clearTimeout(timer);
        timer = setTimeout(sync, PAUSE);
      }
      return readOnly() ? undefined : state;
    },
    /** `head`: the shared layout as announced with the overview. */
    check(head) {
      if (!head || busy()) return;
      started = true;
      const now = note();
      if (head.id !== state.id || head.revision !== state.revision || waiting() || lost(now).length) void sync();
    },
    remove(item) {
      const key = keyOf(item);
      if (key) state.pending[key] = { value: null, at: Date.now() };
    },
  };
}
