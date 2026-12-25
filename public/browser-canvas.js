// The page of a browser window on the canvas. Windows composes it out of sight and copies each
// of its images into memory shared with this document, which draws them like the rest of the
// canvas: stacked, cut and zoomed with it. The mouse made there is given to the page.
const TAKEN = 4;
// After the last image, or the last input, before looking for new ones less often.
const AWAKE = 400;
const LOOK = 100;
// Until a page drawn at another scale has all its images at that scale.
const REDRAWN = 130;
const MOUSE = { mousedown: [0x201, 0x207, 0x204], mouseup: [0x202, 0x208, 0x205], mousemove: 0x200, mouseleave: 0x2a3 };
const DOUBLE = 0x203;
// Steps of a drag, and what the page would do with what it drags. It answers a little late, about
// two steps before: it is told again, and only believed near the place it is about. Told of a
// drop it refused, a site may well remove what was dragged.
const DRAG = { dragenter: 1, dragover: 1, dragleave: 2, drop: 3 };
const EFFECTS = { 1: 'copy', 2: 'move', 4: 'link' };
const LATER = 8;
const ANSWERED = 15;
const NEAR = 30;
const WHEEL = [0x20a, 0x20e];
// System cursors by their Windows number.
const CURSORS = {
  32513: 'text', 32514: 'wait', 32515: 'crosshair', 32642: 'nwse-resize', 32643: 'nesw-resize',
  32644: 'ew-resize', 32645: 'ns-resize', 32646: 'move', 32648: 'not-allowed', 32649: 'pointer', 32650: 'progress',
};
const waiting = new Map();
// Kept for the page that asked for it, whichever is ready first.
globalThis.chrome?.webview?.addEventListener?.('sharedbufferreceived', (event) => {
  const { studioPage, head, room } = event.additionalData || {};
  if (!studioPage) return;
  const memory = event.getBuffer();
  const take = waiting.get(studioPage);
  if (take?.call) take({ memory, head, room });
  else waiting.set(studioPage, { memory, head, room });
});
/** `take` gets the images of the page `name`, from now on. */
export function onImages(name, take) {
  const early = waiting.get(name);
  waiting.set(name, take);
  if (early && !early.call) take(early);
  return () => waiting.get(name) === take && waiting.delete(name);
}
export const free = (feed) => feed && window.chrome?.webview?.releaseBuffer?.(feed.memory);

