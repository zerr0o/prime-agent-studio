import test from 'node:test';
import assert from 'node:assert/strict';
import {
  FIT,
  MAX_SCALE,
  MIN_SCALE,
  activeMediaViewer,
  clampPan,
  clampScale,
  mediaKindFor,
  normalizeMediaItems,
  openMediaViewer,
  setMediaCollectionSource,
  stepIndex,
  stepScale,
  viewerAction,
  wheelScale,
  zoomAt,
} from '../public/media-viewer.js';

// --- pure geometry -------------------------------------------------------

test('zoom factors stay inside the usable range whatever the input', () => {
  assert.equal(clampScale(0.1), MIN_SCALE);
  assert.equal(clampScale(99), MAX_SCALE);
  assert.equal(clampScale('nope'), MIN_SCALE);
  assert.equal(clampScale(undefined), MIN_SCALE);
  assert.equal(clampScale(2.5), 2.5);
  // A wheel notch up enlarges, a notch down shrinks, both bounded.
  assert.ok(wheelScale(1, -120) > 1);
  assert.equal(wheelScale(1, 120), MIN_SCALE);
  assert.equal(wheelScale(MAX_SCALE, -5000), MAX_SCALE);
  assert.ok(stepScale(1, 1) > 1 && stepScale(stepScale(1, 1), -1) === 1);
  assert.equal(stepScale(MIN_SCALE, -1), MIN_SCALE);
});

test('zooming around a pointer keeps that exact pixel under the pointer', () => {
  const pointer = { x: 120, y: -60 };
  const zoomed = zoomAt(FIT, 3, pointer);
  assert.equal(zoomed.scale, 3);
  // Screen position of the anchored content point must not move:
  // screen = content * scale + offset, with content = (pointer - offset) / scale.
  const content = { x: (pointer.x - 0) / 1, y: (pointer.y - 0) / 1 };
  assert.ok(Math.abs(content.x * zoomed.scale + zoomed.x - pointer.x) < 1e-9);
  assert.ok(Math.abs(content.y * zoomed.scale + zoomed.y - pointer.y) < 1e-9);
  // Zooming back out to fit returns to the centred, unshifted view.
  const back = zoomAt(zoomed, MIN_SCALE, pointer);
  assert.deepEqual(clampPan(back, { width: 400, height: 300, viewWidth: 400, viewHeight: 300 }), FIT);
  assert.equal(zoomAt({ scale: 2, x: 10, y: 10 }, 2, undefined).x, 10);
});

test('panning stops where the media edges meet the frame', () => {
  const bounds = { width: 400, height: 300, viewWidth: 400, viewHeight: 300 };
  // At fit the media exactly covers the frame: no pan is possible.
  assert.deepEqual(clampPan({ scale: 1, x: 500, y: -500 }, bounds), FIT);
  // At 2x, half of the extra width is reachable on each side.
  assert.deepEqual(clampPan({ scale: 2, x: 999, y: -999 }, bounds), { scale: 2, x: 200, y: -150 });
  assert.deepEqual(clampPan({ scale: 2, x: -999, y: 999 }, bounds), { scale: 2, x: -200, y: 150 });
  assert.deepEqual(clampPan({ scale: 2, x: 50, y: NaN }, bounds), { scale: 2, x: 50, y: 0 });
  // Missing measurements never produce NaN offsets.
  assert.deepEqual(clampPan({ scale: 4, x: 10, y: 10 }, undefined), { scale: 4, x: 0, y: 0 });
});

test('navigation clamps at both ends instead of wrapping', () => {
  assert.equal(stepIndex(0, -1, 3), 0);
  assert.equal(stepIndex(2, 1, 3), 2);
  assert.equal(stepIndex(1, 1, 3), 2);
  assert.equal(stepIndex(9, 0, 3), 2);
  assert.equal(stepIndex(-4, 0, 3), 0);
  assert.equal(stepIndex('x', 1, 0), 0);
});

