import { t as tr, bindText, bindAttribute } from './i18n.js';
import { MEDIA_KINDS, basenameOf, mediaKindFor } from './media-index.js';

// One classification for the index and the viewer: media-index.js owns it and
// stays DOM-free, this module re-exports it for the chat callers.
export { MEDIA_KINDS, mediaKindFor };

// One modal for every Studio preview that shows pixels: chat attachments,
// inline Markdown images and the Media panel. Images zoom with the wheel, the
// toolbar buttons and the keyboard, and pan by dragging; every kind navigates
// with the on-stage arrows, the arrow keys and Home/End. The geometry helpers
// below are pure so they can be checked without a DOM.

export const MIN_SCALE = 1;
export const MAX_SCALE = 8;
export const FIT = Object.freeze({ scale: MIN_SCALE, x: 0, y: 0 });
const ZOOM_STEP = 1.4;
const DOUBLE_TAP_SCALE = 2.5;
const PAN_STEP = 64;
const EPSILON = 0.001;

const finite = (value, fallback = 0) => {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
};

/** Keep a zoom factor inside the usable range; fit (1) is the smallest. */
export const clampScale = (value) => Math.min(MAX_SCALE, Math.max(MIN_SCALE, finite(value, MIN_SCALE)));

/** Continuous wheel zoom: constant feel per notch, direction follows the OS. */
export const wheelScale = (scale, deltaY) => clampScale(clampScale(scale) * Math.exp(-finite(deltaY) / 420));

/** Discrete zoom for the toolbar buttons and the double click. */
export const stepScale = (scale, direction) =>
  clampScale(clampScale(scale) * (finite(direction) >= 0 ? ZOOM_STEP : 1 / ZOOM_STEP));

/**
 * Scale around a pointer so the pixel under the cursor stays under the cursor.
 * `pointer` is relative to the centre of the visible frame, which matches a
 * `transform: translate(x, y) scale(s)` with the default centre origin.
 */
export function zoomAt(view, scale, pointer) {
  const from = clampScale(view?.scale);
  const to = clampScale(scale);
  const ratio = to / from;
  const px = finite(pointer?.x);
  const py = finite(pointer?.y);
  return {
    scale: to,
    x: px - (px - finite(view?.x)) * ratio,
    y: py - (py - finite(view?.y)) * ratio,
  };
}

/** Never let the media leave the frame: the pan stops where the edges meet. */
export function clampPan(view, bounds) {
  const scale = clampScale(view?.scale);
  const limit = (size, viewport) => Math.max(0, (finite(size) * scale - finite(viewport)) / 2);
  // `+ 0` normalises -0, so a fitted view always compares equal to FIT.
  const inside = (value, max) => Math.min(max, Math.max(-max, finite(value))) + 0;
  return {
    scale,
    x: inside(view?.x, limit(bounds?.width, bounds?.viewWidth)),
    y: inside(view?.y, limit(bounds?.height, bounds?.viewHeight)),
  };
}

/** Move inside the collection without wrapping, so the ends stay obvious. */
export function stepIndex(index, delta, count) {
  const total = Math.trunc(finite(count));
  if (total <= 0) return 0;
  const from = Math.min(total - 1, Math.max(0, Math.trunc(finite(index))));
  return Math.min(total - 1, Math.max(0, from + Math.trunc(finite(delta))));
}

/**
 * Map one keyboard event to a viewer action. Shift turns the horizontal arrows
 * into panning, so a zoomed image stays reachable without a mouse. Browser and
 * system shortcuts (Ctrl/Cmd/Alt) are never captured.
 */
export function viewerAction(event) {
  if (!event || event.ctrlKey || event.metaKey || event.altKey) return null;
  switch (event.key) {
    case 'ArrowRight':
      return event.shiftKey ? 'panRight' : 'next';
    case 'ArrowLeft':
      return event.shiftKey ? 'panLeft' : 'prev';
    case 'ArrowUp':
      return 'panUp';
    case 'ArrowDown':
      return 'panDown';
    case 'Home':
      return 'first';
    case 'End':
      return 'last';
    case '+':
    case '=':
    case 'Add':
      return 'zoomIn';
    case '-':
    case '_':
    case 'Subtract':
      return 'zoomOut';
    case '0':
      return 'reset';
    default:
      return null;
  }
}

