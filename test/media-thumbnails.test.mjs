import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CACHE_LIMIT,
  CONCURRENCY,
  THUMBNAIL_SIZE,
  clearThumbnailCache,
  createMediaThumbnails,
  formatDuration,
  isThumbnailSource,
  thumbnailGeometry,
  thumbnailKey,
} from '../public/media-thumbnails.js';

// --- pure helpers --------------------------------------------------------

test('a thumbnail is the centred square of the source, never an enlargement', () => {
  // Landscape: the sides are cropped, the full height is kept.
  assert.deepEqual(thumbnailGeometry(800, 600, 256), { sx: 100, sy: 0, crop: 600, side: 256 });
  // Portrait: the top and bottom are cropped around the middle.
  assert.deepEqual(thumbnailGeometry(600, 1000, 256), { sx: 0, sy: 200, crop: 600, side: 256 });
  // A picture smaller than the nominal size keeps its own pixels.
  assert.deepEqual(thumbnailGeometry(90, 120, 256), { sx: 0, sy: 15, crop: 90, side: 90 });
  // Nothing drawable yields nothing to draw.
  assert.equal(thumbnailGeometry(0, 600, 256), null);
  assert.equal(thumbnailGeometry(640, NaN, 256), null);
  assert.equal(thumbnailGeometry(640, 480, 0), null);
  assert.equal(thumbnailGeometry(undefined, undefined), null);
});

test('durations read as a clock, and a still picture shows none', () => {
  assert.equal(formatDuration(83), '1:23');
  assert.equal(formatDuration(7), '0:07');
  assert.equal(formatDuration(3600), '1:00:00');
  assert.equal(formatDuration(4322.6), '1:12:03');
  assert.equal(formatDuration(0.4), '');
  assert.equal(formatDuration(Infinity), '');
  assert.equal(formatDuration(undefined), '');
});

test('the cache key names a file inside its project, not a bare path', () => {
  const key = thumbnailKey({ id: 'ref:docs/a.png', cwd: 'C:/one', basePath: '' });
  assert.equal(key, 'C:/one||ref:docs/a.png');
  // Same reference, another project: another thumbnail.
  assert.notEqual(key, thumbnailKey({ id: 'ref:docs/a.png', cwd: 'C:/two', basePath: '' }));
  // Any stable identity is enough, in order of trust.
  assert.equal(thumbnailKey({ path: 'a.png' }), '||a.png');
  assert.equal(thumbnailKey({ name: 'photo.png' }), '||photo.png');
  // Nothing identifying: no cache entry and, later, no work either.
  assert.equal(thumbnailKey({}), '');
  assert.equal(thumbnailKey(null), '');
});

test('only Studio routes and inline attachment bytes are ever fetched', (t) => {
  t.after(installLocation());
  assert.equal(isThumbnailSource('/api/project-files/media?cwd=p&path=a.png'), true);
  assert.equal(isThumbnailSource('/api/files/0d1e2f30-0000-4000-8000-000000000000'), true);
  assert.equal(isThumbnailSource('data:image/png;base64,AAAA'), true);
  assert.equal(isThumbnailSource('http://studio.test/api/project-files/media?path=a.png'), true);
  // Another origin would leak a request and taint the canvas.
  assert.equal(isThumbnailSource('https://example.com/a.png'), false);
  assert.equal(isThumbnailSource('//example.com/a.png'), false);
  // Only passive media bytes are read inline, never a script or a document.
  assert.equal(isThumbnailSource('data:text/html;base64,AAAA'), false);
  assert.equal(isThumbnailSource(''), false);
  assert.equal(isThumbnailSource(null), false);
});

// --- minimal DOM, canvas and network -------------------------------------

function makeElement(tag) {
  const node = {
    nodeType: 1,
    tagName: String(tag).toUpperCase(),
    className: '',
    dataset: {},
    style: {},
    src: '',
    isConnected: true,
    childNodes: [],
    parentNode: null,
    listeners: new Map(),
    append(...children) {
      for (const child of children) {
        child.parentNode = node;
        node.childNodes.push(child);
      }
    },
    remove() {
      if (node.parentNode)
        node.parentNode.childNodes = node.parentNode.childNodes.filter((child) => child !== node);
      node.parentNode = null;
    },
    removeAttribute(name) {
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
    dispatch(type) {
      for (const handler of [...(node.listeners.get(type) || [])]) handler({ type, target: node });
    },
    pause() {
      node.paused = true;
    },
    load() {
      node.loaded = true;
    },
  };
  return node;
}

function installLocation() {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'location');
  globalThis.location = { href: 'http://studio.test/', origin: 'http://studio.test' };
  return () => {
    if (previous) Object.defineProperty(globalThis, 'location', previous);
    else delete globalThis.location;
  };
}