test('keyboard maps to navigation, zoom and panning without stealing shortcuts', () => {
  const press = (key, extra = {}) => viewerAction({ key, ...extra });
  assert.equal(press('ArrowRight'), 'next');
  assert.equal(press('ArrowLeft'), 'prev');
  assert.equal(press('ArrowRight', { shiftKey: true }), 'panRight');
  assert.equal(press('ArrowLeft', { shiftKey: true }), 'panLeft');
  assert.equal(press('ArrowUp'), 'panUp');
  assert.equal(press('ArrowDown'), 'panDown');
  assert.equal(press('Home'), 'first');
  assert.equal(press('End'), 'last');
  for (const key of ['+', '=', 'Add']) assert.equal(press(key), 'zoomIn');
  for (const key of ['-', '_', 'Subtract']) assert.equal(press(key), 'zoomOut');
  assert.equal(press('0'), 'reset');
  assert.equal(press('a'), null);
  // Browser and system shortcuts keep their meaning.
  for (const modifier of ['ctrlKey', 'metaKey', 'altKey'])
    assert.equal(press('ArrowRight', { [modifier]: true }), null);
  assert.equal(viewerAction(null), null);
});

// --- item format ---------------------------------------------------------

test('media kinds come from the shared index classification', () => {
  // media-index.js owns the allowlist; the viewer only re-exports it so the
  // chat callers have one import, and must agree with it item by item.
  assert.equal(mediaKindFor({ name: 'photo.PNG' }), 'image');
  assert.equal(mediaKindFor({ path: 'clips/demo.mp4' }), 'video');
  assert.equal(mediaKindFor({ name: 'guide.pdf' }), 'pdf');
  assert.equal(mediaKindFor({ name: 'notes.txt' }), 'other');
  assert.equal(mediaKindFor({ mimeType: 'image/webp' }), 'image');
  // SVG is outside the streamable allowlist, so it is never a playable kind.
  assert.equal(mediaKindFor({ name: 'logo.svg' }), 'other');
  // An explicit kind always wins, so a resolved item is never reclassified.
  assert.equal(mediaKindFor({ kind: 'video', name: 'photo.png' }), 'video');
  // A Studio media URL only names the file in its query, which the viewer
  // reads for both the caption and the kind.
  const [sound] = normalizeMediaItems([{ url: '/api/project-files/media?cwd=x&path=son.flac' }]);
  assert.deepEqual([sound.kind, sound.name], ['audio', 'son.flac']);
});

test('items keep unknown fields, gain a name, and only drop unusable entries', () => {
  const items = normalizeMediaItems([
    null,
    { url: '', name: 'vide' },
    { src: 'data:image/png;base64,AAA', origin: 'attachment', custom: 42 },
    { path: 'docs/clip.mp4', url: null },
    { url: '/api/project-files/image?cwd=p&reference=docs%2Fa%20b.png' },
    { url: 'x.webm', name: 'Dossier/sous/film.webm', id: 'ref:film' },
  ]);
  assert.deepEqual(
    items.map((item) => [item.kind, item.name]),
    [
      ['image', ''],
      ['video', 'clip.mp4'],
      ['image', 'a b.png'],
      ['video', 'film.webm'],
    ],
  );
  assert.equal(items[0].custom, 42);
  assert.equal(items[0].origin, 'attachment');
  assert.equal(items[3].id, 'ref:film');
  assert.ok(items[0].id.endsWith(':data:image/png;base64,AAA'));
  // A single item is accepted directly, like one inline image.
  assert.equal(normalizeMediaItems({ url: 'a.png' }).length, 1);
  assert.deepEqual(normalizeMediaItems(undefined), []);
});

// --- viewer behaviour on a minimal DOM -----------------------------------

const matchOne = (node, selector) =>
  selector.startsWith('.')
    ? node.className.split(/\s+/).includes(selector.slice(1))
    : node.tagName === selector.toUpperCase();
const descendants = (node) =>
  node.childNodes.flatMap((child) => (child.nodeType === 1 ? [child, ...descendants(child)] : []));

