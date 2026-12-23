// Pure geometry of the Canvas mode: camera, zoom levels, project frames, free
// slots and the saved document. No DOM here; the controller is canvas.js.
export const CANVAS_VERSION = 1;
export const MIN_ZOOM = 0.04;
export const MAX_ZOOM = 2;
// Leaves the neighbours visible on both sides of a window centred at 100 %.
export const WINDOW_SIZE = { w: 720, h: 700 };
// Real windows on screen at once, the closest to the centre. The others stay cards.
export const MAX_LIVE = 40;
export const MIN_WINDOW = { w: 380, h: 320 };
export const MAX_WINDOW = { w: 1800, h: 1600 };
export const GAP = 28;
export const FRAME = { pad: 32, head: 64, gap: 120 };
export const MAX_ITEMS = 400;
// Tools join the canvas in a later step, optionally tied to an item by `link`.
export const ITEM_TYPES = ['conversation'];

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
export const clampZoom = (z) => clamp(z, MIN_ZOOM, MAX_ZOOM);
export const pathKey = (value) =>
  String(value || '')
    .replaceAll('\\', '/')
    .replace(/\/$/, '')
    .toLowerCase();

// The camera is the transform of the world: screen = world * z + { x, y }.
export const toWorld = (camera, x, y) => ({ x: (x - camera.x) / camera.z, y: (y - camera.y) / camera.z });
export function zoomAt(camera, x, y, z) {
  const next = clampZoom(z);
  const point = toWorld(camera, x, y);
  return { x: x - point.x * next, y: y - point.y * next, z: next };
}
// `top` is the band kept free for the mode button.
export function fitRect(rect, view, { margin = 32, top = 68, max = 1 } = {}) {
  if (!rect || !(view.w > 0) || !(view.h > 0)) return { x: 0, y: 0, z: 1 };
  const w = Math.max(1, view.w - margin * 2);
  const h = Math.max(1, view.h - top - margin);
  const z = clampZoom(Math.min(max, w / rect.w, h / rect.h));
  const camera = centerOn(rect, view, z);
  return { ...camera, y: camera.y + (top - margin) / 2 };
}
export const centerOn = (rect, view, z) => ({
  x: view.w / 2 - (rect.x + rect.w / 2) * z,
  y: view.h / 2 - (rect.y + rect.h / 2) * z,
  z,
});
// Straight zoom: the point that both framings show at the same place never
// moves, so the whole flight reads as one gesture.
export function mixCamera(from, to, t) {
  const z = Math.exp(Math.log(from.z) + (Math.log(to.z) - Math.log(from.z)) * t);
  const span = to.z - from.z;
  const k = Math.abs(span) < 1e-4 ? t : (z - from.z) / span;
  return { x: from.x + (to.x - from.x) * k, y: from.y + (to.y - from.y) * k, z };
}
export const sameCamera = (a, b) =>
  !!a && !!b && Math.abs(a.x - b.x) < 2 && Math.abs(a.y - b.y) < 2 && Math.abs(a.z / b.z - 1) < 0.005;

// near: real windows. mid: cards. far: one summary per project. A level is only
// left once its limit is passed by 8 %, so the display never flickers.
const LEVELS = ['far', 'mid', 'near'];
const LIMITS = [0.2, 0.6];
export function levelFor(z, previous) {
  let index = LIMITS.filter((limit) => z >= limit).length;
  const before = LEVELS.indexOf(previous);
  if (before >= 0 && Math.abs(before - index) === 1) {
    const limit = LIMITS[Math.min(before, index)];
    if (z > limit * 0.92 && z < limit * 1.08) index = before;
  }
  return LEVELS[index];
}
// Texts of the cards grow by half octaves, against the zoom, to stay readable.
export function textScale(z, previous) {
  const ideal = Math.max(0, 2 * Math.log2(1 / z));
  const before = previous ? 2 * Math.log2(previous) : NaN;
  return Math.abs(ideal - before) < 0.65 ? previous : 2 ** (Math.round(ideal) / 2);
}

/** Resizes from any edge or corner: `edges` is a mix of n, s, e and w. */
export function resizeRect(rect, edges, dx, dy) {
  const west = edges.includes('w');
  const north = edges.includes('n');
  const w =
    west || edges.includes('e') ? clamp(rect.w + (west ? -dx : dx), MIN_WINDOW.w, MAX_WINDOW.w) : rect.w;
  const h =
    north || edges.includes('s') ? clamp(rect.h + (north ? -dy : dy), MIN_WINDOW.h, MAX_WINDOW.h) : rect.h;
  return { x: west ? rect.x + rect.w - w : rect.x, y: north ? rect.y + rect.h - h : rect.y, w, h };
}

/** Which windows deserve a real conversation: in view, closest first. */
export function pickLive(rects, view, max = MAX_LIVE) {
  const x = view.x + view.w / 2;
  const y = view.y + view.h / 2;
  const away = (rect) => {
    const dx = Math.max(rect.x - x, 0, x - rect.x - rect.w);
    const dy = Math.max(rect.y - y, 0, y - rect.y - rect.h);
    return Math.hypot(dx, dy);
  };
  return rects
    .map((rect, index) => ({ index, away: away(rect), shown: overlaps(rect, view) }))
    .filter((entry) => entry.shown)
    .sort((a, b) => a.away - b.away)
    .slice(0, max)
    .map((entry) => entry.index);
}