// Whole environment the module touches: elements, intersection reports,
// network, decoder and canvas, each one observable.
function installEnvironment() {
  const world = {
    created: [],
    observers: [],
    requests: [],
    canvases: [],
    encoded: [],
    inFlight: 0,
    peak: 0,
    manualNetwork: false,
    picture: { width: 800, height: 600 },
    status: 200,
    length: '2048',
  };
  clearThumbnailCache();
  const restoreLocation = installLocation();
  const previous = {
    document: globalThis.document,
    IntersectionObserver: globalThis.IntersectionObserver,
    fetch: globalThis.fetch,
    createImageBitmap: globalThis.createImageBitmap,
  };
  globalThis.document = {
    createElement(tag) {
      const node = makeElement(tag);
      if (node.tagName === 'CANVAS') {
        node.draws = [];
        node.getContext = () => ({ drawImage: (...args) => node.draws.push(args) });
        node.toDataURL = (type, quality) => {
          world.encoded.push({ type, quality, side: node.width });
          return `data:image/webp;base64,THUMB${world.encoded.length - 1}`;
        };
        world.canvases.push(node);
      }
      world.created.push(node);
      return node;
    },
  };
  globalThis.IntersectionObserver = class {
    constructor(callback, options) {
      this.callback = callback;
      this.options = options;
      this.targets = new Set();
      this.disconnected = false;
      world.observers.push(this);
    }
    observe(target) {
      this.targets.add(target);
    }
    unobserve(target) {
      this.targets.delete(target);
    }
    disconnect() {
      this.targets.clear();
      this.disconnected = true;
    }
    // What the browser reports when the grid scrolls.
    report(target, isIntersecting) {
      this.callback([{ target, isIntersecting }], this);
    }
  };
  globalThis.fetch = (url, options = {}) => {
    const request = { url, signal: options.signal };
    world.requests.push(request);
    const response = {
      ok: world.status < 400,
      status: world.status,
      headers: new Map([['content-length', world.length]]),
      blob: async () => ({ origin: 'file', size: Number(world.length) }),
    };
    if (!world.manualNetwork) return Promise.resolve(response);
    world.inFlight++;
    world.peak = Math.max(world.peak, world.inFlight);
    const settled = () => {
      if (request.settled) return true;
      request.settled = true;
      world.inFlight--;
      return false;
    };
    return new Promise((resolve, reject) => {
      request.send = () => !settled() && resolve(response);
      options.signal?.addEventListener(
        'abort',
        () => !settled() && reject(new DOMException('aborted', 'AbortError')),
      );
    });
  };
  globalThis.createImageBitmap = async (blob) => ({
    ...world.picture,
    source: blob,
    close() {
      this.closed = true;
    },
  });
  world.restore = () => {
    globalThis.document = previous.document;
    globalThis.IntersectionObserver = previous.IntersectionObserver;
    globalThis.fetch = previous.fetch;
    globalThis.createImageBitmap = previous.createImageBitmap;
    restoreLocation();
    clearThumbnailCache();
  };
  return world;
}

const settle = async (ticks = 10) => {
  for (let index = 0; index < ticks; index++) await new Promise((resolve) => setTimeout(resolve, 0));
};
const tile = () => makeElement('span');
const images = (count, start = 0) =>
  Array.from({ length: count }, (unused, index) => ({
    id: `ref:p${start + index}.png`,
    kind: 'image',
    cwd: 'C:/project',
    url: `/api/project-files/image?reference=p${start + index}.png`,
    name: `p${start + index}.png`,
  }));
const pictureOf = (thumb) => thumb.childNodes.find((child) => child.tagName === 'IMG') || null;

// --- behaviour -----------------------------------------------------------