// A Studio media URL carries the real file name in a query parameter
// (`?cwd=…&path=clip.mp4`, `?reference=photo.png`), never in its path.
const nameFrom = (item) => {
  const label = item?.name || item?.path || '';
  if (label) return basenameOf(label);
  const url = String(item?.url || item?.src || '');
  if (!url || url.startsWith('data:')) return '';
  try {
    const parsed = new URL(url, 'http://studio.invalid');
    const reference =
      parsed.searchParams.get('path') || parsed.searchParams.get('reference') || parsed.pathname;
    return basenameOf(decodeURIComponent(reference));
  } catch {
    return '';
  }
};

/**
 * Accept one item or a list, keep every unknown field, and drop entries the
 * viewer could never show: an entry needs `url`/`src`, or a `path` that
 * `options.resolve` can turn into a URL.
 */
export function normalizeMediaItems(list) {
  const entries = Array.isArray(list) ? list : [list];
  const items = [];
  for (const entry of entries) {
    if (!entry) continue;
    const url = typeof entry.url === 'string' ? entry.url : typeof entry.src === 'string' ? entry.src : '';
    // A path with no URL is kept: the viewer resolves it through `options.resolve`.
    if (!url && !entry.path && !entry.attachment?.data && !entry.downloadUrl) continue;
    const name = nameFrom({ ...entry, url });
    items.push({
      ...entry,
      url,
      name,
      kind: mediaKindFor({ ...entry, url, name: entry.name || name }),
      id: entry.id ?? `${items.length}:${url}`,
    });
  }
  return items;
}

