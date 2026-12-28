// A page of the browser of a server, shown on a device of the user. One answer without an end carries its images and what
// is said of it, since a server is only reached by HTTPS; what is done on the device comes back in small requests.
// The Windows application does the same with a direct connection: public/browser-afar.js.
import { randomBytes } from 'node:crypto';

// Images on their way at once. More would only wait in line, and be late.
const AHEAD = 3;
// At rest, an image has every pixel of the screen that shows it. While the page moves, it has about SMOOTH of them, twenty times
// a second: the processor of a server is for its agents.
const WHOLE = { quality: 82 };
const SMOOTH = 1.4e6;
const INTERVAL = 100; // Chromium draws two images in turn.
// While it moves, from the best network to the slowest: how much smaller, and their quality.
const PACES = [
  { by: 1, quality: 72 },
  { by: 1.4, quality: 60 },
  { by: 2, quality: 50 },
];
const [LATE, EARLY] = [350, 130];
// Images that follow each other this closely are a movement, unlike a letter that is typed or a cursor that blinks.
const [CLOSE, MOVEMENT, RESTING] = [120, 5, 250];
const [SAID, DRAWN] = [0, 1];
const TOUCHES = { down: 'touchStart', move: 'touchMove', up: 'touchEnd', cancel: 'touchCancel' };
const MOUSE = { down: 'mousePressed', up: 'mouseReleased', move: 'mouseMoved', wheel: 'mouseWheel' };
const BUTTONS = ['left', 'middle', 'right', 'back', 'forward'];
const KEYS = { Backspace: 8, Tab: 9, Enter: 13, Escape: 27, End: 35, Home: 36, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, Delete: 46 };
const quiet = (promise) => promise.catch(() => {});

/** Run beside the page, whose scripts see nothing of it. */
const CURSOR = `(x, y) => {
  const node = document.elementFromPoint(x, y);
  if (!node) return 'default';
  const { cursor } = getComputedStyle(node);
  if (cursor !== 'auto') return cursor;
  return node.closest('input:not([type=button],[type=submit],[type=checkbox],[type=radio],[type=range],[type=file],[type=color]),textarea,[contenteditable=""],[contenteditable=true]') ? 'text' : 'default';
}`;
const SELECTED = `() => {
  let node = document.activeElement;
  while (node?.shadowRoot?.activeElement) node = node.shadowRoot.activeElement;
  if (node?.type === 'password') return '';
  return typeof node?.selectionStart === 'number' ? node.value.slice(node.selectionStart, node.selectionEnd) : String(getSelection());
}`;