function makeElement(tag) {
  const node = {
    nodeType: 1,
    tagName: String(tag).toUpperCase(),
    className: '',
    dataset: {},
    style: {},
    hidden: false,
    disabled: false,
    isConnected: true,
    childNodes: [],
    parentNode: null,
    attributes: new Map(),
    listeners: new Map(),
    offsetWidth: 800,
    offsetHeight: 600,
    clientWidth: 400,
    clientHeight: 300,
    get firstChild() {
      return node.childNodes[0] ?? null;
    },
    get textContent() {
      return node.childNodes.map((child) => (child.nodeType === 3 ? child.data : child.textContent)).join('');
    },
    append(...children) {
      for (const child of children) {
        child.parentNode = node;
        node.childNodes.push(child);
      }
    },
    replaceChildren(...children) {
      for (const child of node.childNodes) child.parentNode = null;
      node.childNodes = [];
      node.append(...children);
    },
    remove() {
      if (node.parentNode)
        node.parentNode.childNodes = node.parentNode.childNodes.filter((child) => child !== node);
      node.parentNode = null;
      node.isConnected = false;
    },
    setAttribute(name, value) {
      node.attributes.set(name, String(value));
    },
    getAttribute(name) {
      return node.attributes.has(name) ? node.attributes.get(name) : null;
    },
    removeAttribute(name) {
      node.attributes.delete(name);
      if (name === 'src') node.src = '';
    },
    addEventListener(type, handler) {
      node.listeners.set(type, [...(node.listeners.get(type) || []), handler]);
    },
    removeEventListener(type, handler) {
      node.listeners.set(
        type,
        (node.listeners.get(type) || []).filter((entry) => entry !== handler),
      );
    },
    dispatch(type, event = {}) {
      for (const handler of [...(node.listeners.get(type) || [])])
        handler({ type, target: node, preventDefault() {}, ...event });
    },
    matches: (selector) => selector.split(',').some((part) => matchOne(node, part.trim())),
    querySelector: (selector) => descendants(node).find((child) => child.matches(selector)) ?? null,
    querySelectorAll: (selector) => descendants(node).filter((child) => child.matches(selector)),
    classList: {
      contains: (name) => node.className.split(/\s+/).includes(name),
      add(name) {
        if (!node.classList.contains(name)) node.className = `${node.className} ${name}`.trim();
      },
      remove(name) {
        node.className = node.className
          .split(/\s+/)
          .filter((entry) => entry !== name)
          .join(' ');
      },
      toggle(name, force) {
        if (force) node.classList.add(name);
        else node.classList.remove(name);
      },
    },
    focus() {
      document.activeElement = node;
    },
    getBoundingClientRect: () => ({ left: 0, top: 0, width: node.clientWidth, height: node.clientHeight }),
    showModal() {
      node.open = true;
    },
    close() {
      node.open = false;
      node.dispatch('close');
    },
    load() {},
    pause() {},
  };
  return node;
}

function installDOM() {
  const body = makeElement('body');
  const document = {
    nodeType: 9,
    body,
    activeElement: body,
    createElement: makeElement,
    createTextNode: (data) => ({ nodeType: 3, data: String(data), parentNode: null }),
  };
  const previous = [globalThis.document, globalThis.window];
  globalThis.document = document;
  globalThis.window = { addEventListener() {}, removeEventListener() {} };
  return () => {
    globalThis.document = previous[0];
    globalThis.window = previous[1];
  };
}

const pictures = (count) =>
  Array.from({ length: count }, (unused, index) => ({
    kind: 'image',
    url: `/api/project-files/image?reference=p${index}.png`,
    name: `p${index}.png`,
  }));
const parts = (dialog) => ({
  name: dialog.querySelector('.media-viewer-name'),
  count: dialog.querySelector('.media-viewer-count'),
  loading: dialog.querySelector('.media-viewer-loading'),
  open: dialog.querySelector('.media-viewer-open'),
  folder: dialog.querySelector('.media-viewer-folder'),
  download: dialog.querySelector('.media-viewer-download'),
  level: dialog.querySelector('.media-viewer-level'),
  previous: dialog.querySelector('.media-viewer-prev'),
  next: dialog.querySelector('.media-viewer-next'),
  zoom: dialog.querySelector('.media-viewer-zoom'),
  frame: dialog.querySelector('.media-viewer-frame'),
  reset: dialog.querySelector('.media-viewer-reset'),
  zoomIn: dialog.querySelector('.media-viewer-zoom-in'),
  zoomOut: dialog.querySelector('.media-viewer-zoom-out'),
  note: dialog.querySelector('.media-viewer-note'),
});