const GLYPHS = {
  x: 'm6 6 12 12M6 18 18 6',
  'arrow-left': 'M19 12H5m6-6-6 6 6 6',
  'arrow-right': 'M5 12h14m-6-6 6 6-6 6',
  plus: 'M12 5v14M5 12h14',
  minus: 'M5 12h14',
  fit: 'M19 12a7 7 0 1 1-14 0 7 7 0 0 1 14 0ZM12 1v5m0 12v5M1 12h5m12 0h5',
  download: 'M12 3v12m-5-5 5 5 5-5M3 16v5h18v-5',
  // Same paths as the app icon set, so the bar reads like the Files actions.
  'arrow-up-right': 'M6 18 18 6M6 6h12v12',
  folder: 'M3 7V5a1 1 0 0 1 1-1h5l2 3h9a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V7Z',
};
function glyph(name) {
  const span = document.createElement('span');
  span.setAttribute('aria-hidden', 'true');
  span.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="${GLYPHS[name]}"/></svg>`;
  return span;
}
function node(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text) bindText(element, text);
  return element;
}
function action(className, name, label) {
  const button = node('button', `media-viewer-button ${className}`);
  button.type = 'button';
  button.append(glyph(name));
  bindAttribute(button, 'aria-label', label);
  bindAttribute(button, 'title', label);
  return button;
}

// Let the browser show the clicked asset before any background work starts.
// Without a frame scheduler (tests, workers) the next task is close enough.
const afterPaint = (run) =>
  typeof requestAnimationFrame === 'function'
    ? requestAnimationFrame(() => setTimeout(run, 0))
    : setTimeout(run, 0);

let current = null;
let collectionSource = null;

/**
 * Let one owner widen every collection opened from the page. The chat gallery
 * registers here: each caller keeps passing its own local items (the pictures
 * of one message), and the source answers with the whole conversation plus the
 * index of that same item inside it. Returns a function that unregisters.
 * Pass `collection: false` in the options to opt one call out.
 */
export function setMediaCollectionSource(source) {
  collectionSource = typeof source === 'function' ? source : null;
  return () => {
    if (collectionSource === source) collectionSource = null;
  };
}

/**
 * Open the shared viewer on an ordered collection.
 *
 * `loadCollection` is the instant-preview path: the caller opens on the one
 * asset that was clicked, and the whole gallery arrives afterwards, so the
 * picture never waits for a history request. The native actions need `api`
 * plus the same permission flags the Files actions read; without them the
 * viewer simply shows no native button.
 *
 * @param {object|object[]} list one item or the whole gallery, newest order kept
 * @param {number} [start] index of the item to show first
 * @param {{ resolve?: (item: object) => Promise<object>, returnFocus?: Element,
 *           onClose?: Function, onIndexChange?: Function, onError?: Function,
 *           label?: string, api?: Function, toast?: Function,
 *           context?: object | (() => object),
 *           loadCollection?: (item: object) => Promise<{ items: object[], index: number }|undefined> }} [options]
 * @returns {{ close: Function, show: Function, index: number, items: object[], element: HTMLElement }|null}
 */
export function openMediaViewer(list, start = 0, options = {}) {
  let items = normalizeMediaItems(list);
  if (!items.length || typeof document === 'undefined') return null;
  let index = stepIndex(start, 0, items.length);
  if (collectionSource && options.collection !== false) {
    try {
      const wider = collectionSource(items, index, options);
      const widened = normalizeMediaItems(wider?.items);
      if (widened.length) {
        items = widened;
        index = stepIndex(wider.index, 0, widened.length);
      }
    } catch {
      /* A broken gallery never costs the user the preview it asked for. */
    }
  }
  current?.close();
  const opener =
    options.returnFocus || (document.activeElement !== document.body ? document.activeElement : null);
  let view = { ...FIT };
  let player = null;
  let drag = null;
  let dragged = false;
  let generation = 0;
  let closed = false;

  // Permissions of the native actions, read on every paint: the same flags the
  // Files actions use, so one preference change is enough to hide them.
  const permissions = () => {
    const context = typeof options.context === 'function' ? options.context() : options.context;
    return context && typeof context === 'object' ? context : {};
  };
  const nativeAllowed = () => {
    const context = permissions();
    return (
      typeof options.api === 'function' &&
      !context.readOnly &&
      context.nativeFileOpen !== false &&
      context.online !== false
    );
  };
  const isRemote = () => permissions().remote === true;

  const dialog = node('dialog', 'media-viewer');
  bindAttribute(dialog, 'aria-label', () => options.label || tr('mediaViewer.title'));
  const bar = node('header', 'media-viewer-bar');
  const name = node('strong', 'media-viewer-name');
  const tools = node('div', 'media-viewer-bar-actions');
  // The media is already open here, so the label names what the action really
  // does: hand the file to the application of the PC that runs Studio.
  const openFile = action('media-viewer-open', 'arrow-up-right', () =>
    tr(isRemote() ? 'ui.ouvrir_sur_le_pc' : 'ui.ouvrir_dans_l_application_du_pc'),
  );
  const openFolder = action('media-viewer-folder', 'folder', () =>
    tr(isRemote() ? 'ui.ouvrir_le_dossier_sur_le_pc' : 'ui.ouvrir_le_dossier'),
  );
  const download = document.createElement('a');
  download.className = 'media-viewer-button media-viewer-download';
  download.append(glyph('download'));
  bindAttribute(download, 'aria-label', () => tr('files.download'));
  bindAttribute(download, 'title', () => tr('files.download'));
  const close = action('media-viewer-close', 'x', () => tr('ui.fermer'));
  tools.append(openFile, openFolder, download, close);
  bar.append(name, tools);

  const stage = node('div', 'media-viewer-stage');
  const previous = action('media-viewer-nav media-viewer-prev', 'arrow-left', () =>
    tr('mediaViewer.previous'),
  );
  const next = action('media-viewer-nav media-viewer-next', 'arrow-right', () => tr('mediaViewer.next'));
  const frame = node('div', 'media-viewer-frame');
  // Visible progress for the whole wait: resolving the reference, then
  // decoding the picture or buffering the video. It stays out of the pointer
  // path so the wheel keeps zooming the image underneath.
  const spinner = node('div', 'media-viewer-loading');
  spinner.setAttribute('role', 'status');
  spinner.hidden = true;
  bindAttribute(spinner, 'aria-label', () => tr('common.loading'));
  spinner.append(node('span', 'spinner'));
  stage.append(previous, frame, spinner, next);

  const footer = node('footer', 'media-viewer-tools');
  const zoom = node('div', 'media-viewer-zoom');
  zoom.setAttribute('role', 'group');
  bindAttribute(zoom, 'aria-label', () => tr('mediaViewer.title'));
  const out = action('media-viewer-zoom-out', 'minus', () => tr('mediaViewer.zoomOut'));
  const level = node('span', 'media-viewer-level');
  level.setAttribute('role', 'status');
  const into = action('media-viewer-zoom-in', 'plus', () => tr('mediaViewer.zoomIn'));
  const reset = action('media-viewer-reset', 'fit', () => tr('mediaViewer.reset'));
  zoom.append(out, level, into, reset);
  const count = node('span', 'media-viewer-count');
  count.setAttribute('role', 'status');
  footer.append(zoom, count);
  dialog.append(bar, stage, footer);

  const media = () => frame.querySelector('img, video, audio');
  const bounds = () => {
    const element = media();
    return {
      width: element?.offsetWidth || 0,
      height: element?.offsetHeight || 0,
      viewWidth: frame.clientWidth,
      viewHeight: frame.clientHeight,
    };
  };
  function paint() {
    const element = frame.querySelector('img');
    if (element) element.style.transform = `translate3d(${view.x}px, ${view.y}px, 0) scale(${view.scale})`;
    const zoomed = view.scale > MIN_SCALE + EPSILON;
    frame.classList.toggle('is-zoomed', zoomed);
    bindText(level, () => tr('mediaViewer.zoomLevel', { value1: Math.round(view.scale * 100) }));
    out.disabled = !zoomed;
    reset.disabled = !zoomed;
    into.disabled = view.scale >= MAX_SCALE - EPSILON;
  }
  function setView(nextView) {
    view = clampPan(nextView, bounds());
    paint();
  }
  function pointerIn(event) {
    const rect = frame.getBoundingClientRect();
    return {
      x: event.clientX - (rect.left + rect.width / 2),
      y: event.clientY - (rect.top + rect.height / 2),
    };
  }
  function releasePlayer() {
    if (!player) return;
    try {
      player.pause();
      player.removeAttribute('src');
      player.load();
    } catch {}
    player = null;
  }
  function setLoading(on) {
    spinner.hidden = !on;
    frame.classList.toggle('is-loading', !!on);
    stage.setAttribute('aria-busy', on ? 'true' : 'false');
  }
  function unavailable(item, key) {
    setLoading(false);
    frame.replaceChildren(node('p', 'media-viewer-note', () => tr(key)));
    zoom.hidden = true;
    paint();
    options.onError?.(item);
  }
  /** Project-relative path of the file behind the item, '' when there is none. */
  const pathOf = (item) =>
    (typeof item?.resolvedPath === 'string' && item.resolvedPath) ||
    (typeof item?.path === 'string' && item.path) ||
    '';
  // Native open needs the real file, not the reference written in a message:
  // one resolution (the same the stream route does) turns 'capture.png' into
  // its project path. The resolved path is cached on the item.
  async function nativePath(item) {
    if (item.resolvedPath || item.external || typeof options.resolve !== 'function') return pathOf(item);
    try {
      const resolved = await options.resolve(item);
      if (resolved?.resolvedPath) item.resolvedPath = resolved.resolvedPath;
      if (resolved?.external) item.external = true;
    } catch {
      /* Keep the reference: the route answers with the precise reason. */
    }
    return pathOf(item);
  }
  // Both native actions run the existing routes, with the project sandbox and
  // the remote refusal the server already applies.
  function nativeAction(button, body) {
    button.onclick = async () => {
      const item = items[index];
      if (!nativeAllowed()) return;
      button.disabled = true;
      try {
        const path = await nativePath(item);
        if (!path) return;
        await options.api(...body(item, path));
        options.toast?.(() => tr('ui.ouverture_demandee_sur_le_pc'));
      } catch (error) {
        options.toast?.(error?.message || String(error), true);
      } finally {
        if (button.isConnected) {
          button.disabled = false;
          paintHeader(items[index]);
        }
      }
    };
  }
  nativeAction(openFile, (item, path) => [
    '/api/project-files/open',
    { method: 'POST', body: { cwd: item.cwd || permissions().cwd || '', path, external: !!item.external } },
  ]);
  nativeAction(openFolder, (item, path) => [
    '/api/projects/open',
    {
      method: 'POST',
      body: {
        cwd: item.cwd || permissions().cwd || '',
        reference: path,
        // A resolved path already starts at the project root; a raw reference
        // is still relative to the message that named it.
        basePath: item.resolvedPath ? '' : item.basePath || '',
      },
    },
  ]);
  function paintHeader(item) {
    bindText(name, () => item.name || tr('mediaViewer.title'));
    bindAttribute(name, 'title', () => item.path || item.name || item.url || '');
    // A pasted picture has no download route: its own source is the file, so
    // the save action stays available instead of disappearing.
    const file = item.downloadUrl || (item.url && !item.url.startsWith('blob:') ? item.url : '');
    download.hidden = !file;
    if (file) {
      download.href = file;
      download.setAttribute('download', item.downloadName || item.name || '');
    }
    // Native actions need a file on this PC; an attachment has none.
    const target = pathOf(item);
    openFile.hidden = !target || !nativeAllowed() || (item.external === true && isRemote());
    openFolder.hidden = !target || !nativeAllowed();
    count.hidden = items.length < 2;
    bindText(count, () => tr('mediaViewer.position', { value1: index + 1, value2: items.length }));
    previous.hidden = next.hidden = items.length < 2;
    previous.disabled = index === 0;
    next.disabled = index === items.length - 1;
    // Reaching an end disables the arrow that was just used. Hand the focus to
    // the opposite arrow so the keyboard keeps working inside the dialog.
    const focused = document.activeElement;
    if (focused === previous && previous.disabled) next.focus({ preventScroll: true });
    else if (focused === next && next.disabled) previous.focus({ preventScroll: true });
  }
  // A linked picture arrives on the inline-image route, which refuses files
  // outside the project and very large ones. One resolution attempt moves it
  // to the seekable media route instead of showing a broken preview.
  async function recover(item, token) {
    if (token !== generation) return;
    if (!options.resolve || item.resolved) return unavailable(item, 'mediaViewer.unavailable');
    item.resolved = true;
    frame.replaceChildren();
    setLoading(true);
    try {
      const resolved = await options.resolve(item);
      if (token !== generation) return;
      if (!resolved?.url || resolved.url === item.url) return unavailable(item, 'mediaViewer.unavailable');
      Object.assign(item, resolved, { kind: mediaKindFor({ ...item, ...resolved }) });
    } catch {
      if (token === generation) unavailable(item, 'mediaViewer.unavailable');
      return;
    }
    void render();
  }
  async function render() {
    const token = ++generation;
    const item = items[index];
    releasePlayer();
    view = { ...FIT };
    setLoading(true);
    paintHeader(item);
    options.onIndexChange?.(index, item);
    // A gallery entry can arrive without a URL (a video reference the server
    // must resolve first). Resolution is awaited once, cached on the item and
    // dropped when the viewer has already moved on.
    if (!item.url && options.resolve) {
      item.resolved = true;
      frame.replaceChildren();
      setLoading(true);
      try {
        const resolved = await options.resolve(item);
        if (token !== generation) return;
        Object.assign(item, resolved, { kind: mediaKindFor({ ...item, ...resolved }) });
      } catch {
        if (token === generation) unavailable(item, 'mediaViewer.unavailable');
        return;
      }
      paintHeader(item);
    }
    if (!item.url) return unavailable(item, 'mediaViewer.unavailable');
    zoom.hidden = item.kind !== 'image';
    // The spinner stops on the event that proves pixels or sound are there,
    // never on the mere creation of the element.
    const ready = () => {
      if (token !== generation) return;
      setLoading(false);
      paint();
    };
    if (item.kind === 'image') {
      const image = document.createElement('img');
      image.className = 'media-viewer-image';
      image.draggable = false;
      image.alt = item.name || '';
      image.onerror = () => void recover(item, token);
      image.onload = ready;
      image.src = item.url;
      frame.replaceChildren(image);
      bindImage(image);
      // A cached picture can already be decoded before the handler is set.
      if (image.complete && image.naturalWidth) ready();
    } else if (item.kind === 'video' || item.kind === 'audio') {
      const element = document.createElement(item.kind);
      element.className = `media-viewer-${item.kind}`;
      element.controls = true;
      element.preload = 'metadata';
      element.playsInline = true;
      if (item.poster) element.poster = item.poster;
      element.onerror = () => unavailable(item, 'mediaViewer.unavailable');
      element.onloadedmetadata = ready;
      element.oncanplay = ready;
      element.src = item.url;
      player = element;
      frame.replaceChildren(element);
    } else unavailable(item, 'files.unsupported_media');
    paint();
  }
  function bindImage(image) {
    image.addEventListener('pointerdown', (event) => {
      if (event.button !== 0 || view.scale <= MIN_SCALE + EPSILON) return;
      drag = { id: event.pointerId, x: event.clientX, y: event.clientY, from: { ...view } };
      dragged = false;
      try {
        image.setPointerCapture(event.pointerId);
      } catch {}
      event.preventDefault();
    });
    image.addEventListener('pointermove', (event) => {
      if (drag?.id !== event.pointerId) return;
      dragged = true;
      setView({
        ...view,
        x: drag.from.x + (event.clientX - drag.x),
        y: drag.from.y + (event.clientY - drag.y),
      });
    });
    const release = (event) => {
      if (drag?.id !== event.pointerId) return;
      try {
        image.releasePointerCapture(event.pointerId);
      } catch {}
      drag = null;
    };
    image.addEventListener('pointerup', release);
    image.addEventListener('pointercancel', release);
    image.addEventListener('dblclick', (event) => {
      event.preventDefault();
      setView(
        view.scale > MIN_SCALE + EPSILON ? { ...FIT } : zoomAt(view, DOUBLE_TAP_SCALE, pointerIn(event)),
      );
    });
  }
  function show(value) {
    const target = stepIndex(value, 0, items.length);
    if (target === index && frame.firstChild) return;
    index = target;
    void render();
  }
  /**
   * Adopt the gallery the caller loaded in the background. The media on screen
   * is never rebuilt: its zoom, its playback and its decoded pixels survive,
   * only the counter and the arrows learn where it sits in the collection.
   * The item already shown keeps its identity and gains what the gallery knows
   * about it (project path, download route), so the actions work afterwards.
   */
  function adopt(result) {
    const widened = normalizeMediaItems(result?.items);
    if (closed || !widened.length) return;
    const shown = items[index];
    // The entries are rebuilt by the normalisation, so the picture on screen is
    // recognised by what names it: its project path, or the URL being shown.
    const at = widened.findIndex(
      (entry) =>
        (!!shown.path && entry.path === shown.path) ||
        (!!shown.url && (entry.url === shown.url || entry.thumbnailUrl === shown.url)),
    );
    // Only the opening item can be placed by the answer alone: once the user
    // has navigated, an entry we cannot find means the lists disagree, and the
    // caller's own list stays.
    const target = at >= 0 ? at : items.length === 1 ? stepIndex(result?.index, 0, widened.length) : -1;
    if (target < 0) return;
    const entry = widened[target];
    widened[target] = Object.assign(shown, {
      ...entry,
      url: shown.url || entry.url,
      kind: shown.kind,
      name: entry.name || shown.name,
      ...(shown.resolvedPath ? { resolvedPath: shown.resolvedPath } : {}),
      ...(shown.resolved ? { resolved: true } : {}),
    });
    items = widened;
    index = target;
    // Navigation only: `onIndexChange` stays for a real media change.
    paintHeader(items[index]);
  }
  async function widen() {
    if (typeof options.loadCollection !== 'function') return;
    try {
      const result = await options.loadCollection(items[index]);
      adopt(result);
    } catch {
      /* The clicked asset is already on screen: a failed gallery stays quiet. */
    }
  }
  function apply(command) {
    const zoomable = items[index].kind === 'image';
    switch (command) {
      case 'next':
        return show(index + 1);
      case 'prev':
        return show(index - 1);
      case 'first':
        return show(0);
      case 'last':
        return show(items.length - 1);
      case 'zoomIn':
        return zoomable && setView(zoomAt(view, stepScale(view.scale, 1), { x: 0, y: 0 }));
      case 'zoomOut':
        return zoomable && setView(zoomAt(view, stepScale(view.scale, -1), { x: 0, y: 0 }));
      case 'reset':
        return zoomable && setView({ ...FIT });
      case 'panUp':
        return zoomable && setView({ ...view, y: view.y + PAN_STEP });
      case 'panDown':
        return zoomable && setView({ ...view, y: view.y - PAN_STEP });
      case 'panLeft':
        return zoomable && setView({ ...view, x: view.x + PAN_STEP });
      case 'panRight':
        return zoomable && setView({ ...view, x: view.x - PAN_STEP });
      default:
        return undefined;
    }
  }

  previous.onclick = () => apply('prev');
  next.onclick = () => apply('next');
  out.onclick = () => apply('zoomOut');
  into.onclick = () => apply('zoomIn');
  reset.onclick = () => apply('reset');
  close.onclick = () => dialog.close();
  frame.addEventListener(
    'wheel',
    (event) => {
      if (items[index].kind !== 'image' || !frame.querySelector('img')) return;
      event.preventDefault();
      const delta = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 400 : 1);
      setView(zoomAt(view, wheelScale(view.scale, delta), pointerIn(event)));
    },
    { passive: false },
  );
  dialog.addEventListener('keydown', (event) => {
    if (event.defaultPrevented) return;
    // Native player keys (seek, volume, play) stay with a focused player.
    const inPlayer = event.target?.matches?.('video, audio');
    if (inPlayer && !event.shiftKey && event.key !== 'Home' && event.key !== 'End') return;
    const command = viewerAction(event);
    if (!command) return;
    event.preventDefault();
    apply(command);
  });
  dialog.addEventListener('click', (event) => {
    // Read and clear on every click: a drag that ends anywhere must not leave
    // a stale flag that swallows the next click on the background.
    const moved = dragged;
    dragged = false;
    if (moved || (event.target !== dialog && event.target !== stage && event.target !== frame)) return;
    dialog.close();
  });
  const onResize = () => setView(view);
  window.addEventListener('resize', onResize);
  dialog.addEventListener('close', () => {
    closed = true;
    generation++;
    releasePlayer();
    window.removeEventListener('resize', onResize);
    dialog.remove();
    if (current === handle) current = null;
    options.onClose?.();
    if (opener?.isConnected) opener.focus?.({ preventScroll: true });
  });

  document.body.append(dialog);
  void render();
  dialog.showModal();
  close.focus({ preventScroll: true });
  // The background gallery starts only once the clicked asset is on screen:
  // the request must never share the frame that paints the preview.
  afterPaint(() => {
    if (!closed) void widen();
  });
  const handle = {
    element: dialog,
    show,
    close: () => dialog.close(),
    get items() {
      return items;
    },
    get index() {
      return index;
    },
  };
  current = handle;
  return handle;
}

/** The viewer that is open right now, or null. Opening a new one closes it. */
export const activeMediaViewer = () => current;
