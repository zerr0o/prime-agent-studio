// The page of a browser window on the canvas. WebView2 draws above the interface and
// ignores its transform: the real page is shown at rest only, whole and uncovered, in the
// window in use. The rest of the time its picture takes its place, inside the interface,
// while the page goes on running just outside the application window.
const EVERY = 1000;
// Under the pointer, about to be clicked.
const EVERY_CLOSE = 300;
// Longest wait, before a movement, for a picture of a page the user was just using.
const LAST_LOOK = 200;
export const pages = new Set();

/** Asked before anything moves: false while a page is still above the surface. */
export const liftPages = () => [...pages].map((page) => page.lift()).every(Boolean);

/**
 * `place` sends the page somewhere, `capture` gives its picture, `reachable` its rectangle
 * on screen when it is whole and nothing lies over it, `isPicking` whether an element is
 * being chosen: no picture then, the card of the element needs its own. `update` asks for
 * `settle`, once per frame.
 */
export function createCanvasPage({ stage, frame, place, capture, reachable, isPicking, onError, update }) {
  const canvas = stage.closest('.canvas');
  const body = stage.closest('.canvas-window-live');
  const listening = new AbortController();
  let picture = frame.querySelector('.browser-still');
  let live = false;
  // What the page is laid out for: its size on screen, and the zoom.
  let size = [stage.offsetWidth, stage.offsetHeight, 1];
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

  const moving = () =>
    canvas.classList.contains('is-moving') || document.documentElement.classList.contains('is-switching');
  const park = (next, focus) => {
    size = next;
    return place([0, 0, next[0], next[1]], { zoom: next[2], parked: true, focus });
  };

  /** Where the real page belongs now, or null when its picture must do. */
  function wanted() {
    // Never under a button still held: the click belongs to the picture.
    if (held || moving() || !body.contains(document.activeElement)) return null;
    const rect = reachable();
    if (!rect || rect[2] < stage.offsetWidth / 2) return null;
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
      if (!stage.contains(document.elementFromPoint((left + right) / 2, (top + bottom) / 2))) return null;
    }
    return rect;
  }

  const canTake = () => !closed && !moving() && !isPicking();
  function plan(delay = EVERY) {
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
        next.src = `data:image/png;base64,${(await capture()).data}`;
        await next.decode();
        if (closed) return;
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
      // The pointer, or the keyboard, was in the page: that picture may be late.
      if (inPage) await Promise.race([take(), new Promise((done) => setTimeout(done, LAST_LOOK))]);
      await park(size);
      // Windows shows the change with its next frame: nothing may move sooner.
      await new Promise(requestAnimationFrame);
    })().finally(() => {
      live = false;
      dropping = null;
      delete frame.dataset.live;
    }));
  }
  async function raise(rect) {
    const next = [rect[2], rect[3], rect[2] / stage.offsetWidth];
    await park(next);
    // Drawn at its new size out of sight, it then lands on its own picture.
    await taking;
    await take();
    if (closed) return;
    if (String(wanted()) !== String(rect)) {
      again = true;
      return;
    }
    live = inPage = true;
    frame.dataset.live = '';
    await place(rect, { zoom: next[2], parked: false });
  }
  async function settle() {
    frame.toggleAttribute('data-used', body.contains(document.activeElement));
    if (settling) {
      again = true;
      return;
    }
    settling = true;
    try {
      const rect = wanted();
      if (live) {
        const same = !dropping && rect && String([rect[2], rect[3]]) === String(size.slice(0, 2));
        if (same) await place(rect, { zoom: size[2], parked: false });
        else await drop();
      }
      if (closed || live) return;
      if (rect) await raise(rect);
      else if (!moving() || !picture) await park([stage.offsetWidth, stage.offsetHeight, 1]);
    } finally {
      settling = false;
      if (!taking && !timer) void take();
      if (again && !closed) {
        again = false;
        update();
      }
    }
  }

  const page = {
    settle,
    get live() {
      return live;
    },
    /** The page got the click made on its picture: the keyboard goes to it at once, so
        that no letter is lost while its window comes. */
    clicked() {
      park(size, true).catch(() => {});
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
    if (live ? back : frame.contains(target) && canTake() && performance.now() - takenAt > EVERY_CLOSE)
      void take();
  });
  for (const type of ['focusin', 'focusout']) on(type, update);
  return page;
}