test('the viewer opens on the clicked item and walks the collection both ways', (t) => {
  t.after(installDOM());
  const seen = [];
  const handle = openMediaViewer(pictures(3), 1, { onIndexChange: (index) => seen.push(index) });
  const ui = parts(handle.element);
  assert.equal(handle.index, 1);
  assert.equal(ui.count.textContent, '2 / 3');
  assert.equal(handle.element.open, true);
  // Buttons and keyboard share one path, and the ends stay reachable.
  ui.next.onclick();
  assert.equal(ui.count.textContent, '3 / 3');
  assert.equal(ui.next.disabled, true);
  handle.element.dispatch('keydown', { key: 'ArrowRight' });
  assert.equal(handle.index, 2);
  handle.element.dispatch('keydown', { key: 'Home' });
  assert.equal(handle.index, 0);
  assert.equal(ui.previous.disabled, true);
  assert.equal(ui.next.disabled, false);
  handle.element.dispatch('keydown', { key: 'End' });
  assert.equal(ui.count.textContent, '3 / 3');
  // Re-asking for the item already shown does not fire the change again.
  assert.deepEqual(seen, [1, 2, 0, 2]);
  seen.length = 0;
  // The focused arrow never stays disabled: focus follows to the other one.
  handle.element.dispatch('keydown', { key: 'Home' });
  document.activeElement = ui.previous;
  handle.element.dispatch('keydown', { key: 'ArrowRight' });
  assert.equal(document.activeElement, ui.previous);
  handle.element.dispatch('keydown', { key: 'Home' });
  assert.equal(document.activeElement, ui.next);
  handle.close();
  assert.equal(handle.element.isConnected, false);
  assert.equal(activeMediaViewer(), null);
});

test('a single item hides navigation and the counter', (t) => {
  t.after(installDOM());
  const handle = openMediaViewer(pictures(1));
  const ui = parts(handle.element);
  assert.equal(ui.previous.hidden, true);
  assert.equal(ui.next.hidden, true);
  assert.equal(ui.count.hidden, true);
  handle.close();
});

test('wheel, buttons and reset drive the same bounded zoom state', (t) => {
  t.after(installDOM());
  const handle = openMediaViewer(pictures(2));
  const ui = parts(handle.element);
  const image = () => ui.frame.querySelector('img');
  assert.equal(ui.level.textContent, 'Zoom 100 %');
  assert.equal(ui.zoomOut.disabled, true);
  assert.equal(ui.reset.disabled, true);
  // Wheel up at a corner enlarges and shifts the view towards that corner.
  ui.frame.dispatch('wheel', { deltaY: -600, deltaMode: 0, clientX: 380, clientY: 20 });
  assert.notEqual(ui.level.textContent, 'Zoom 100 %');
  assert.ok(ui.frame.classList.contains('is-zoomed'));
  assert.ok(image().style.transform.includes('scale('));
  assert.ok(ui.frame.querySelector('img').style.transform.startsWith('translate3d(-'));
  assert.equal(ui.zoomOut.disabled, false);
  // The reset button restores the fitted, centred view.
  ui.reset.onclick();
  assert.equal(ui.level.textContent, 'Zoom 100 %');
  assert.equal(image().style.transform, 'translate3d(0px, 0px, 0) scale(1)');
  assert.equal(ui.frame.classList.contains('is-zoomed'), false);
  // Keyboard zoom and panning agree with the buttons.
  handle.element.dispatch('keydown', { key: '+' });
  const enlarged = ui.level.textContent;
  handle.element.dispatch('keydown', { key: 'ArrowUp' });
  assert.ok(image().style.transform.includes('0px, 64px'));
  handle.element.dispatch('keydown', { key: 'ArrowRight', shiftKey: true });
  assert.ok(image().style.transform.startsWith('translate3d(-64px'));
  handle.element.dispatch('keydown', { key: '0' });
  assert.equal(ui.level.textContent, 'Zoom 100 %');
  assert.notEqual(enlarged, 'Zoom 100 %');
  // Zooming in repeatedly stops at the maximum.
  for (let step = 0; step < 20; step++) ui.zoomIn.onclick();
  assert.equal(ui.level.textContent, `Zoom ${MAX_SCALE * 100} %`);
  assert.equal(ui.zoomIn.disabled, true);
  // Moving to another picture always starts fitted again.
  ui.next.onclick();
  assert.equal(ui.level.textContent, 'Zoom 100 %');
  handle.close();
});

