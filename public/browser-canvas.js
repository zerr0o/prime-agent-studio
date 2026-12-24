// The page of a browser window on the canvas. WebView2 draws above the interface and
// ignores its transform: the real page is shown at rest only, whole and uncovered. Outside
// the window in use it is only looked at: the mouse goes through it, down to the canvas.
// The rest of the time its picture takes its place, inside the interface, while the page
// goes on running just outside the application window: in use, it gets the mouse from there.
const EVERY = 1000;
// While the pointer is about: a click, or a movement of the canvas, may follow.
const EVERY_CLOSE = 300;
// Between two pictures of a page that moves by itself, such as a video, seen at 100 %.
const EVERY_MOVING = 40;
// Device pixels per pixel of the page: smaller, a picture is enough, except in use.
const SMALLEST = 0.5;
// Longest wait, before a movement, for a picture of a page the user was just using.
const LAST_LOOK = 200;
export const pages = new Set();
const MOUSE = {
  mousedown: 'mousePressed',
  mousemove: 'mouseMoved',
  mouseup: 'mouseReleased',
  wheel: 'mouseWheel',
};

/** Asked before anything moves: false while a page is still above the surface. */
export const liftPages = () => [...pages].map((page) => page.lift()).every(Boolean);

/**
 * `place` sends the page somewhere, `capture` gives its picture, quick or exact, `reachable` its rectangle
 * on screen when it is whole and nothing lies over it, `isPicking` whether an element is
 * being chosen: no picture then, the card of the element needs its own. `update` asks for
 * `settle`, once per frame. `input` gives mouse events to the page, `onUse` tells when its
 * window starts or stops being the one in use.
 */
