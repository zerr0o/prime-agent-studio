// The page of a browser that runs on a server. Its images come through the address of Studio, since nothing else leads to a
// server, and a computer uses it with its mouse and its keyboard. The panel (browser-device.js) does the rest as for a PC.
const [SAID, DRAWN] = [0, 1];
const TEXT_MAX = 4096;
const MAC = /^Mac/.test(navigator.platform);
const panes = new WeakMap();
const wait = (ms) => new Promise((done) => setTimeout(done, ms));

/** What shows the images, with what the panel expects of a video. */
function createScreen() {
  const node = document.createElement('canvas');
  const context = node.getContext('2d', { alpha: false });
  const waiting = [];
  Object.defineProperties(node, { videoWidth: { get: () => node.width }, videoHeight: { get: () => node.height } });
  return Object.assign(node, {
    requestVideoFrameCallback: (then) => void waiting.push(then),
    /** Without an image: nothing moves, but the page is still there. */
    shown(image) {
      if (image) {
        if (node.width !== image.width || node.height !== image.height) [node.width, node.height] = [image.width, image.height];
        context.drawImage(image, 0, 0);
        image.close();
      }
      for (const then of waiting.splice(0)) then();
    },
  });
}

/** Takes the place of RTCPeerConnection, with the same two channels. */
export class ServerPeer {
  iceGatheringState = 'complete';
  connectionState = 'connecting';
  localDescription = { sdp: '' };
  screen = createScreen();
  #life = new AbortController();
  #about;
  #link = '';
  #images = 0;
  #events = [];
  #telling = false;
  #more = false;
  #input = { label: 'input', readyState: 'open', bufferedAmount: 0, send: (text) => ((this.#events = JSON.parse(text)), this.#tell()) };
  #say = { label: 'say' };

