// Pure geometry of the Canvas mode: camera, zoom levels, project frames, free
// slots and the saved document. No DOM here; the controller is canvas.js.
import { isToolPanel } from './docking-layout.js';

export const CANVAS_VERSION = 1;
export const MIN_ZOOM = 0.04;
export const MAX_ZOOM = 2;
export const WINDOW_SIZE = { w: 864, h: 1050 };
// Conversations that stay real, near or far. Beyond, the furthest ones are pictures.
export const MAX_LIVE = 60;
export const MIN_WINDOW = { w: 380, h: 320 };
export const MAX_WINDOW = { w: 1800, h: 1600 };
export const GAP = 28;
export const FRAME = { pad: 32, head: 64, gap: 120 };
export const MAX_ITEMS = 400;
const TOOL_SIZES = {
  preferences: { w: 860, h: 740 },
  files: { w: 800, h: 740 },
  explorer: { w: 380, h: 740 },
  // Wide enough for a video.
  free_browser: { w: 960, h: 680 },
};
export const toolSize = (kind) => TOOL_SIZES[kind] || { w: 560, h: 740 };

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
// The least movement that shows a window whole. What was already in view stays so: the
// pointer that clicked there is still over it.
export function bring(rect, view, camera, margin = 12) {
  const into = (at, size, room) => {
    const end = room - margin - size;
    return clamp(at, Math.min(margin, end), Math.max(margin, end)) - at;
  };
  const [left, top] = [camera.x + rect.x * camera.z, camera.y + rect.y * camera.z];
  return {
    x: camera.x + into(left, rect.w * camera.z, view.w),
    y: camera.y + into(top, rect.h * camera.z, view.h),
    z: camera.z,
  };
}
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

// near: real windows. mid: their pictures. far: the same, faded behind one
// summary per project. A level is only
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

/** Windows from the centre of the view outwards, as { index, shown }. */
export function closest(rects, view) {
  const x = view.x + view.w / 2;
  const y = view.y + view.h / 2;
  const away = (rect) => {
    const dx = Math.max(rect.x - x, 0, x - rect.x - rect.w);
    const dy = Math.max(rect.y - y, 0, y - rect.y - rect.h);
    return Math.hypot(dx, dy);
  };
  return rects
    .map((rect, index) => ({ index, away: away(rect), shown: overlaps(rect, view) }))
    .sort((a, b) => a.away - b.away);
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

/** Place for a tool next to its conversation, on the first free side. */
export function sideSlot(rect, size, rects) {
  const sides = [
    { x: rect.x + rect.w + GAP, y: rect.y },
    { x: rect.x - size.w - GAP, y: rect.y },
    { x: rect.x, y: rect.y + rect.h + GAP },
    { x: rect.x, y: rect.y - size.h - GAP },
  ];
  return (
    sides.find((side) => !rects.some((other) => overlaps({ ...side, ...size }, other))) ||
    freeSlot(rects, size)
  );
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
    if (!raw || !['conversation', 'tool'].includes(raw.type)) continue;
    const id = text(raw.id, 100);
    const tool = raw.type === 'tool' && isToolPanel(raw.tool) ? raw.tool : null;
    const sessionId = tool ? null : text(raw.sessionId);
    const nonce = tool ? null : text(raw.nonce, 64);
    const owner =
      tool || (sessionId ? `s:${sessionId}` : nonce && /^[A-Za-z0-9_-]+$/.test(nonce) ? `n:${nonce}` : null);
    if (!id || ids.has(id) || !owner || owned.has(owner)) continue;
    // Only a floating tool lives outside the projects.
    if (!projects.has(pathKey(raw.cwd)) && !(tool && !raw.cwd)) continue;
    if (![raw.x, raw.y, raw.w, raw.h].every((value) => finite(value))) continue;
    ids.add(id);
    owned.add(owner);
    items.push({
      id,
      type: raw.type,
      tool,
      cwd: projects.get(pathKey(raw.cwd))?.cwd || '',
      sessionId,
      nonce: sessionId ? null : nonce,
      execCwd: text(raw.execCwd),
      gen: raw.gen && typeof raw.gen === 'object' && !Array.isArray(raw.gen) ? raw.gen : null,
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