test('a visible tile gets one resized square picture, decoded from the file', async (t) => {
  const world = installEnvironment();
  t.after(world.restore);
  const grid = makeElement('div');
  const thumbs = createMediaThumbnails({ api: async () => ({}), grid });
  t.after(thumbs.disconnect);
  const [item] = images(1);
  const thumb = tile();
  thumbs.observe(thumb, item);
  const observer = world.observers[0];
  // Strictly visible: no margin ahead of the scroll, inside the grid only.
  assert.equal(observer.options.root, grid);
  assert.equal(observer.options.rootMargin, undefined);
  assert.equal(observer.options.threshold, 0);
  // Nothing is fetched before the tile is really on screen.
  assert.equal(world.requests.length, 0);
  observer.report(thumb, true);
  await settle();
  assert.equal(world.requests.length, 1);
  assert.equal(world.requests[0].url, item.url);
  // One img, and nothing else, is added to the tile the panel owns.
  const picture = pictureOf(thumb);
  assert.ok(picture);
  assert.equal(thumb.childNodes.length, 1);
  assert.equal(picture.alt, '');
  // A data URL, because the Studio pages allow `img-src 'self' data:` only:
  // a blob: picture would be blocked and stay empty.
  assert.equal(picture.src, 'data:image/webp;base64,THUMB0');
  // What it shows is the re-encoded square, not the original bytes.
  assert.deepEqual(world.encoded, [{ type: 'image/webp', quality: 0.8, side: THUMBNAIL_SIZE }]);
  assert.equal(world.canvases.length, 1);
  assert.deepEqual([world.canvases[0].width, world.canvases[0].height], [THUMBNAIL_SIZE, THUMBNAIL_SIZE]);
  // Centre crop of an 800x600 picture, drawn once at the thumbnail size.
  assert.deepEqual(
    world.canvases[0].draws.map((args) => args.slice(1)),
    [[100, 0, 600, 600, 0, 0, THUMBNAIL_SIZE, THUMBNAIL_SIZE]],
  );
  // A still picture carries no duration overlay.
  assert.equal(thumb.dataset.duration, undefined);
});

test('leaving the viewport cancels the decode, dequeues the rest and drops the picture', async (t) => {
  const world = installEnvironment();
  t.after(world.restore);
  world.manualNetwork = true;
  const thumbs = createMediaThumbnails({ api: async () => ({}), grid: makeElement('div'), concurrency: 1 });
  t.after(thumbs.disconnect);
  const items = images(2);
  const first = tile(),
    second = tile();
  thumbs.observe(first, items[0]);
  thumbs.observe(second, items[1]);
  const observer = world.observers[0];
  observer.report(first, true);
  observer.report(second, true);
  await settle();
  // One decode at a time: the second tile waits in the queue.
  assert.equal(world.requests.length, 1);
  // Scrolled away while loading: the request is cancelled at once.
  observer.report(first, false);
  assert.equal(world.requests[0].signal.aborted, true);
  await settle();
  assert.equal(pictureOf(first), null);
  // The freed slot goes to the tile that is still visible.
  assert.equal(world.requests.length, 2);
  assert.equal(world.requests[1].url, items[1].url);
  // A cancelled tile remembers no verdict: coming back asks again.
  observer.report(first, true);
  world.requests[1].send();
  await settle();
  assert.ok(pictureOf(second));
  assert.equal(world.requests.length, 3);
  // A queued tile that leaves before its turn never reaches the network.
  const third = tile();
  thumbs.observe(third, images(1, 9)[0]);
  observer.report(third, true);
  observer.report(third, false);
  await settle();
  assert.equal(world.requests.length, 3);
  assert.equal(pictureOf(third), null);
});

test('a tile coming back reuses the cached square instead of decoding again', async (t) => {
  const world = installEnvironment();
  t.after(world.restore);
  const thumbs = createMediaThumbnails({ api: async () => ({}), grid: makeElement('div') });
  t.after(thumbs.disconnect);
  const [item] = images(1);
  const thumb = tile();
  thumbs.observe(thumb, item);
  const observer = world.observers[0];
  observer.report(thumb, true);
  await settle();
  const url = pictureOf(thumb).src;
  observer.report(thumb, false);
  await settle();
  assert.equal(pictureOf(thumb), null);
  observer.report(thumb, true);
  // Immediate, with no second request and no second decode.
  assert.equal(pictureOf(thumb).src, url);
  assert.equal(world.requests.length, 1);
  assert.equal(world.canvases.length, 1);
  // Another tile showing the same file shares that one thumbnail, and so does
  // the next render of the panel, which builds a new watcher over one cache.
  const twin = tile();
  const next = createMediaThumbnails({ api: async () => ({}), grid: makeElement('div') });
  t.after(next.disconnect);
  next.observe(twin, { ...item });
  world.observers[1].report(twin, true);
  assert.equal(pictureOf(twin).src, url);
  assert.equal(world.requests.length, 1);
});