/** Draws a page in `frame`; `name` is the one its images are sent under. */
function createImage(name, frame, stage) {
  // The last image of this page may still be there, from before the other mode.
  const view = frame.querySelector('.browser-live') || document.createElement('canvas');
  view.className = 'browser-live';
  const context = view.getContext('2d', { alpha: false });
  let feed = null;
  let numbers = null;
  let seen = 0;
  let image = null;
  let shown = '';
  let drawn = 1;
  let next = 1;
  let hold = 0;
  let last = 0;
  let timer = 0;
  let turn = 0;
  let closed = false;
  const take = (next) => {
    free(feed);
    feed = next;
    numbers = new Uint32Array(feed.memory, 0, 4);
    seen = 0;
    wake();
  };
  const stop = onImages(name, take);

  function read(now) {
    if (!feed || now < hold) return false;
    if (drawn !== next) {
      drawn = next;
      seen = 0;
    }
    if (numbers[0] === seen) return false;
    seen = numbers[0];
    const [, slot, codedWidth, codedHeight] = numbers;
    const size = codedWidth * codedHeight * 4;
    const pixels = new Uint8Array(feed.memory, feed.head + slot * feed.room, size);
    image?.close();
    image = new VideoFrame(pixels, { format: 'BGRX', codedWidth, codedHeight, timestamp: 0 });
    return true;
  }
  /** Drawn for the pixels it covers on screen: sharp at any zoom, without the page knowing. */
  function draw(fresh) {
    if (!image) return;
    const zoom = stage.getBoundingClientRect().width / stage.offsetWidth;
    const { codedWidth, codedHeight } = image;
    const scale = Math.min(1, zoom / drawn);
    const key = `${codedWidth} ${codedHeight} ${drawn} ${scale}`;
    if (!fresh && key === shown) return;
    const [w, h] = [Math.max(1, Math.round(codedWidth * scale)), Math.max(1, Math.round(codedHeight * scale))];
    if (view.width !== w || view.height !== h) [view.width, view.height] = [w, h];
    // Its own size: a window made larger shows more of the page once it is drawn, never a stretched one.
    const css = devicePixelRatio * drawn;
    if (key !== shown) view.style.cssText = `width:${codedWidth / css}px;height:${codedHeight / css}px`;
    shown = key;
    context.imageSmoothingQuality = 'medium';
    context.drawImage(image, 0, 0, w, h);
    if (!view.isConnected) frame.append(view);
  }
  function step(now) {
    turn = 0;
    if (closed) return;
    const fresh = read(now);
    if (fresh) last = now;
    draw(fresh);
    if (moving() || now < hold || now - last < AWAKE) turn = requestAnimationFrame(step);
    else timer = setTimeout(() => (turn ||= requestAnimationFrame(step)), document.hidden ? LOOK * 10 : LOOK);
  }
  const canvas = stage.closest('.canvas');
  const moving = () => canvas.classList.contains('is-moving');
  function wake() {
    last = performance.now();
    clearTimeout(timer);
    if (!closed) turn ||= requestAnimationFrame(step);
  }
  return {
    wake,
    get ready() {
      return !!image;
    },
    /** The page is about to be drawn `scale` times larger: the image stays until it is. */
    redraw(scale) {
      next = scale;
      hold = image ? performance.now() + REDRAWN : 0;
      wake();
    },
    close(keep) {
      closed = true;
      clearTimeout(timer);
      cancelAnimationFrame(turn);
      stop();
      free(feed);
      image?.close();
      if (!keep) view.remove();
    },
  };
}

export const pages = new Set();
/** Asked before anything moves: false while a page posed over the canvas is still there. */
export const liftPages = () => [...pages].map((page) => page.lift()).every(Boolean);

/**
 * `place` sends the page its size and what is wanted of it, `reachable` gives its rectangle on
 * screen when it is whole and no menu lies over it. `input` gives mouse events to the page,
 * `onUse` tells when its window starts or stops being the one in use. `opaque`: the page
 * cannot be drawn here, as with a protected video.
 */