/** `human`: whether the page is the user's. `titled`: a page changed its title. `closed`: this device no longer shows it. */
export function createScreen({ viewer, patience, field, human, titled, closed }) {
  const [ticket, paneId] = [randomBytes(32).toString('hex'), `afar-${randomBytes(8).toString('hex')}`];
  let size = { w: 1280, h: 800, dpr: 1, touch: false };
  let tab = null;
  let res = null;
  // One connection of the device: what the one before had asked for is not done again.
  let link = '';
  let [sent, seen, done] = [0, 0, 0];
  let held = null;
  let over = false;
  // The network, as the images say it: when each one left, and how long they take to be seen.
  const left = new Map();
  let [pace, delay, changed, moving, last] = [0, 0, 0, 0, 0];
  let [leaving, resting, looking] = [0, 0, 0];
  // Said every second, so that the device knows at once when nothing comes anymore.
  const pulse = setInterval(() => say({}), 1000);
  pulse.unref?.();
  let known = {};

  // ----------------------------------------------------------------- images
  function write(kind, data) {
    if (!res) return;
    const head = Buffer.alloc(5);
    head[0] = kind;
    head.writeUInt32BE(data.length, 1);
    res.write(Buffer.concat([head, data]));
  }
  const say = (message) => write(SAID, Buffer.from(JSON.stringify(message)));
  function image(from, { data, sessionId }) {
    const next = () => quiet(from.send('Page.screencastFrameAck', { sessionId }));
    if (from !== tab || !res) return next();
    const now = performance.now();
    moving = sent > seen || now - last < CLOSE ? moving + 1 : 1;
    last = now;
    if (moving === MOVEMENT) void quiet(cast(PACES[pace]));
    clearTimeout(resting);
    if (moving >= MOVEMENT) resting = setTimeout(() => ((moving = 0), void quiet(cast(WHOLE))), RESTING);
    held?.next();
    held = { data, next };
    advance();
  }
  function advance() {
    if (!held || sent - seen >= AHEAD) return;
    const { data, next } = held;
    held = null;
    left.set(++sent, performance.now());
    write(DRAWN, Buffer.from(data, 'base64'));
    // Chromium waits for this answer before it goes on.
    setTimeout(next, INTERVAL);
  }
  function arrived(images) {
    for (let now = performance.now(); seen < Math.min(images, sent); ) {
      delay += (now - left.get(++seen) - delay) / 4;
      left.delete(seen);
      if (now - changed < 1500) continue;
      const wanted = delay > LATE ? pace + 1 : delay < EARLY && now - changed > 6000 ? pace - 1 : pace;
      if (wanted === pace || !PACES[wanted]) continue;
      [pace, changed, delay] = [wanted, now, 200];
      if (moving >= MOVEMENT) void quiet(cast(PACES[pace]));
    }
    advance();
  }
  const cast = (pictures) => {
    const { w, h, dpr } = size;
    const less = pictures === WHOLE ? 1 : Math.max(1, dpr * Math.sqrt((w * h) / SMOOTH)) * pictures.by;
    const most = (side) => Math.round((side * dpr) / less);
    return Promise.all([
      quiet(tab.send('Page.stopScreencast')),
      tab.send('Page.startScreencast', { format: 'jpeg', quality: pictures.quality, maxWidth: most(w), maxHeight: most(h) }),
    ]);
  };
  /** The page at the size of the device, and its images on their way. */
  async function draw() {
    if (!tab || !res) return;
    const [{ send }, { w, h, dpr, touch }] = [tab, size];
    tab.size = { w, h, dpr };
    [held, moving] = [null, 0];
    await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: dpr, mobile: false });
    // Without it, the device would stretch the next images to the shape of those before, and aim beside.
    say({ size: [w, h] });
    await send('Emulation.setTouchEmulationEnabled', { enabled: touch, ...(touch && { maxTouchPoints: 5 }) });
    await cast(WHOLE);
  }

  // ------------------------------------------------------------------- page
  async function world() {
    tab.world ||= tab
      .send('Page.getFrameTree')
      .then(({ frameTree }) => tab.send('Page.createIsolatedWorld', { frameId: frameTree.frame.id, worldName: 'studio' }))
      .then(({ executionContextId }) => executionContextId);
    return tab.world;
  }
  async function ask(script, ...values) {
    const from = tab;
    const contextId = await world().catch((error) => {
      from.world = null;
      throw error;
    });
    const expression = `(${script})(${values.map((value) => JSON.stringify(value)).join()})`;
    return (await from.send('Runtime.evaluate', { expression, contextId, returnByValue: true })).result.value;
  }
  const fieldAt = async (at, choice = null) => ask(await field, { at, choice });
  /** Where the keyboard is in the page, and the title that its scripts give it. */
  async function peek() {
    const from = tab;
    if (!from) return;
    const { field: written } = await fieldAt(null);
    const title = await ask('() => document.title');
    if (from !== tab) return;
    if (!choosing && JSON.stringify(written) !== known.field) {
      known.field = JSON.stringify(written);
      say({ field: written });
    }
    if (title && title !== known.title) titled(from, (known.title = title));
  }
  // After each action, and now and then.
  function look(soon = 0) {
    clearTimeout(looking);
    if (over || !res) return;
    const mine = (looking = setTimeout(async () => {
      await quiet(peek());
      // Unless an action has asked for it meanwhile.
      if (looking === mine) look(soon && soon < 300 ? 300 : 1000);
    }, soon));
  }

  // ---------------------------------------------------------------- gestures
  // A list, a date or a color, that the device shows with what it has for it. The page only gets
  // the finger if it moves on.
  let list = null;
  // Shown there until it is answered: anything else said of a field would close it.
  let choosing = false;
  const offer = (field) => ((choosing = true), say({ field }));
  const fingers = new Map();
  async function touch({ f, k, x, y }) {
    if (k === 'down') {
      const found = (await fieldAt([x, y]).catch(() => null))?.field;
      if (found) return void (list = { f, x, y, field: found });
    } else if (list?.f === f) {
      const first = list;
      if (k === 'move' && Math.hypot(x - first.x, y - first.y) <= 10) return;
      list = null;
      if (k === 'up') offer(first.field);
      if (k !== 'move') return;
      await finger({ f, k: 'down', x: first.x, y: first.y });
    }
    await finger({ f, k, x, y });
  }
  async function finger({ f, k, x, y }) {
    if (k === 'down' || k === 'move') fingers.set(f, { id: f, x, y });
    else if (k === 'up') fingers.delete(f);
    else fingers.clear();
    await tab.send('Input.dispatchTouchEvent', { type: TOUCHES[k], touchPoints: [...fingers.values()] });
  }
  let taken = false;
  async function mouse({ m, x, y, b = 0, bs = 0, c = 1, dx = 0, dy = 0, mods = 0 }) {
    if (m === 'down' && !b) {
      const found = (await fieldAt([x, y]).catch(() => null))?.field;
      if (found) {
        taken = true;
        return offer(found);
      }
    }
    if (m === 'up' && taken) return void (taken = false);
    const button = m === 'move' || m === 'wheel' ? (bs & 1 ? 'left' : 'none') : BUTTONS[b];
    await tab.send('Input.dispatchMouseEvent', { type: MOUSE[m], x, y, button, buttons: bs, clickCount: m === 'down' || m === 'up' ? c : 0, deltaX: dx, deltaY: dy, modifiers: mods });
    if (m !== 'move') return;
    const cursor = await ask(CURSOR, x, y).catch(() => 'default');
    if (cursor !== known.cursor) say({ cursor: (known.cursor = cursor) });
  }
  async function press({ d, key, code, vk, mods = 0, text }) {
    // Read before the page answers to it: cut, it would be gone.
    if (d === 'down' && mods === 2 && /^[cx]$/i.test(key)) say({ copied: await ask(SELECTED).catch(() => '') });
    const type = d === 'up' ? 'keyUp' : text ? 'keyDown' : 'rawKeyDown';
    await tab.send('Input.dispatchKeyEvent', { type, key, code, windowsVirtualKeyCode: vk, modifiers: mods, ...(type === 'keyDown' && { text }) });
  }
  /** From the keyboard of a phone, which says what is written rather than its keys. */
  async function type({ text, key, times = 1 }) {
    if (text) await tab.send('Input.insertText', { text });
    for (let i = 0; KEYS[key] && i < times; i++)
      for (const d of ['down', 'up']) await press({ d, key, code: key, vk: KEYS[key], text: key === 'Enter' ? '\r' : '' });
  }
  const queue = [];
  let working = false;
  async function act(event) {
    if (event.w) {
      Object.assign(size, limits(event));
      return draw();
    }
    if (!tab || 'silent' in event) return;
    if (!human()) {
      if (event.k === 'down' || event.m === 'down' || event.d === 'down' || event.text || event.key) say({ refused: 'agent' });
      return;
    }
    if (event.k === 'down' || event.m === 'down' || event.d || 'value' in event) choosing = false;
    if (event.k) await touch(event);
    else if (event.m) {
      // Only the last place of the mouse matters, and the whole way of its wheel.
      while (queue[0]?.m === event.m && (event.m === 'move' || event.m === 'wheel')) {
        const next = queue.shift();
        event = { ...next, dx: (event.dx || 0) + (next.dx || 0), dy: (event.dy || 0) + (next.dy || 0) };
      }
      await mouse(event);
    } else if (event.d) await press(event);
    else if (event.text || event.key) await type(event);
    else if (event.value !== undefined && event.value !== null) await fieldAt(null, String(event.value));
    if (event.k !== 'move' && event.m !== 'move' && event.d !== 'up') look(60);
  }
  async function work(events) {
    queue.push(...events);
    // Far more than a person can do: it is not one.
    if (queue.length > 5000) return close();
    if (working) return;
    working = true;
    while (queue.length && !over) await quiet(act(queue.shift()));
    working = false;
  }
  function limits({ w, h, dpr, touch = size.touch }) {
    const within = (value, least, most) => Math.min(most, Math.max(least, Number(value) || least));
    return { w: Math.round(within(w, 200, 4000)), h: Math.round(within(h, 200, 4000)), dpr: within(dpr, 1, 2), touch: touch === true };
  }

  function wait() {
    clearTimeout(leaving);
    leaving = setTimeout(close, patience);
    leaving.unref?.();
  }
  function close(reason) {
    if (over) return;
    if (typeof reason === 'string') say({ end: reason });
    over = true;
    for (const timer of [leaving, resting, looking]) clearTimeout(timer);
    clearInterval(pulse);
    if (tab) void quiet(tab.send('Page.stopScreencast'));
    const last = res;
    tab = res = null;
    last?.end();
    closed();
  }
  wait();
  return {
    ...{ viewer, ticket, paneId, image, close },
    resize: (next) => void Object.assign(size, limits(next)),
    show(next) {
      if (next === tab) return;
      if (tab) void quiet(tab.send('Page.stopScreencast'));
      tab = next;
      fingers.clear();
      [known, list, choosing, taken] = [{}, null, false, false];
      void quiet(draw());
      look();
    },
    gone(which) {
      if (tab === which) tab = null;
    },
    stream(response) {
      const before = res;
      res = response;
      before?.end();
      clearTimeout(leaving);
      link = randomBytes(8).toString('hex');
      [sent, seen, done, held, known] = [0, 0, 0, null, {}];
      left.clear();
      response.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' });
      response.on('close', () => {
        if (res !== response) return;
        res = null;
        if (!over) wait();
      });
      say({ link });
      void quiet(draw());
      look();
    },
    /** `images`: how many have arrived. Each event has its number, and comes again until it is known to have arrived. */
    input({ link: from, images, events }) {
      if (from !== link || !Array.isArray(events)) return { done: 0 };
      arrived(Number(images) || 0);
      void work(events.filter(([number]) => number === done + 1 && ++done).map(([, event]) => event));
      return { done };
    },
  };
}