export function createCanvasPage({
  stage,
  frame,
  place,
  capture,
  reachable,
  isPicking,
  onError,
  update,
  input,
  onUse,
}) {
  const canvas = stage.closest('.canvas');
  const listening = new AbortController();
  const own = stage.closest('.canvas-window');
  let picture = frame.querySelector('.browser-still');
  let last = {};
  let animated = false;
  let live = false;
  let passive = true;
  // The size of the page, which no movement changes, and the zoom it is drawn for.
  let size = [stage.offsetWidth, stage.offsetHeight, 1];
  let spot = null;
  let inPage = false;
  let closed = false;
  let settling = false;
  let again = false;
  let taking = null;
  let dropping = null;
  let timer = 0;
  let soon = false;
  let takenAt = 0;
  let inUse = false;
  let middle = null;

  const used = () => own.classList.contains('is-used');
  const moving = () =>
    canvas.classList.contains('is-moving') || document.documentElement.classList.contains('is-switching');
  const park = (next, focus) => {
    size = next;
    return place([0, 0, next[0], next[1]], {
      zoom: next[2],
      parked: true,
      passive: !focus && !used(),
      focus,
    });
  };
  function show(rect, focus) {
    passive = !focus && !used();
    spot = rect;
    return place([rect[0], rect[1], size[0], size[1]], { zoom: size[2], parked: false, passive, focus });
  }

  /** Where the real page belongs now, or null when its picture must do. */
  function wanted() {
    if (moving()) return null;
    const rect = reachable();
    if (!rect || (!used() && (rect[2] / stage.offsetWidth) * devicePixelRatio < SMALLEST)) return null;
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

  // Out of sight, a picture is of no use.
  function inView() {
    const { left, top, right, bottom } = stage.getBoundingClientRect();
    return right > 0 && bottom > 0 && left < innerWidth && top < innerHeight && stage.checkVisibility();
  }
  // A first one is always welcome: its window may come in sight at any time.
  const canTake = () =>
    !closed && !isPicking() && !document.hidden && (!picture || ((!moving() || animated) && inView()));
  // The smaller it is seen, the less often.
  function pace() {
    if (!animated || live) return EVERY;
    if (used()) return EVERY_MOVING;
    const scale = stage.getBoundingClientRect().width / stage.offsetWidth;
    return Math.min(EVERY, EVERY_MOVING / Math.min(1, scale) ** 2);
  }
  function plan(delay = pace()) {
    clearTimeout(timer);
    if (closed) return;
    timer = setTimeout(() => {
      update();
      if (canTake()) void take();
      else plan();
    }, delay);
  }
  function take() {
    return (taking ||= (async () => {
      soon = false;
      takenAt = performance.now();
      const { offsetWidth, offsetHeight } = stage;
      try {
        const next = new Image();
        next.className = 'browser-still';
        next.alt = '';
        next.draggable = false;
        // Its own size: a window made smaller hides a part of it, without squeezing it.
        next.style.cssText = `width:${offsetWidth}px;height:${offsetHeight}px`;
        // Compressed, a page that moves is drawn faster; one that does not is exact.
        const quick = animated;
        const { data } = await capture(quick);
        next.src = `data:image/${quick ? 'jpeg' : 'png'};base64,${data}`;
        await next.decode();
        if (closed) return;
        if (last.quick === quick) animated = data !== last.data;
        last = { quick, data };
        if (picture) picture.replaceWith(next);
        else frame.append(next);
        picture = next;
        onError(null);
      } catch (error) {
        if (!closed && !picture) onError(error);
      } finally {
        taking = null;
        plan();
      }
    })());
  }

  /** Sends the real page away: its picture is already there, underneath. */
  function drop() {
    return (dropping ||= (async () => {
      // Used, or moving by itself: that picture may be late.
      if (inPage || (animated && performance.now() - takenAt > EVERY_CLOSE * 1.5))
        await Promise.race([take(), new Promise((done) => setTimeout(done, LAST_LOOK))]);
      await park(size);
      // Windows shows the change with its next frame: nothing may move sooner.
      await new Promise(requestAnimationFrame);
    })().finally(() => {
      live = false;
      dropping = null;
      delete frame.dataset.live;
      if (!taking) plan();
    }));
  }
  const sizeAt = (width) => [stage.offsetWidth, stage.offsetHeight, width / stage.offsetWidth];
  async function raise(rect) {
    await park(sizeAt(rect[2]));
    // Drawn at its new size out of sight, it then lands on its own picture.
    await taking;
    await take();
    if (closed) return;
    if (String(wanted()) !== String(rect)) {
      again = true;
      return;
    }
    live = true;
    inPage = used();
    frame.dataset.live = '';
    await show(rect);
  }
  async function settle() {
    // The end of the animation between both modes changes nothing that is observed.
    if (document.documentElement.classList.contains('is-switching')) setTimeout(update, 60);
    if (used() !== inUse) {
      onUse((inUse = used()));
      if (!live) await park(size);
    }
    if (settling) {
      again = true;
      return;
    }
    settling = true;
    try {
      const rect = wanted();
      if (live) {
        const same = !dropping && rect && String(sizeAt(rect[2])) === String(size);
        if (same) await show(rect);
        else await drop();
      }
      if (closed || live) return;
      if (rect) await raise(rect);
      else if (!moving() || !picture) await park([stage.offsetWidth, stage.offsetHeight, 1]);
    } finally {
      settling = false;
      if (!taking && performance.now() - takenAt > EVERY && canTake()) void take();
      if (again && !closed) {
        again = false;
        update();
      }
    }
  }

  const page = {
    settle,
    get used() {
      return used();
    },
    /** The real page is there, for the mouse. */
    get open() {
      return live && !passive;
    },
    /** The page may have changed: draws it again soon. */
    changed() {
      if (soon) return;
      soon = true;
      plan(120);
    },
    lift() {
      if (live) drop().catch(() => {}); // Hidden by the application: `settle` reports it.
      return !live;
    },
    /** Control and the middle button over the real page, sent back by the application: they
        belong to the canvas, except a plain click of the middle button. */
    drive({ kind, x, y, delta }) {
      inPage = true;
      const at = { bubbles: true, cancelable: true, clientX: x, clientY: y };
      const pointer = (type, more) =>
        frame.dispatchEvent(
          new PointerEvent(type, { ...at, pointerId: 1, pointerType: 'mouse', isPrimary: true, ...more }),
        );
      const key = (type, name) => frame.dispatchEvent(new KeyboardEvent(type, { bubbles: true, key: name }));
      if (kind === 'wheel')
        frame.dispatchEvent(new WheelEvent('wheel', { ...at, ctrlKey: true, deltaY: -delta / 1.2 }));
      if (kind === 'hold') {
        if (live) pointer('pointermove');
        key('keydown', 'Control');
      }
      if (kind === 'travel') pointer('pointermove', { ctrlKey: true });
      if (kind === 'cancel') key('keydown', 'Unidentified');
      if (kind === 'release') key('keyup', 'Control');
      if (kind === 'down') {
        middle = { x, y };
        pointer('pointerdown', { button: 1, buttons: 4 });
      }
      if (kind === 'move') pointer('pointermove', { buttons: 4 });
      if (kind === 'up') {
        pointer('pointerup', { button: 1 });
        const from = middle;
        middle = null;
        if (!from || Math.hypot(x - from.x, y - from.y) > 4) return;
        for (const type of ['mousedown', 'mouseup'])
          forward({ ...at, type, button: 1, buttons: 4, detail: 1, target: frame, preventDefault() {} });
      }
    },
    close() {
      closed = true;
      pages.delete(page);
      clearTimeout(timer);
      listening.abort();
      delete frame.dataset.live;
    },
  };
  pages.add(page);
  // In use, the picture gives the page the mouse it gets, in order and never two at a time.
  const queue = [];
  let sending = false;
  async function forward(event) {
    const { type, button, buttons, deltaMode, target } = event;
    if (!used() || target !== frame || button > 2 || (type === 'wheel' && event.ctrlKey)) return;
    // The middle button moves the canvas from here too.
    if (event.isTrusted && (button === 1 || buttons & 4)) return;
    event.preventDefault();
    const { left, top, width } = stage.getBoundingClientRect();
    const zoom = width / stage.offsetWidth;
    const next = {
      type: MOUSE[type],
      x: (event.clientX - left) / zoom,
      y: (event.clientY - top) / zoom,
      button:
        type === 'wheel' || (type === 'mousemove' && !buttons) ? 'none' : ['left', 'middle', 'right'][button],
      buttons,
      clickCount: type === 'mousedown' || type === 'mouseup' ? event.detail : 0,
      modifiers: (event.altKey && 1) | (event.ctrlKey && 2) | (event.metaKey && 4) | (event.shiftKey && 8),
      deltaX: (event.deltaX || 0) * (deltaMode ? 16 : 1),
      deltaY: (event.deltaY || 0) * (deltaMode ? 16 : 1),
    };
    const last = queue.at(-1);
    if (last?.type === next.type && (type === 'mousemove' || type === 'wheel')) {
      queue.pop();
      next.deltaX += last.deltaX;
      next.deltaY += last.deltaY;
    }
    queue.push(next);
    // The keyboard too, so that no letter is lost before the real page is there.
    if (type === 'mousedown') (live && !dropping ? show(spot, true) : park(size, true)).catch(() => {});
    if (sending) return;
    sending = true;
    while (queue.length && !closed) {
      await input(queue.splice(0));
      animated = true;
      plan(0);
    }
    sending = false;
  }
  for (const type of Object.keys(MOUSE))
    frame.addEventListener(type, forward, { signal: listening.signal, passive: false });
  // A drag goes on beside the picture.
  frame.addEventListener(
    'pointerdown',
    ({ target, pointerId }) => target === frame && used() && frame.setPointerCapture(pointerId),
    { signal: listening.signal },
  );
  const on = (type, run) => window.addEventListener(type, run, { capture: true, signal: listening.signal });
  // Going through the page, the pointer is lost here. It comes back before any gesture on
  // the canvas: the right time for a picture of what the user left.
  on('pointerout', (event) => {
    if (!event.relatedTarget) inPage = true;
  });
  on('pointermove', ({ target }) => {
    const back = inPage;
    inPage = false;
    const close = live ? animated : frame.contains(target);
    if ((live && back) || (close && canTake() && performance.now() - takenAt > EVERY_CLOSE)) void take();
  });
  return page;
}