export function createCanvasPage({ name, stage, frame, place, reachable, isPicking, opaque, input, onUse }) {
  const canvas = stage.closest('.canvas');
  const own = stage.closest('.canvas-window');
  const listening = new AbortController();
  const image = createImage(name, frame, stage);
  let inUse = false;
  let drawn = 1;
  let posed = false;
  let lifting = null;
  let middle = null;
  let listing = false;
  // The page is dragging something, which is over it, and what it would do with it there.
  let dragging = false;
  let over = false;
  let effect = 0;
  let places = [];
  let ask = 0;
  let closed = false;

  const used = () => own.classList.contains('is-used');
  const moving = () =>
    canvas.classList.contains('is-moving') || document.documentElement.classList.contains('is-switching');
  // Posed over the canvas at rest, in its own window, instead of being drawn in it. Also while it
  // drags something: Windows then asks the page itself. For every page, it would be
  // `() => !isPicking()`.
  const poses = () => (opaque() || dragging) && !isPicking();

  /** Where it can be posed: whole, and with nothing of the canvas over it. */
  function free() {
    const rect = !moving() && reachable();
    if (!rect) return null;
    const [x, y, w, h] = rect;
    for (const node of document.querySelectorAll(
      '.canvas-window, .canvas-frame, .canvas-tools, .is-canvas > :not(.canvas), .header-actions > *',
    )) {
      if (node.contains(stage)) continue;
      const other = node.getBoundingClientRect();
      const left = Math.max(x, other.left);
      const right = Math.min(x + w, other.right);
      const top = Math.max(y, other.top);
      const bottom = Math.min(y + h, other.bottom);
      if (left >= right || top >= bottom) continue;
      const front = document.elementFromPoint((left + right) / 2, (top + bottom) / 2);
      if (front?.closest('.canvas-window') !== own) return null;
    }
    return rect;
  }
  /** In view, or about to be. */
  function near() {
    const { left, top, right, bottom } = stage.getBoundingClientRect();
    const [w, h] = [innerWidth / 2, innerHeight / 2];
    return right > -w && bottom > -h && left < innerWidth + w && top < innerHeight + h && stage.checkVisibility();
  }
  async function settle() {
    if (used() !== inUse) onUse((inUse = used()));
    if (lifting) return;
    const zoom = stage.getBoundingClientRect().width / stage.offsetWidth;
    // Drawn larger when it is seen larger, once nothing moves. Not over a field with a list: it
    // only opens in the right place for a page drawn at its own scale.
    const sharp = listing ? 1 : Math.min(2, Math.max(1, Number(zoom.toFixed(3))));
    if (!moving() && sharp !== drawn) image.redraw((drawn = sharp));
    const rect = poses() ? free() : null;
    posed = !!rect;
    await place([rect?.[0] ?? 0, rect?.[1] ?? 0, stage.offsetWidth, stage.offsetHeight], {
      zoom: rect ? Math.min(2, zoom) : 1,
      draw: drawn,
      parked: !rect,
      passive: !used(),
      quiet: !near(),
    });
    image.wake();
  }

  const page = {
    settle,
    get used() {
      return used();
    },
    /** What is over it is its own. */
    get dragging() {
      return dragging;
    },
    lift() {
      if (!posed) return true;
      lifting ||= place([0, 0, stage.offsetWidth, stage.offsetHeight], {
        zoom: 1,
        draw: drawn,
        parked: true,
        passive: !used(),
      })
        // Windows shows the change with its next frame: nothing may move sooner.
        .then(() => new Promise(requestAnimationFrame))
        .catch(() => {})
        .finally(() => {
          posed = false;
          lifting = null;
        });
      return false;
    },
    /** What the application sends back: the cursor of the page, and what belongs to the canvas,
        Control pressed in the page, or the mouse over a page posed on it. */
    drive({ kind, x, y, delta }) {
      const at = { bubbles: true, cancelable: true, clientX: x, clientY: y };
      const pointer = (type, more) =>
        frame.dispatchEvent(
          new PointerEvent(type, { ...at, pointerId: 1, pointerType: 'mouse', isPrimary: true, ...more }),
        );
      const key = (type, name) => frame.dispatchEvent(new KeyboardEvent(type, { bubbles: true, key: name }));
      if (kind === 'cursor') frame.style.cursor = CURSORS[delta] || 'default';
      if (kind === 'drag') {
        [dragging, over, places] = [!!delta, false, []];
        void settle().catch(() => {});
      }
      if (kind === 'field') {
        listing = !!delta;
        void settle().catch(() => {});
      }
      if (kind === 'wheel')
        frame.dispatchEvent(new WheelEvent('wheel', { ...at, ctrlKey: true, deltaY: -delta / 1.2 }));
      if (kind === 'hold') {
        if (posed) pointer('pointermove');
        key('keydown', 'Control');
      }
      if (kind === 'travel') pointer('pointermove', { ctrlKey: true });
      if (kind === 'cancel') key('keydown', 'Unidentified');
      if (kind === 'release') key('keyup', 'Control');
      if (kind === 'down') pointer('pointerdown', { button: 1, buttons: 4 });
      if (kind === 'move') pointer('pointermove', { buttons: 4 });
      if (kind === 'up') pointer('pointerup', { button: 1 });
      if (kind === 'down' || kind === 'up') press({ ...at, button: 1, type: kind === 'up' ? 'mouseup' : 'mousedown' });
    },
    close(keep) {
      closed = true;
      pages.delete(page);
      image.close(keep);
      listening.abort();
      frame.style.cursor = '';
    },
  };
  pages.add(page);

  // In order, and never two messages at a time.
  const queue = [];
  let sending = false;
  async function send(...events) {
    for (const event of events) {
      const last = queue.at(-1);
      if (last?.kind === event.kind && [MOUSE.mousemove, DRAG.dragover].includes(event.kind)) queue.pop();
      else if (last?.kind === event.kind && WHEEL.includes(event.kind)) event.data += queue.pop().data;
      queue.push(event);
    }
    if (sending) return;
    sending = true;
    while (queue.length && !closed) {
      const batch = queue.splice(0);
      const answer = await input(batch);
      const step = batch.findLast(({ kind }) => kind === DRAG.dragover);
      if (step && over && answer !== LATER) {
        effect = answer || 0;
        places = [...places.slice(-2), step.corner];
      }
      image.wake();
    }
    sending = false;
  }
  const event = (kind, { clientX, clientY, shiftKey, ctrlKey, buttons = 0 }, data = 0, held = buttons) => {
    const { left, top, width } = stage.getBoundingClientRect();
    const zoom = width / stage.offsetWidth;
    return {
      kind,
      data: Math.round(data * drawn),
      keys: (held & 3) | (held & 4 ? 16 : 0) | (shiftKey ? 4 : 0) | (ctrlKey ? 8 : 0),
      at: [(clientX - left) / zoom, (clientY - top) / zoom],
      corner: [clientX, clientY],
      zoom,
    };
  };
  /** The middle button moves the canvas; a plain click of it stays with the page. */
  function press(pointer) {
    if (pointer.type === 'mousedown') return void (middle = pointer);
    const from = middle;
    middle = null;
    if (!from || Math.hypot(pointer.clientX - from.clientX, pointer.clientY - from.clientY) > 4) return;
    void send(event(MOUSE.mousedown[1], pointer, 0, 4), event(MOUSE.mouseup[1], pointer, 0, 0));
  }
  function forward(pointer) {
    const { type, button, target, deltaMode } = pointer;
    if (!used() || target !== frame || button > 2) return;
    if (type === 'wheel') {
      // With Control, it zooms the canvas.
      if (pointer.ctrlKey) return;
      pointer.preventDefault();
      const by = (value) => value * (deltaMode ? 40 : 1) * 1.2;
      if (pointer.deltaY) void send(event(WHEEL[0], pointer, -by(pointer.deltaY)));
      if (pointer.deltaX) void send(event(WHEEL[1], pointer, by(pointer.deltaX)));
      return;
    }
    if (button === 1) return press(pointer);
    if (pointer.buttons & 4) return;
    if (type === 'mousedown') pointer.preventDefault();
    const kind = type === 'mousedown' && pointer.detail === 2 && !button ? DOUBLE : MOUSE[type][button] || MOUSE[type];
    void send(event(kind, pointer));
  }
  /** What the page drags comes back over its image. Its content stays with the page. */
  function drag(step) {
    const { type, target, dataTransfer, clientX, clientY } = step;
    if (!dragging || target !== frame) return;
    clearTimeout(ask);
    // The same one never enters twice: this one comes from elsewhere, and ends it.
    const again = type === 'dragenter' && over;
    if (again) dragging = false;
    else step.preventDefault();
    over = !again && (type === 'dragenter' || type === 'dragover');
    if (type === 'dragenter' || type === 'dragleave') places = [];
    const away = () => (places.length < 3 ? NEAR : Math.hypot(clientX - places[0][0], clientY - places[0][1]));
    dataTransfer.dropEffect = (away() < NEAR && EFFECTS[effect]) || 'none';
    const told = event(again ? DRAG.dragleave : DRAG[type], step, 0, over ? 1 : 0);
    void send(told);
    const tell = () => {
      if (!over || !away()) return;
      void send(told);
      ask = setTimeout(tell, ANSWERED);
    };
    if (over) ask = setTimeout(tell, ANSWERED);
  }
  const options = { signal: listening.signal, passive: false };
  for (const type of Object.keys(DRAG)) frame.addEventListener(type, drag, options);
  for (const type of [...Object.keys(MOUSE), 'wheel']) frame.addEventListener(type, forward, options);
  // A drag goes on beside the page.
  frame.addEventListener(
    'pointerdown',
    ({ target, pointerId, button }) => target === frame && !button && used() && frame.setPointerCapture(pointerId),
    options,
  );
  return page;
}