test('video items hide the zoom tools, keep player keys and release the stream', (t) => {
  t.after(installDOM());
  const handle = openMediaViewer(
    [
      { kind: 'video', url: '/api/project-files/media?path=demo.mp4', name: 'demo.mp4', downloadUrl: '/d' },
      ...pictures(1),
    ],
    0,
  );
  const ui = parts(handle.element);
  const player = ui.frame.querySelector('video');
  assert.equal(ui.zoom.hidden, true);
  assert.equal(player.controls, true);
  assert.equal(handle.element.querySelector('.media-viewer-download').hidden, false);
  // Arrow keys inside the player stay with the player (seek and volume).
  handle.element.dispatch('keydown', { key: 'ArrowRight', target: player });
  assert.equal(handle.index, 0);
  // Shift keeps the viewer shortcut available from the player.
  handle.element.dispatch('keydown', { key: 'ArrowRight', target: ui.next });
  assert.equal(handle.index, 1);
  assert.equal(ui.zoom.hidden, false);
  assert.equal(player.src, '');
  // The picture has no download route of its own: the displayed file is the
  // one to save, so the action stays available.
  assert.equal(ui.download.hidden, false);
  assert.equal(ui.download.href, pictures(1)[0].url);
  handle.close();
});

test('an item without a URL is resolved once, and failures explain themselves', async (t) => {
  t.after(installDOM());
  const asked = [];
  const handle = openMediaViewer([{ kind: 'video', path: 'clips/demo.mp4', name: 'demo.mp4' }], 0, {
    resolve: async (item) => {
      asked.push(item.path);
      return { url: '/api/project-files/media?cwd=p&path=clips/demo.mp4', downloadUrl: '/dl' };
    },
  });
  assert.equal(parts(handle.element).loading.hidden, false);
  await new Promise((done) => setTimeout(done, 0));
  assert.deepEqual(asked, ['clips/demo.mp4']);
  assert.equal(parts(handle.element).frame.querySelector('video').src.includes('clips/demo.mp4'), true);
  handle.close();

  const failing = openMediaViewer([{ kind: 'video', path: 'gone.mp4' }], 0, {
    resolve: async () => {
      throw new Error('missing');
    },
  });
  await new Promise((done) => setTimeout(done, 0));
  assert.match(parts(failing.element).note.textContent, /déplacé|moved/);
  failing.close();
});

test('unknown kinds explain the download path and a second open replaces the first', (t) => {
  t.after(installDOM());
  const first = openMediaViewer([{ url: '/api/files/abc', name: 'archive.zip' }]);
  assert.ok(parts(first.element).note.textContent.length > 0);
  assert.equal(parts(first.element).zoom.hidden, true);
  const second = openMediaViewer(pictures(1));
  assert.equal(first.element.isConnected, false);
  assert.equal(activeMediaViewer(), second);
  second.close();
  // Nothing opens without items or without a document.
  assert.equal(openMediaViewer([]), null);
});