  constructor({ sessionId, ticket, frame }) {
    this.#about = { sessionId, ticket };
    this.frame = frame;
  }
  async setRemoteDescription() {
    for (const channel of [this.#input, this.#say]) this.ondatachannel({ channel });
    this.#listen().catch(() => {}).then(() => {
      if (this.#life.signal.aborted) return;
      this.connectionState = 'failed';
      this.onconnectionstatechange?.();
    });
  }
  createAnswer = async () => ({ sdp: '' });
  setLocalDescription = async () => {};
  close() {
    this.#life.abort();
  }

  async #listen() {
    const response = await fetch(`/api/browser/afar-stream?${new URLSearchParams(this.#about)}`, { signal: this.#life.signal });
    if (!response.ok) return;
    const reader = response.body.getReader();
    let kept = new Uint8Array(0);
    let drawing = Promise.resolve();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      const data = new Uint8Array(kept.length + value.length);
      data.set(kept);
      data.set(value, kept.length);
      kept = data;
      while (kept.length >= 5) {
        const end = 5 + new DataView(kept.buffer, kept.byteOffset).getUint32(1);
        if (kept.length < end) break;
        const [kind, body] = [kept[0], kept.slice(5, end)];
        kept = kept.subarray(end);
        if (kind === SAID) this.#heard(JSON.parse(new TextDecoder().decode(body)));
        else if (kind === DRAWN) drawing = drawing.then(() => this.#draw(body)).catch(() => {});
      }
    }
  }
  #heard(message) {
    if (message.link) this.#link = message.link;
    if (!Object.keys(message).length) return void (this.#images && this.screen.shown());
    panes.get(this.frame)?.(message);
    this.#say.onmessage?.({ data: JSON.stringify(message) });
  }
  async #draw(body) {
    this.screen.shown(await createImageBitmap(new Blob([body], { type: 'image/jpeg' })));
    this.#images++;
    void this.#tell();
  }
  /** One request at a time carries all that is new: nothing arrives in disorder. */
  async #tell() {
    this.#more = true;
    if (this.#telling) return;
    this.#telling = true;
    while (this.#more && !this.#life.signal.aborted) {
      this.#more = false;
      const body = JSON.stringify({ ...this.#about, link: this.#link, images: this.#images, events: this.#events });
      const answer = await fetch('/api/browser/afar-input', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body, signal: this.#life.signal })
        .then((response) => response.ok && response.json())
        .catch(() => null);
      if (!answer) {
        await wait(200);
        continue;
      }
      if (!answer.done) continue;
      this.#events = this.#events.filter(([number]) => number > answer.done);
      this.#input.onmessage?.({ data: JSON.stringify(answer) });
    }
    this.#telling = false;
  }
}

/**
 * The mouse and the keyboard of a computer. `point` turns a place on screen into one of the page, `may` tells whether the
 * page is the user's, and `aimed` where the mouse goes down. Fingers are followed elsewhere.
 */
export function followMouse(frame, { point, may, refused, send, aimed, signal }) {
  // The keys of the page are written there: accents and other input methods work as they do everywhere.
  const keys = document.createElement('textarea');
  keys.className = 'browser-device-field';
  keys.tabIndex = -1;
  for (const [name, value] of Object.entries({ autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', 'aria-hidden': 'true' })) keys.setAttribute(name, value);
  const down = new Map();
  let [moving, last] = [0, null];
  const mods = (event) =>
    event.getModifierState('AltGraph')
      ? 0
      : (event.altKey ? 1 : 0) | (event.ctrlKey || (MAC && event.metaKey) ? 2 : 0) | (event.metaKey && !MAC ? 4 : 0) | (event.shiftKey ? 8 : 0);
  const at = (event) => ({ ...point(event.clientX, event.clientY), mods: mods(event), bs: event.buttons });
  // On the canvas, only the window in use takes the mouse: elsewhere, it moves the view.
  const mine = (event) => event.target === frame && (!frame.closest('.canvas') || frame.closest('.canvas-window.is-used'));
  const listen = (node, type, run, more) => node.addEventListener(type, run, { signal, ...more });

  // What is said of a mouse as if it were a finger.
  for (const type of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel'])
    listen(frame.parentElement, type, (event) => {
      if (event.pointerType !== 'mouse' || !mine(event)) return;
      event.stopPropagation();
      if (type === 'pointerdown') frame.setPointerCapture(event.pointerId);
    }, { capture: true });
  listen(frame, 'mousedown', (event) => {
    if (!mine(event)) return;
    event.preventDefault();
    if (!may()) return refused(point(event.clientX, event.clientY));
    frame.append(keys);
    keys.focus({ preventScroll: true });
    aimed(point(event.clientX, event.clientY));
    send({ m: 'down', ...at(event), b: event.button, c: event.detail });
  });
  listen(frame, 'mouseup', (event) => mine(event) && may() && send({ m: 'up', ...at(event), b: event.button, c: event.detail }));
  listen(frame, 'mousemove', (event) => {
    if (!mine(event) || !may()) return;
    last = at(event);
    // As often as the screen shows it, and no more.
    moving ||= requestAnimationFrame(() => {
      moving = 0;
      send({ m: 'move', ...last });
    });
  });
  listen(frame, 'wheel', (event) => {
    if (!mine(event) || !may()) return;
    event.preventDefault();
    event.stopPropagation();
    const by = [1, 40, frame.clientHeight][event.deltaMode];
    send({ m: 'wheel', ...at(event), dx: event.deltaX * by, dy: event.deltaY * by });
  }, { passive: false });
  listen(frame, 'contextmenu', (event) => event.target === frame && event.preventDefault());

  /** Those of the panel around the page: another tab, its address, back, reload. */
  const kept = (event) =>
    event.key === 'F5' || (event.altKey && /^Arrow(?:Left|Right)$/.test(event.key)) || (event.ctrlKey && !event.altKey && /^(?:Tab|PageUp|PageDown|t|w|l)$/i.test(event.key));
  const said = ({ key, code, keyCode }) => ({ key, code, vk: keyCode });
  listen(keys, 'keydown', (event) => {
    // An accent being composed: its letter comes as a text.
    if (event.isComposing || event.key === 'Dead' || event.keyCode === 229 || kept(event)) return;
    event.stopPropagation();
    const pressed = mods(event);
    if (pressed === 2 && /^v$/i.test(event.key)) return;
    event.preventDefault();
    down.set(event.code, said(event));
    const text = event.key === 'Enter' ? '\r' : event.key.length === 1 && !(pressed & 7) ? event.key : '';
    send({ d: 'down', ...said(event), mods: pressed, text });
  });
  listen(keys, 'keyup', (event) => {
    event.stopPropagation();
    if (down.delete(event.code)) send({ d: 'up', ...said(event), mods: mods(event) });
  });
  const write = (text) => {
    for (let from = 0; from < text.length; from += TEXT_MAX) send({ text: text.slice(from, from + TEXT_MAX) });
  };
  const composed = () => {
    write(keys.value);
    keys.value = '';
  };
  listen(keys, 'input', (event) => event.isComposing || composed());
  listen(keys, 'compositionend', composed);
  listen(keys, 'paste', (event) => {
    event.preventDefault();
    event.stopPropagation();
    write(event.clipboardData.getData('text/plain').replace(/\r\n?/g, '\n'));
  });
  listen(keys, 'blur', () => {
    for (const key of down.values()) send({ d: 'up', ...key, mods: 0 });
    down.clear();
  });
  panes.set(frame, ({ cursor, copied }) => {
    if (cursor) frame.style.cursor = cursor;
    if (copied) void navigator.clipboard?.writeText(copied).catch(() => {});
  });
}
