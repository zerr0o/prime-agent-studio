// Real thumbnails for the media grid: one small square picture per visible
// tile, decoded from the actual image or from the first frame of a video, and
// kept as a resized blob instead of the original bytes.
//
// Rules this module keeps, so a gallery of a thousand files stays cheap:
//   * strictly visible only — no margin, nothing prepared ahead of the scroll;
//   * leaving the viewport cancels the running work, drops the queued work and
//     removes the <img> again, so the DOM holds the visible pictures only;
//   * the cache stores the encoded 256px square, never the original file, and
//     is bounded (least recently used first, blob URLs revoked on eviction);
//   * a few decodes run at a time, the rest wait in a queue.
//
// The module owns no styling and appends nothing but one <img> to the tile the
// panel gave it (the panel CSS covers that img). For a video it also sets
// `data-duration` on the tile, which the panel may render with CSS or ignore.
// URLs come from the shared media index resolver only: Studio routes re-check
// every reference server side, and no other origin is ever fetched.
import { mediaKindFor, resolveMediaUrl } from './media-index.js';

// Square side of a generated thumbnail, in device pixels: enough for a grid
// tile on a dense screen, small enough that a full cache is a few megabytes.
export const THUMBNAIL_SIZE = 256;
// Most recently used thumbnails kept at once, generated ones and known
// failures alike.
export const CACHE_LIMIT = 64;
// Decodes in flight; the rest of the visible tiles wait their turn.
export const CONCURRENCY = 3;
// A source that never loads must not hold a slot for ever.
const LOAD_TIMEOUT = 20000;
// Reading a whole original to resize it is the price of a real thumbnail, so
// an unusually large one is refused instead of being streamed to the end.
const MAX_SOURCE_BYTES = 32 * 1024 * 1024;
const FRAME_TIME = 0.2;

const abortError = () => new DOMException('Thumbnail cancelled', 'AbortError');

// Cache key of an item. The identity of a reference is its path inside a
// project, so the project context is part of the key: the same relative path
// in another project is another file.
export function thumbnailKey(item) {
  const value = item && typeof item === 'object' ? item : {};
  const identity = [value.id, value.path, value.url, value.downloadUrl, value.name].find(
    (part) => typeof part === 'string' && part,
  );
  if (!identity) return '';
  const key = `${value.cwd || ''}|${value.basePath || ''}|${identity}`;
  return value.previewRevision ? `${key}|${value.previewRevision}` : key;
}