test('a registered collection source widens a local collection once', (t) => {
  t.after(installDOM());
  const calls = [];
  const release = setMediaCollectionSource((items, index, options) => {
    calls.push([items.length, index, options.origin]);
    return { items: [...pictures(2), ...items, ...pictures(2)], index: index + 2 };
  });
  t.after(release);
  const handle = openMediaViewer(pictures(1), 0, { origin: 'attachment' });
  assert.deepEqual(calls, [[1, 0, 'attachment']]);
  assert.equal(handle.items.length, 5);
  assert.equal(handle.index, 2);
  assert.equal(parts(handle.element).count.textContent, '3 / 5');
  handle.close();
  // An explicit opt-out keeps the caller's own list.
  const exact = openMediaViewer(pictures(1), 0, { collection: false });
  assert.equal(exact.items.length, 1);
  exact.close();
  // A failing source never blocks the preview.
  release();
  setMediaCollectionSource(() => {
    throw new Error('gallery offline');
  });
  const fallback = openMediaViewer(pictures(3), 1);
  assert.equal(fallback.items.length, 3);
  assert.equal(fallback.index, 1);
  fallback.close();
  setMediaCollectionSource(null);
  assert.equal(openMediaViewer(pictures(1)).items.length, 1);
  activeMediaViewer()?.close();
});

test('a broken linked picture is retried once through the resolver', async (t) => {
  t.after(installDOM());
  const asked = [];
  const handle = openMediaViewer(
    [{ kind: 'image', url: '/api/project-files/image?reference=huge.png', name: 'huge.png' }],
    0,
    {
      resolve: async (item) => {
        asked.push(item.name);
        return { url: '/api/project-files/media?cwd=p&path=huge.png' };
      },
    },
  );
  const frame = () => parts(handle.element).frame;
  frame().querySelector('img').onerror();
  await new Promise((done) => setTimeout(done, 0));
  assert.deepEqual(asked, ['huge.png']);
  assert.equal(frame().querySelector('img').src, '/api/project-files/media?cwd=p&path=huge.png');
  // A second failure is final: the note explains it instead of looping.
  frame().querySelector('img').onerror();
  await new Promise((done) => setTimeout(done, 0));
  assert.deepEqual(asked, ['huge.png']);
  assert.match(parts(handle.element).note.textContent, /déplacé|moved/);
  handle.close();

  // Without a resolver the viewer reports the failure to its caller.
  const seen = [];
  const plain = openMediaViewer([{ kind: 'image', url: 'gone.png' }], 0, {
    onError: (item) => seen.push(item.name),
  });
  parts(plain.element).frame.querySelector('img').onerror();
  assert.deepEqual(seen, ['gone.png']);
  plain.close();
});

// --- visible progress ----------------------------------------------------

const tick = () => new Promise((done) => setTimeout(done, 0));

test('the stage shows progress until the media really is ready', (t) => {
  t.after(installDOM());
  const handle = openMediaViewer(pictures(2));
  const ui = parts(handle.element);
  // Creating the element proves nothing: the wait ends on the decode.
  assert.equal(ui.loading.hidden, false);
  assert.equal(ui.frame.classList.contains('is-loading'), true);
  ui.frame.querySelector('img').onload();
  assert.equal(ui.loading.hidden, true);
  assert.equal(ui.frame.classList.contains('is-loading'), false);
  // Each move waits again, so a slow picture never shows the previous one.
  ui.next.onclick();
  assert.equal(ui.loading.hidden, false);
  handle.close();

  const video = openMediaViewer([{ kind: 'video', url: '/api/project-files/media?path=demo.mp4' }]);
  const player = parts(video.element).frame.querySelector('video');
  assert.equal(parts(video.element).loading.hidden, false);
  player.onloadedmetadata();
  assert.equal(parts(video.element).loading.hidden, true);
  video.close();

  // A media that can never be shown stops the progress instead of spinning.
  const broken = openMediaViewer([{ url: '/api/files/abc', name: 'archive.zip' }]);
  assert.equal(parts(broken.element).loading.hidden, true);
  broken.close();
});

// --- native actions ------------------------------------------------------

const ALLOWED = { cwd: 'C:/p', nativeFileOpen: true, online: true, readOnly: false, remote: false };
const linked = () => [
  {
    kind: 'image',
    url: '/api/project-files/image?cwd=C%3A%2Fp&reference=a.png',
    name: 'a.png',
    path: 'a.png',
    cwd: 'C:/p',
    basePath: 'docs/notes.md',
  },
];