test('the cache stays bounded, and eviction never empties a painted tile', async (t) => {
  const world = installEnvironment();
  t.after(world.restore);
  const thumbs = createMediaThumbnails({ api: async () => ({}), grid: makeElement('div'), limit: 2 });
  t.after(thumbs.disconnect);
  const items = images(3);
  const tiles = items.map(() => tile());
  tiles.forEach((thumb, index) => thumbs.observe(thumb, items[index]));
  const observer = world.observers[0];
  for (const thumb of tiles) {
    observer.report(thumb, true);
    await settle();
  }
  assert.equal(world.requests.length, 3);
  // Two thumbnails are kept: the oldest one left the cache.
  observer.report(tiles[1], false);
  observer.report(tiles[1], true);
  assert.equal(world.requests.length, 3);
  assert.equal(pictureOf(tiles[1]).src, 'data:image/webp;base64,THUMB1');
  // The evicted one is decoded again when it comes back.
  observer.report(tiles[0], false);
  observer.report(tiles[0], true);
  await settle();
  assert.equal(world.requests.length, 4);
  assert.equal(pictureOf(tiles[0]).src, 'data:image/webp;base64,THUMB3');
  // Tile 2 was evicted by that fourth entry and still shows its picture: a
  // data URL stays valid once the img holds it.
  assert.equal(pictureOf(tiles[2]).src, 'data:image/webp;base64,THUMB2');
});

test('only a few files are decoded at a time, the rest wait their turn', async (t) => {
  const world = installEnvironment();
  t.after(world.restore);
  world.manualNetwork = true;
  const thumbs = createMediaThumbnails({ api: async () => ({}), grid: makeElement('div') });
  t.after(thumbs.disconnect);
  const items = images(8);
  const tiles = items.map(() => tile());
  tiles.forEach((thumb, index) => thumbs.observe(thumb, items[index]));
  const observer = world.observers[0];
  for (const thumb of tiles) observer.report(thumb, true);
  await settle();
  assert.equal(CONCURRENCY, 3);
  assert.equal(world.requests.length, CONCURRENCY);
  // Each finished decode lets exactly one more start, in grid order.
  world.requests[0].send();
  await settle();
  assert.equal(world.requests.length, CONCURRENCY + 1);
  assert.equal(world.requests[3].url, items[3].url);
  assert.ok(pictureOf(tiles[0]));
  assert.equal(pictureOf(tiles[4]), null);
  for (let index = 1; index < world.requests.length; index++) {
    world.requests[index].send();
    await settle(3);
    assert.ok(world.inFlight <= CONCURRENCY);
  }
  // Every visible tile is served, and never more than a few at a time.
  assert.equal(world.requests.length, items.length);
  assert.equal(world.peak, CONCURRENCY);
  assert.ok(tiles.every((thumb) => pictureOf(thumb)));
});

test('a video shows its first frame and its length, then releases the stream', async (t) => {
  const world = installEnvironment();
  t.after(world.restore);
  const asked = [];
  const api = async (path) => {
    asked.push(path);
    return { path: 'C:/project/clips/demo.mp4' };
  };
  const thumbs = createMediaThumbnails({ api, grid: makeElement('div') });
  t.after(thumbs.disconnect);
  const thumb = tile();
  thumbs.observe(thumb, {
    id: 'ref:clips/demo.mp4',
    kind: 'video',
    cwd: 'C:/project',
    path: 'clips/demo.mp4',
    name: 'demo.mp4',
  });
  const observer = world.observers[0];
  observer.report(thumb, true);
  await settle();
  // The reference went through the shared resolver, not a hand-made URL.
  assert.equal(asked.length, 1);
  assert.ok(asked[0].startsWith('/api/project-files/resolve?'));
  const video = world.created.find((node) => node.tagName === 'VIDEO');
  assert.ok(video);
  assert.equal(video.muted, true);
  assert.equal(
    video.src,
    '/api/project-files/media?cwd=C%3A%2Fproject&path=C%3A%2Fproject%2Fclips%2Fdemo.mp4',
  );
  // Nothing is fetched by hand for a video: the element streams what it needs.
  assert.equal(world.requests.length, 0);
  Object.assign(video, { videoWidth: 1920, videoHeight: 1080, duration: 83 });
  video.dispatch('loadeddata');
  await settle();
  // The frame is taken slightly inside the clip, not on a black opening frame.
  assert.equal(video.currentTime, 0.2);
  video.dispatch('seeked');
  await settle();
  assert.ok(pictureOf(thumb));
  assert.deepEqual(world.canvases[0].draws[0].slice(1), [420, 0, 1080, 1080, 0, 0, 256, 256]);
  assert.equal(thumb.dataset.duration, '1:23');
  // The player is released as soon as the frame is taken.
  assert.equal(video.src, '');
  assert.equal(video.paused, true);
  // Leaving takes the overlay away with the picture.
  observer.report(thumb, false);
  assert.equal(thumb.dataset.duration, undefined);
});