// Only Studio's own routes and inline attachment bytes are read. Another
// origin would both leak a request outside the app and taint the canvas, so
// such an item simply keeps its placeholder.
export function isThumbnailSource(url) {
  const value = typeof url === 'string' ? url.trim() : '';
  if (!value) return false;
  if (value.startsWith('//')) return false;
  if (value.startsWith('/')) return true;
  if (/^data:(?:image|video)\//i.test(value)) return true;
  const here = typeof location === 'undefined' ? '' : location.href;
  if (!here) return false;
  try {
    return new URL(value, here).origin === location.origin;
  } catch {
    return false;
  }
}

// Largest centred square of the source, and the side it is drawn at: a small
// picture is never blown up to the nominal size, it is only cropped.
export function thumbnailGeometry(width, height, size = THUMBNAIL_SIZE) {
  const w = Math.floor(Number(width) || 0);
  const h = Math.floor(Number(height) || 0);
  const side = Math.floor(Number(size) || 0);
  if (w <= 0 || h <= 0 || side <= 0) return null;
  const crop = Math.min(w, h);
  return { sx: Math.floor((w - crop) / 2), sy: Math.floor((h - crop) / 2), crop, side: Math.min(side, crop) };
}

// Overlay text of a video, never a bare second count.
export function formatDuration(seconds) {
  const value = Number(seconds);
  if (!Number.isFinite(value) || value < 1) return '';
  const total = Math.round(value);
  const pad = (part) => String(part).padStart(2, '0');
  const minutes = Math.floor((total % 3600) / 60);
  const rest = pad(total % 60);
  return total >= 3600 ? `${Math.floor(total / 3600)}:${pad(minutes)}:${rest}` : `${minutes}:${rest}`;
}

// Centre-cropped square of any drawable source, encoded once as a data URL.
// A blob URL would be cheaper, but the Studio pages allow `img-src 'self'
// data:` only, so a blob: picture is blocked and never paints. The encoded
// square is small (one 256px WebP), which is exactly what the cache keeps.
function squareDataUrl(source, width, height, size) {
  const geometry = thumbnailGeometry(width, height, size);
  if (!geometry) throw new Error('thumbnail source has no pixels');
  const canvas = document.createElement('canvas');
  const { sx, sy, crop, side } = geometry;
  canvas.width = side;
  canvas.height = side;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('thumbnail canvas unavailable');
  context.drawImage(source, sx, sy, crop, crop, 0, 0, side, side);
  // WebP where it exists, otherwise the browser falls back to PNG on its own.
  const url = canvas.toDataURL('image/webp', 0.8);
  if (!url || !url.startsWith('data:image/')) throw new Error('thumbnail encode failed');
  return url;
}

// One media event, with the failure, the cancellation and the stuck source all
// ending the wait.
function mediaEvent(target, name, signal) {
  return new Promise((resolve, reject) => {
    const done = (error) => {
      clearTimeout(timer);
      target.removeEventListener(name, ok);
      target.removeEventListener('error', fail);
      signal?.removeEventListener?.('abort', cancel);
      if (error) reject(error);
      else resolve();
    };
    const ok = () => done();
    const fail = () => done(new Error(`thumbnail source failed before ${name}`));
    const cancel = () => done(abortError());
    const timer = setTimeout(() => done(new Error('thumbnail source timed out')), LOAD_TIMEOUT);
    if (signal?.aborted) return done(abortError());
    target.addEventListener(name, ok);
    target.addEventListener('error', fail);
    signal?.addEventListener?.('abort', cancel);
  });
}

// Bytes of a data: URL, decoded in place. The Studio pages allow `img-src
// 'self' data:` but `connect-src 'self'`, so fetching a data: URL is a
// content-security violation and never answers: the bytes of an inline
// attachment (a picture the user attached to a message, before its
// conversation is saved) are read here instead of requested.
function dataUrlBlob(url) {
  const match = /^data:([^;,]*)(;base64)?,(.*)$/is.exec(url);
  if (!match) throw new Error('thumbnail source is not a data URL');
  const type = match[1] || 'application/octet-stream';
  if (!match[2]) return new Blob([decodeURIComponent(match[3])], { type });
  const binary = atob(match[3]);
  if (binary.length > MAX_SOURCE_BYTES) throw new Error('thumbnail source too large');
  const bytes = new Uint8Array(binary.length);
  for (let at = 0; at < binary.length; at++) bytes[at] = binary.charCodeAt(at);
  return new Blob([bytes], { type });
}

async function imageSource(url, signal) {
  if (/^data:/i.test(url)) return dataUrlBlob(url);
  const response = await fetch(url, { signal });
  if (!response.ok) throw new Error(`thumbnail request failed (${response.status})`);
  if (Number(response.headers?.get?.('content-length')) > MAX_SOURCE_BYTES)
    throw new Error('thumbnail source too large');
  return await response.blob();
}

async function imageFrame(url, size, signal) {
  const bitmap = await createImageBitmap(await imageSource(url, signal));
  if (signal?.aborted) {
    bitmap.close?.();
    throw abortError();
  }
  try {
    return { url: squareDataUrl(bitmap, bitmap.width, bitmap.height, size), duration: 0 };
  } finally {
    bitmap.close?.();
  }
}

// First frame of a video, taken through the element so the seekable Studio
// route streams the opening bytes only, never the whole file.
async function videoFrame(url, size, signal) {
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';
  try {
    video.src = url;
    await mediaEvent(video, 'loadeddata', signal);
    const duration = Number(video.duration);
    if (Number.isFinite(duration) && duration > FRAME_TIME * 2) {
      video.currentTime = Math.min(FRAME_TIME, duration / 2);
      await mediaEvent(video, 'seeked', signal);
    }
    return {
      url: squareDataUrl(video, video.videoWidth, video.videoHeight, size),
      duration: Number.isFinite(duration) ? duration : 0,
    };
  } finally {
    video.pause?.();
    video.removeAttribute('src');
    video.load?.();
  }
}

// One bounded cache for the whole page: the panel rebuilds its grid (and its
// thumbnail watcher) on every render and every refresh, so a per-instance
// cache would decode the same tiles again and again. Entries are plain data
// URLs of the encoded square, which nothing has to release: dropping the
// least recently used one is enough, and a tile already showing it keeps its
// picture.
const cache = new Map();

export function clearThumbnailCache() {
  cache.clear();
}

function remember(key, entry, limit) {
  cache.set(key, entry);
  while (cache.size > limit) {
    const oldest = cache.keys().next().value;
    if (oldest === key) break;
    cache.delete(oldest);
  }
  return entry;
}
// Reading an entry makes it the most recent one.
function touch(key) {
  const entry = cache.get(key);
  if (!entry) return null;
  cache.delete(key);
  cache.set(key, entry);
  return entry;
}

export function createMediaThumbnails({
  api,
  grid,
  size = THUMBNAIL_SIZE,
  limit = CACHE_LIMIT,
  concurrency = CONCURRENCY,
} = {}) {
  const states = new WeakMap();
  const queue = [];
  const active = new Set();
  let observer = null;

  function attach(state, entry) {
    if (!entry.url || state.img || !state.thumb.isConnected) return;
    const img = document.createElement('img');
    img.alt = '';
    img.decoding = 'async';
    img.src = entry.url;
    state.img = img;
    state.thumb.append(img);
    const duration = formatDuration(entry.duration);
    if (duration) state.thumb.dataset.duration = duration;
  }

  // Everything a tile holds, given back at once: the running decode, its place
  // in the queue and the picture itself.
  function release(state) {
    state.controller?.abort();
    state.controller = null;
    if (state.queued) {
      const at = queue.indexOf(state);
      if (at >= 0) queue.splice(at, 1);
      state.queued = false;
    }
    if (state.img) {
      state.img.remove();
      state.img = null;
      delete state.thumb.dataset.duration;
    }
  }

  async function build(state) {
    const controller = new AbortController();
    state.controller = controller;
    active.add(state);
    const { item, key } = state;
    try {
      let entry = touch(key);
      if (!entry) {
        const url = await source(item, controller.signal);
        if (controller.signal.aborted) return;
        const made = url ? await frame(item, url, controller.signal) : null;
        entry = remember(key, { url: made?.url || null, duration: made?.duration || 0 }, limit);
      }
      if (!controller.signal.aborted && state.visible) attach(state, entry);
    } catch (error) {
      // A cancelled tile keeps no verdict: it is simply not wanted any more.
      if (controller.signal.aborted || error?.name === 'AbortError') return;
      // A real failure is remembered, so scrolling back and forth over a
      // broken or refused file does not retry it in a loop.
      remember(key, { url: null, duration: 0 }, limit);
    } finally {
      active.delete(state);
      if (state.controller === controller) state.controller = null;
    }
  }

  async function source(item, signal) {
    const direct = item.thumbnailUrl || item.url;
    if (direct) return isThumbnailSource(direct) ? direct : null;
    const resolved = await resolveMediaUrl(item, { api });
    if (signal.aborted) return null;
    return isThumbnailSource(resolved?.url) ? resolved.url : null;
  }
  const frame = (item, url, signal) =>
    (item.kind || mediaKindFor(item)) === 'video'
      ? videoFrame(url, size, signal)
      : imageFrame(url, size, signal);

  function pump() {
    while (active.size < concurrency && queue.length) {
      const state = queue.shift();
      state.queued = false;
      if (!state.visible || !state.thumb.isConnected) continue;
      void build(state).finally(pump);
    }
  }

  function request(state) {
    if (state.img || state.queued || state.controller) return;
    const entry = touch(state.key);
    // A known entry needs no work at all, a known failure no retry.
    if (entry) return void (entry.url && attach(state, entry));
    state.queued = true;
    queue.push(state);
    pump();
  }

  function watcher() {
    // No root margin and the smallest threshold: a tile is served while it is
    // really on screen, and dropped as soon as it is not.
    observer ??= new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const state = states.get(entry.target);
          if (!state) continue;
          state.visible = entry.isIntersecting;
          if (state.visible) request(state);
          else release(state);
        }
      },
      { root: grid || null, threshold: 0 },
    );
    return observer;
  }

  return {
    // The panel observes one tile per visual item; re-observing the same tile
    // with another item starts from a clean tile.
    observe(thumb, item) {
      if (!thumb || !item || typeof item !== 'object') return;
      const key = thumbnailKey(item);
      if (!key) return;
      const known = states.get(thumb);
      if (known) {
        if (known.key === key) return;
        release(known);
      }
      states.set(thumb, { thumb, item, key, visible: false, queued: false, controller: null, img: null });
      watcher().observe(thumb);
    },
    // Stops watching and cancels every decode. The shared cache survives, so
    // the next render repaints the same tiles without decoding them again.
    disconnect() {
      observer?.disconnect();
      observer = null;
      for (const state of queue) state.queued = false;
      queue.length = 0;
      for (const state of [...active]) state.controller?.abort();
    },
  };
}