test('the native actions reuse the project routes and report back', async (t) => {
  t.after(installDOM());
  const calls = [];
  const notes = [];
  const handle = openMediaViewer(linked(), 0, {
    api: async (route, init) => {
      calls.push([route, init.body]);
    },
    context: () => ALLOWED,
    toast: (message, error) => notes.push([typeof message === 'function' ? message() : message, !!error]),
    // The reference written in a message is not a usable path: it is resolved
    // once, exactly like the stream route does.
    resolve: async () => ({
      url: '/api/project-files/media?cwd=C%3A%2Fp&path=docs/a.png',
      resolvedPath: 'docs/a.png',
    }),
  });
  const ui = parts(handle.element);
  assert.equal(ui.open.hidden, false);
  assert.equal(ui.folder.hidden, false);
  await ui.open.onclick();
  await ui.folder.onclick();
  assert.deepEqual(calls, [
    ['/api/project-files/open', { cwd: 'C:/p', path: 'docs/a.png', external: false }],
    // The resolved path already starts at the project root, so the reference
    // of the message must not be applied a second time.
    ['/api/projects/open', { cwd: 'C:/p', reference: 'docs/a.png', basePath: '' }],
  ]);
  assert.deepEqual(
    notes.map((entry) => entry[1]),
    [false, false],
  );
  assert.match(notes[0][0], /PC/);
  handle.close();

  // A refused action explains itself and leaves the button usable.
  const failures = [];
  const failing = openMediaViewer(linked(), 0, {
    api: async () => {
      throw new Error('Ce fichier est introuvable.');
    },
    context: ALLOWED,
    toast: (message, error) =>
      failures.push([String(typeof message === 'function' ? message() : message), !!error]),
  });
  await parts(failing.element).open.onclick();
  assert.deepEqual(failures, [['Ce fichier est introuvable.', true]]);
  assert.equal(parts(failing.element).open.disabled, false);
  failing.close();
});

test('native actions stay hidden without the flags, the api or a local file', (t) => {
  t.after(installDOM());
  const api = async () => {};
  for (const patch of [{ readOnly: true }, { nativeFileOpen: false }, { online: false }]) {
    const denied = openMediaViewer(linked(), 0, { api, context: { ...ALLOWED, ...patch } });
    assert.equal(parts(denied.element).open.hidden, true, JSON.stringify(patch));
    assert.equal(parts(denied.element).folder.hidden, true, JSON.stringify(patch));
    denied.close();
  }
  // No api: the caller opted out of the native actions altogether.
  const plain = openMediaViewer(linked(), 0, { context: ALLOWED });
  assert.equal(parts(plain.element).open.hidden, true);
  assert.equal(parts(plain.element).folder.hidden, true);
  plain.close();
  // A pasted picture has no file on this PC, but still downloads.
  const pasted = openMediaViewer(
    [{ kind: 'image', url: 'data:image/png;base64,AAA', name: 'collé.png' }],
    0,
    {
      api,
      context: ALLOWED,
    },
  );
  const ui = parts(pasted.element);
  assert.equal(ui.open.hidden, true);
  assert.equal(ui.folder.hidden, true);
  assert.equal(ui.download.hidden, false);
  pasted.close();
  // Opening the file on another PC is refused server side: never offered.
  const outside = openMediaViewer([{ ...linked()[0], external: true }], 0, {
    api,
    context: { ...ALLOWED, remote: true },
  });
  assert.equal(parts(outside.element).open.hidden, true);
  assert.equal(parts(outside.element).folder.hidden, false);
  outside.close();
});

// --- background collection ----------------------------------------------