test('an attachment is read from its own bytes, never fetched', async (t) => {
  const world = installEnvironment();
  t.after(world.restore);
  const thumbs = createMediaThumbnails({
    api: async () => assert.fail('an attachment needs no project API call'),
    grid: makeElement('div'),
  });
  t.after(thumbs.disconnect);
  const thumb = tile();
  thumbs.observe(thumb, {
    id: 'att-img:image/png:4:AAAA',
    kind: 'image',
    origin: 'attachment',
    mimeType: 'image/png',
    name: 'collee.png',
    attachment: { type: 'image', mimeType: 'image/png', data: 'AAAA' },
  });
  world.observers[0].report(thumb, true);
  await settle();
  // The pages allow `img-src 'self' data:` but `connect-src 'self'`: fetching
  // a data: URL is refused by the content security policy and never answers,
  // so the bytes of an inline attachment are decoded in place.
  assert.deepEqual(world.requests, []);
  const [bitmap] = world.canvases[0].draws[0];
  assert.equal(bitmap.source.type, 'image/png');
  assert.equal(bitmap.source.size, 3);
  assert.ok(pictureOf(thumb));
});

test('a saved attachment streams from its own Studio route', async (t) => {
  const world = installEnvironment();
  t.after(world.restore);
  const thumbs = createMediaThumbnails({
    api: async () => assert.fail('a projected attachment needs no resolve call'),
    grid: makeElement('div'),
  });
  t.after(thumbs.disconnect);
  const thumb = tile();
  const url = '/api/session-attachments/image?id=session-1&message=m1&index=0';
  thumbs.observe(thumb, {
    id: 'att-img:image/png:4:AAAA',
    kind: 'image',
    origin: 'attachment',
    mimeType: 'image/png',
    url,
    thumbnailUrl: url,
    attachment: { type: 'image', mimeType: 'image/png', key: 'image/png:4:AAAA', index: 0 },
  });
  world.observers[0].report(thumb, true);
  await settle();
  // One same-origin request, and no base64 anywhere: the saved copy of a
  // picture is streamed exactly like any other Studio media.
  assert.deepEqual(
    world.requests.map((request) => request.url),
    [url],
  );
  assert.ok(pictureOf(thumb));
});

test('unreadable, refused and foreign files leave the placeholder alone', async (t) => {
  const world = installEnvironment();
  t.after(world.restore);
  world.status = 404;
  const thumbs = createMediaThumbnails({ api: async () => ({}), grid: makeElement('div') });
  t.after(thumbs.disconnect);
  const [missing] = images(1);
  const gone = tile();
  thumbs.observe(gone, missing);
  const observer = world.observers[0];
  observer.report(gone, true);
  await settle();
  assert.equal(pictureOf(gone), null);
  assert.equal(world.requests.length, 1);
  // The failure is remembered: scrolling over it again retries nothing.
  observer.report(gone, false);
  observer.report(gone, true);
  await settle();
  assert.equal(world.requests.length, 1);
  // A file hosted elsewhere is never fetched at all.
  const foreign = tile();
  thumbs.observe(foreign, { id: 'ref:x.png', kind: 'image', url: 'https://example.com/x.png' });
  observer.report(foreign, true);
  await settle();
  assert.equal(world.requests.length, 1);
  assert.equal(pictureOf(foreign), null);
  // An item with no identity at all is not even watched.
  const nameless = tile();
  thumbs.observe(nameless, { kind: 'image' });
  thumbs.observe(null, missing);
  assert.equal(observer.targets.has(nameless), false);
  assert.equal(observer.targets.size, 2);
});

test('disconnect stops watching and cancels everything in flight', async (t) => {
  const world = installEnvironment();
  t.after(world.restore);
  world.manualNetwork = true;
  const thumbs = createMediaThumbnails({ api: async () => ({}), grid: makeElement('div'), concurrency: 1 });
  const items = images(2);
  const first = tile(),
    second = tile();
  thumbs.observe(first, items[0]);
  thumbs.observe(second, items[1]);
  const observer = world.observers[0];
  observer.report(first, true);
  observer.report(second, true);
  await settle();
  assert.equal(world.requests.length, 1);
  thumbs.disconnect();
  await settle();
  assert.equal(observer.disconnected, true);
  assert.equal(world.requests[0].signal.aborted, true);
  // The queued tile is dropped with the rest: no late request.
  assert.equal(world.requests.length, 1);
  assert.equal(CACHE_LIMIT, 64);
  // Watching again after a refresh starts a new observer, not a leaked one.
  world.manualNetwork = false;
  const again = tile();
  thumbs.observe(again, items[0]);
  world.observers[1].report(again, true);
  await settle();
  assert.ok(pictureOf(again));
});