export const overlaps = (a, b, gap = 0) =>
  a.x < b.x + b.w + gap && b.x < a.x + a.w + gap && a.y < b.y + b.h + gap && b.y < a.y + a.h + gap;
export function boundsOf(rects) {
  let left = Infinity,
    top = Infinity,
    right = -Infinity,
    bottom = -Infinity;
  for (const rect of rects) {
    left = Math.min(left, rect.x);
    top = Math.min(top, rect.y);
    right = Math.max(right, rect.x + rect.w);
    bottom = Math.max(bottom, rect.y + rect.h);
  }
  return left === Infinity ? null : { x: left, y: top, w: right - left, h: bottom - top };
}
/** Frame of a project around its windows, title band included. */
export function frameOf(rects) {
  const box = boundsOf(rects);
  return (
    box && {
      x: box.x - FRAME.pad,
      y: box.y - FRAME.head,
      w: box.w + FRAME.pad * 2,
      h: box.h + FRAME.head + FRAME.pad,
    }
  );
}

/**
 * Free place for a new rectangle, next to the ones already there and never on
 * top of them. A place inside the current outline wins, then the one that keeps
 * the group most compact. `blocked` refuses a place (another project there).
 */
export function freeSlot(rects, size, { gap = GAP, blocked = null } = {}) {
  if (!rects.length) return { x: 0, y: 0 };
  const outline = boundsOf(rects);
  const xs = new Set([outline.x]);
  const ys = new Set([outline.y]);
  for (const rect of rects) {
    xs.add(rect.x)
      .add(rect.x + rect.w + gap)
      .add(rect.x - size.w - gap);
    ys.add(rect.y)
      .add(rect.y + rect.h + gap)
      .add(rect.y - size.h - gap);
  }
  let best = null;
  for (const x of xs)
    for (const y of ys) {
      const slot = { x, y, w: size.w, h: size.h };
      const grown = boundsOf([outline, slot]);
      const side = Math.max(grown.w / 1.45, grown.h);
      const before = x < outline.x || y < outline.y ? 1 : 0;
      const cost = [side, before, y, x];
      if (best && !lower(cost, best.cost)) continue;
      // A little slack: edges computed from the same gap must not count as a hit.
      if (rects.some((rect) => overlaps(slot, rect, gap - 0.5)) || blocked?.(slot)) continue;
      best = { x, y, cost };
    }
  if (best) return { x: best.x, y: best.y };
  return blocked ? freeSlot(rects, size, { gap }) : { x: outline.x, y: outline.y + outline.h + gap };
}
function lower(a, b) {
  for (let index = 0; index < a.length; index++) if (a[index] !== b[index]) return a[index] < b[index];
  return false;
}

const finite = (value, limit = 1e6) => typeof value === 'number' && Math.abs(value) <= limit;
const text = (value, max = 500) => (typeof value === 'string' && value.length <= max ? value : null);
function validCamera(value) {
  if (!value || !finite(value.cx) || !finite(value.cy) || !(value.z > 0)) return null;
  return { cx: value.cx, cy: value.cy, z: clampZoom(value.z) };
}
/**
 * Saved document: { version, open, camera, back, projects, items }. Entries that
 * make no sense are dropped one by one, the rest of the layout is kept. Null
 * only when nothing usable was saved. Item places are relative to their project.
 */
export function validateCanvas(input) {
  if (!input || typeof input !== 'object' || input.version !== CANVAS_VERSION) return null;
  if (!Array.isArray(input.projects) || !Array.isArray(input.items)) return null;
  const projects = new Map();
  for (const raw of input.projects) {
    const cwd = text(raw?.cwd);
    if (cwd && !projects.has(pathKey(cwd)) && finite(raw.x) && finite(raw.y))
      projects.set(pathKey(cwd), { cwd, x: raw.x, y: raw.y });
  }
  const items = [];
  const ids = new Set();
  const owned = new Set();
  for (const raw of input.items.slice(0, MAX_ITEMS)) {
    if (!raw || !ITEM_TYPES.includes(raw.type)) continue;
    const id = text(raw.id, 100);
    const sessionId = text(raw.sessionId);
    const nonce = text(raw.nonce, 64);
    const owner = sessionId
      ? `s:${sessionId}`
      : nonce && /^[A-Za-z0-9_-]+$/.test(nonce)
        ? `n:${nonce}`
        : null;
    if (!id || ids.has(id) || !owner || owned.has(owner) || !projects.has(pathKey(raw.cwd))) continue;
    if (![raw.x, raw.y, raw.w, raw.h].every((value) => finite(value))) continue;
    ids.add(id);
    owned.add(owner);
    items.push({
      id,
      type: raw.type,
      cwd: projects.get(pathKey(raw.cwd)).cwd,
      sessionId,
      nonce: sessionId ? null : nonce,
      execCwd: text(raw.execCwd),
      gen: raw.gen && typeof raw.gen === 'object' && !Array.isArray(raw.gen) ? raw.gen : null,
      link: text(raw.link, 100),
      title: text(raw.title) || '',
      x: raw.x,
      y: raw.y,
      w: clamp(raw.w, MIN_WINDOW.w, MAX_WINDOW.w),
      h: clamp(raw.h, MIN_WINDOW.h, MAX_WINDOW.h),
    });
  }
  return {
    version: CANVAS_VERSION,
    open: input.open === true,
    camera: validCamera(input.camera),
    back: validCamera(input.back),
    projects: [...projects.values()].filter((project) =>
      items.some((item) => pathKey(item.cwd) === pathKey(project.cwd)),
    ),
    items,
  };
}