test('the clicked asset opens at once and the gallery arrives behind it', async (t) => {
  t.after(installDOM());
  const seen = [];
  const asked = [];
  const gallery = pictures(4);
  const handle = openMediaViewer([{ kind: 'image', url: gallery[2].url, name: 'p2.png' }], 0, {
    onIndexChange: (index) => seen.push(index),
    loadCollection: async (item) => {
      asked.push(item.url);
      return { items: gallery, index: 2 };
    },
  });
  const ui = parts(handle.element);
  // Nothing was awaited: the picture is already on screen, alone.
  assert.equal(asked.length, 0);
  assert.equal(ui.count.hidden, true);
  assert.equal(handle.items.length, 1);
  const image = ui.frame.querySelector('img');
  image.onload();
  ui.zoomIn.onclick();
  const zoomed = ui.level.textContent;

  await tick();
  await tick();
  assert.deepEqual(asked, [gallery[2].url]);
  assert.equal(handle.items.length, 4);
  assert.equal(handle.index, 2);
  assert.equal(ui.count.textContent, '3 / 4');
  assert.equal(ui.previous.hidden, false);
  // The media itself was never rebuilt: same element, same zoom.
  assert.equal(ui.frame.querySelector('img'), image);
  assert.equal(ui.level.textContent, zoomed);
  assert.notEqual(zoomed, 'Zoom 100 %');
  assert.deepEqual(seen, [0]);
  // The rest of the conversation is reachable, and leaving refits.
  ui.next.onclick();
  assert.equal(handle.index, 3);
  assert.equal(ui.level.textContent, 'Zoom 100 %');
  handle.close();
});

test('a background collection never fights the viewer it was opened from', async (t) => {
  t.after(installDOM());
  // Closing first: the answer is dropped instead of reopening a gallery.
  const closedEarly = openMediaViewer(pictures(1), 0, {
    loadCollection: async () => ({ items: pictures(5), index: 0 }),
  });
  closedEarly.close();
  await tick();
  await tick();
  assert.equal(closedEarly.items.length, 1);

  // A failing or empty gallery keeps the caller's own list.
  for (const loadCollection of [
    async () => {
      throw new Error('history offline');
    },
    async () => undefined,
    async () => ({ items: [], index: 0 }),
  ]) {
    const kept = openMediaViewer(pictures(1), 0, { loadCollection });
    await tick();
    await tick();
    assert.equal(kept.items.length, 1);
    assert.equal(kept.index, 0);
    kept.close();
  }

  // Moved on before the answer, and the answer does not contain that picture:
  // the local collection stays, so the counter never lies.
  const moved = openMediaViewer(pictures(2), 1, {
    loadCollection: async () => ({ items: [{ url: 'z0.png' }, { url: 'z1.png' }], index: 0 }),
  });
  await tick();
  await tick();
  assert.equal(moved.items.length, 2);
  assert.equal(moved.index, 1);
  moved.close();

  // Moved on and still present: the gallery follows the picture on screen.
  const followed = openMediaViewer(pictures(3), 2, {
    loadCollection: async () => ({ items: [...pictures(3)].reverse(), index: 2 }),
  });
  await tick();
  await tick();
  assert.equal(followed.index, 0);
  assert.equal(parts(followed.element).count.textContent, '1 / 3');
  followed.close();
});

test('the gallery entry completes the item it replaces, keeping what is loaded', async (t) => {
  t.after(installDOM());
  const handle = openMediaViewer([{ kind: 'image', url: '/blob/inline.png', name: 'inline.png' }], 0, {
    api: async () => {},
    context: ALLOWED,
    loadCollection: async () => ({
      items: [
        {
          kind: 'image',
          url: '/blob/inline.png',
          name: 'photo du rapport',
          path: 'docs/photo.png',
          cwd: 'C:/p',
          basePath: 'docs/rapport.md',
          downloadUrl: '/api/project-files/download?cwd=C%3A%2Fp&path=docs/photo.png',
        },
        ...pictures(1),
      ],
      index: 0,
    }),
  });
  const ui = parts(handle.element);
  assert.equal(ui.open.hidden, true);
  await tick();
  await tick();
  const item = handle.items[handle.index];
  assert.equal(item.url, '/blob/inline.png');
  assert.equal(item.path, 'docs/photo.png');
  // The file is known now, so the native actions and the download appear.
  assert.equal(ui.open.hidden, false);
  assert.equal(ui.folder.hidden, false);
  assert.equal(ui.download.href, '/api/project-files/download?cwd=C%3A%2Fp&path=docs/photo.png');
  assert.equal(ui.name.textContent, 'photo du rapport');
  handle.close();
});
