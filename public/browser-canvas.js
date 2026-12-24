// The page of a browser window on the canvas. WebView2 draws above the interface and
// ignores its transform: the real page is shown at rest only, whole and uncovered. Outside
// the window in use it is only looked at: the mouse goes through it, down to the canvas.
// The rest of the time its picture takes its place, inside the interface, while the page
// goes on running just outside the application window.
const EVERY = 1000;
// While the pointer is about: a click, or a movement of the canvas, may follow.
const EVERY_CLOSE = 300;
// Between two pictures of a page that moves by itself, such as a video, seen at 100 %.
const EVERY_MOVING = 40;
// Device pixels per pixel of the page: WebView2 draws nothing smaller.
const SMALLEST = 0.5;
// Longest wait, before a movement, for a picture of a page the user was just using.
const LAST_LOOK = 200;
export const pages = new Set();

/** Asked before anything moves: false while a page is still above the surface. */
export const liftPages = () => [...pages].map((page) => page.lift()).every(Boolean);

/**
 * `place` sends the page somewhere, `capture` gives its picture, quick or exact, `reachable` its rectangle
 * on screen when it is whole and nothing lies over it, `isPicking` whether an element is
 * being chosen: no picture then, the card of the element needs its own. `update` asks for
 * `settle`, once per frame.
 */
export function createCanvasPage({ stage, frame, place, capture, reachable, isPicking, onError, update }) {
  const canvas = stage.closest('.canvas');
  const body = stage.closest('.canvas-window-live');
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
  let held = false;

  // From a middle distance, a window is only looked at.
  const used = () =>
    body.contains(document.activeElement) && !!canvas.querySelector('.canvas-world[data-level="near"]');
  const moving = () =>
    canvas.classList.contains('is-moving') || document.documentElement.classList.contains('is-switching');
  const park = (next, focus) => {
    size = next;
    return place([0, 0, next[0], next[1]], { zoom: next[2], parked: true, focus });
  };
  function show(rect, focus) {
    // Never under a button still held: that click belongs to the interface.
    passive = !focus && (held || !used());
    spot = rect;
    return place([rect[0], rect[1], size[0], size[1]], { zoom: size[2], parked: false, passive, focus });
  }

  /** Where the real page belongs now, or null when its picture must do. */
  function wanted() {
    if (moving()) return null;
    const rect = reachable();
    if (!rect || (rect[2] / stage.offsetWidth) * devicePixelRatio < SMALLEST) return null;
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
    frame.toggleAttribute('data-used', used());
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
    /** The user is in the real page. Otherwise the interface gets the clicks for it. */
    get used() {
      return live && !passive;
    },
    /** The page got the click made on its picture: the keyboard goes to it at once, so
        that no letter is lost while its window comes. */
    clicked() {
      (live && !dropping ? show(spot, true) : park(size, true)).catch(() => {});
      page.changed();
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
    /** Control + wheel over the real page, sent back by the application. */
    zoom({ x, y, delta }) {
      inPage = true;
      const init = { bubbles: true, cancelable: true, ctrlKey: true, clientX: x, clientY: y };
      frame.dispatchEvent(new WheelEvent('wheel', { ...init, deltaY: -delta / 1.2 }));
    },
    close() {
      closed = true;
      pages.delete(page);
      clearTimeout(timer);
      listening.abort();
      for (const name of ['tabindex', 'data-live', 'data-used']) frame.removeAttribute(name);
    },
  };
  pages.add(page);
  // A click on the picture makes it the window in use.
  frame.tabIndex = -1;
  const on = (type, run) => window.addEventListener(type, run, { capture: true, signal: listening.signal });
  // Going through the page, the pointer is lost here. It comes back before any gesture on
  // the canvas: the right time for a picture of what the user left.
  on('pointerout', (event) => {
    if (!event.relatedTarget) inPage = true;
  });
  for (const type of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel'])
    on(type, ({ buttons, target }) => {
      const before = held;
      held = buttons > 0 && frame.contains(target);
      if (before && !held) update();
    });
  on('pointermove', ({ target }) => {
    const back = inPage;
    inPage = false;
    const close = live ? animated : frame.contains(target);
    if ((live && back) || (close && canTake() && performance.now() - takenAt > EVERY_CLOSE)) void take();
  });
  for (const type of ['focusin', 'focusout']) on(type, update);
  return page;
}
