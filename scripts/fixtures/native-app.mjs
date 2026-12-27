// The Windows application, for the pages of the browser: its private pipe and what the interface asks
// of it, played by pages of a real Chromium. Windows itself, its windows and its sound are not.
import { readFile, stat } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';

const fieldScript = await readFile(new URL('../../src-tauri/src/native_field.js', import.meta.url), 'utf8');
const KEYS = { Backspace: 8, Tab: 9, Enter: 13, Escape: 27, End: 35, Home: 36, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, Delete: 46 };
const refused = (nativeCode) => Object.assign(new Error(nativeCode), { nativeCode });

/** What the interface finds in its window, in place of WebView2 and Tauri. */
function bridge() {
  if (location.hostname !== '127.0.0.1') return;
  const webview = Object.assign(new EventTarget(), { releaseBuffer() {} });
  Object.defineProperty(window, 'chrome', { configurable: true, value: { ...window.chrome, webview } });
  window.__PRIME_STUDIO_DESKTOP__ = true;
  window.__TAURI__ = {
    core: {
      async invoke(command, payload) {
        const { error, value } = await window.nativeInvoke(command, payload || {});
        if (error) throw error;
        return value;
      },
    },
  };
  const [head, feeds] = [64, new Map()];
  const canvas = new OffscreenCanvas(1, 1).getContext('2d', { willReadFrequently: true, alpha: false });
  // As the application writes them: a counter, the last image and its size, then three images.
  window.nativeImage = async (name, picture) => {
    const bytes = Uint8Array.from(atob(picture), (letter) => letter.charCodeAt(0));
    const image = await createImageBitmap(new Blob([bytes], { type: 'image/jpeg' }));
    const { width, height } = image;
    let feed = feeds.get(name);
    if (!feed || feed.room < width * height * 4) {
      const room = width * height * 4;
      feed = { room, count: 0, memory: new ArrayBuffer(head + 3 * room) };
      feeds.set(name, feed);
      const event = new Event('sharedbufferreceived');
      event.additionalData = { studioPage: name, head, room };
      event.getBuffer = () => feed.memory;
      webview.dispatchEvent(event);
    }
    [canvas.canvas.width, canvas.canvas.height] = [width, height];
    canvas.drawImage(image, 0, 0);
    const { data } = canvas.getImageData(0, 0, width, height);
    const slot = ++feed.count % 3;
    const pixels = new Uint8Array(feed.memory, head + slot * feed.room, data.length);
    for (let i = 0; i < data.length; i += 4) pixels.set([data[i + 2], data[i + 1], data[i], 255], i);
    new Uint32Array(feed.memory, 0, 4).set([feed.count, slot, width, height]);
  };
  window.nativeForget = (name) => feeds.delete(name);
  // The sound as the application writes it: a counter, then the last second. Here, a tone.
  const tones = new Map();
  window.nativeSound = (name, heard) => {
    clearInterval(tones.get(name));
    tones.delete(name);
    if (!heard) return;
    const rate = 48000;
    const memory = new ArrayBuffer(head + rate * 8);
    const event = new Event('sharedbufferreceived');
    event.additionalData = { studioSound: name, head, rate };
    event.getBuffer = () => memory;
    webview.dispatchEvent(event);
    const [counter, samples, start] = [new Uint32Array(memory, 0, 1), new Float32Array(memory, head), performance.now()];
    tones.set(name, setInterval(() => {
      for (const end = ((performance.now() - start) / 1000) * rate; counter[0] < end; counter[0]++)
        samples.fill(Math.sin((counter[0] * 2 * Math.PI * 440) / rate) / 4, (counter[0] % rate) * 2, (counter[0] % rate) * 2 + 2);
    }, 5));
  };
}

/** `browser`: the Chromium that plays the pages. The interface is given with `attach`.
    `folder`: where the pages download. */
export function createNativeApp(browser, folder) {
  let [emit, connected, frozen, interfacePage, context] = [() => {}, true, false, null, null];
  const [tabs, panes, active, humans, asked] = [new Map(), new Map(), new Map(), new Set(), new Map()];
  // What the pages wait for, what was decided for good, and the files on their way.
  const [waiting, choices, files] = [new Map(), [], new Map()];
  let questions = 0;
  const event = (tab, name, params) => emit({ event: name, tab: tab.binding, epoch: tab.epoch, params });
  const mounted = (paneId, sid, ticket) => emit({ event: 'mount', tab: '', epoch: 0, params: { paneId, sid, ticket } });

  const answered = (tab, name, params = {}) =>
    new Promise((done) => {
      const id = ++questions;
      waiting.set(id, (answer) => done({ id, ...answer }));
      event(tab, name, { id, ...params });
    });
  async function download(tab, file) {
    const { id, allow } = await answered(tab, 'downloadRequested');
    if (!allow) return file.cancel();
    const path = join(folder, file.suggestedFilename());
    const tell = (state, received) => emit({ event: 'download', tab: '', epoch: 0, params: { id, path, received, total: 0, state } });
    files.set(id, file);
    tell('running', 0);
    const failed = await file.saveAs(path).then(() => false, () => true);
    files.delete(id);
    tell(failed ? 'failed' : 'done', failed ? 0 : (await stat(path)).size);
  }

  async function open(binding, epoch, { sid, projectKey, proxyPort }) {
    context ||= await browser.newContext({ hasTouch: true, locale: 'fr-FR' });
    const page = await context.newPage();
    const cdp = await context.newCDPSession(page);
    const first = [...tabs.values()].find((other) => other.projectKey === projectKey)?.first || { binding, epoch };
    const tab = { binding, epoch, sid, page, cdp, shown: null, first, projectKey, proxyPort };
    tabs.set(binding, tab);
    await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true });
    page.on('popup', async (popup) => {
      const url = popup.url();
      await popup.close().catch(() => {});
      event(tab, 'popupRequested', { url });
    });
    page.on('download', (file) => (tab.downloads = Promise.all([tab.downloads, download(tab, file)])));
    cdp.on('Page.screencastFrame', ({ data, sessionId }) => {
      const next = () => cdp.send('Page.screencastFrameAck', { sessionId }).catch(() => {});
      if (!interfacePage || !tab.shown) return void next();
      void interfacePage.evaluate(([name, picture]) => nativeImage(name, picture), [binding, data]).then(next, next);
    });
    cdp.on('Page.frameStoppedLoading', async () => {
      const { entries, currentIndex } = await cdp.send('Page.getNavigationHistory').catch(() => ({ entries: [] }));
      event(tab, 'historyChanged', { canGoBack: currentIndex > 0, canGoForward: currentIndex < entries.length - 1 });
      event(tab, 'titleChanged', { title: await page.title().catch(() => '') });
    });
    return { binding, proxyPort, projectKey };
  }
  async function hide(tab, resized = false) {
    if (!tab?.shown) return;
    tab.shown = null;
    if (!resized) tab.heard = false;
    await tab.cdp.send('Page.stopScreencast').catch(() => {});
    if (!resized) await interfacePage?.evaluate((name) => nativeSound(name, false), tab.binding).catch(() => {});
    await interfacePage?.evaluate((name) => nativeForget(name), tab.binding).catch(() => {});
  }
  const operations = {
    async activate(tab) {
      const old = tabs.get(active.get(tab.sid));
      active.set(tab.sid, tab.binding);
      if (old !== tab) await hide(old);
    },
    async close(tab) {
      tabs.delete(tab.binding);
      if (active.get(tab.sid) === tab.binding) active.delete(tab.sid);
      await tab.downloads;
      await tab.page.close().catch(() => {});
      // The last page of a profile takes its processes away.
      const { first, projectKey, proxyPort } = tab;
      if (![...tabs.values()].some((other) => other.first === first)) event(first, 'environmentExited', { projectKey, proxyPort });
    },
    async inputOwner(tab, { owner }) {
      if (owner === 'human' && ![...panes.values()].some(({ sid }) => sid === tab.sid)) throw refused('denied');
      humans[owner === 'human' ? 'add' : 'delete'](tab.sid);
    },
    async sub(tab, { method }) {
      tab.cdp.on(method, (params) => event(tab, method, params));
    },
    cdp: (tab, { method, params }) => tab.cdp.send(method, params),
    'site/answer': (_tab, { id, ...answer }) => {
      waiting.get(id)?.(answer);
      waiting.delete(id);
    },
    'site/choices': ({ projectKey }) => choices.filter((one) => one.projectKey === projectKey),
    'site/forget': ({ projectKey }, { kind, origin }) =>
      void choices.splice(choices.findIndex((one) => one.projectKey === projectKey && one.kind === kind && one.origin === origin), 1),
    capture: async (tab) => ({ data: (await tab.cdp.send('Page.captureScreenshot')).data }),
  };
  async function call(op, binding, epoch, payload, signal) {
    signal?.throwIfAborted();
    if (!connected) throw refused('stale');
    if (op === 'open') return open(binding, epoch, payload);
    if (op === 'download/cancel') return void files.get(payload.id)?.cancel();
    if (op === 'interface') {
      const id = ++questions;
      const answer = new Promise((resolve, reject) => {
        asked.set(id, resolve);
        signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
      });
      if (!interfacePage) throw refused('denied');
      // An interface that is busy answers to nothing.
      const told = interfacePage.evaluate((detail) => dispatchEvent(new CustomEvent('studio:browser-afar', { detail })), { id, ask: payload });
      return Promise.race([answer, told.then(() => answer)]);
    }
    const tab = tabs.get(binding);
    if (tab?.epoch !== epoch) throw refused('stale');
    return (await operations[op]?.(tab, payload)) ?? null;
  }

  /** The tab a pane has the right to: the same rule as in the application. */
  function owned({ binding, epoch, paneId, ticket }) {
    const [tab, pane] = [tabs.get(binding), panes.get(paneId)];
    if (!tab || tab.epoch !== epoch || active.get(tab.sid) !== binding || pane?.sid !== tab.sid || pane.ticket !== ticket) throw 'stale';
    return tab;
  }
  const commands = {
    async native_pane_mount({ sessionId, paneId, ticket }) {
      const old = panes.get(paneId);
      if (!sessionId && old && old.ticket !== ticket) throw 'stale';
      panes.delete(paneId);
      if (sessionId) for (const [id, pane] of panes) if (pane.sid === sessionId) panes.delete(id);
      const fresh = sessionId ? randomBytes(32).toString('hex') : '';
      for (const sid of new Set([old?.sid, sessionId])) await hide(tabs.get(active.get(sid)));
      if (sessionId) panes.set(paneId, { sid: sessionId, ticket: fresh });
      mounted(paneId, sessionId, fresh);
      return fresh;
    },
    async native_pane_layout(request) {
      const tab = owned(request);
      const { rect, visible, canvas, seq } = request;
      if (!visible) await hide(tab);
      else {
        const [width, height] = rect.slice(2).map(Math.round);
        const deviceScaleFactor = canvas?.draw || 1;
        const shown = `${width} ${height} ${deviceScaleFactor}`;
        if (tab.shown !== shown) {
          await hide(tab, true);
          await tab.cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor, mobile: false });
          tab.shown = shown;
          await tab.cdp.send('Page.startScreencast', { format: 'jpeg', quality: 90 });
        }
      }
      event(tab, 'paneVisibility', { visible });
      return seq;
    },
    async native_pane_touch({ fingers, ...request }) {
      const tab = owned(request);
      if (!humans.has(tab.sid)) return;
      tab.fingers ||= new Map();
      for (const { id, step, at: [x, y] } of fingers) {
        if (step < 2) tab.fingers.set(id, { id, x, y });
        else tab.fingers.delete(id);
        const type = ['touchStart', 'touchMove', 'touchEnd', 'touchCancel'][step];
        await tab.cdp.send('Input.dispatchTouchEvent', { type, touchPoints: step > 2 ? [] : [...tab.fingers.values()] });
      }
    },
    async native_pane_type({ text, key, times = 1, ...request }) {
      const tab = owned(request);
      if (!humans.has(tab.sid)) return;
      if (text) await tab.cdp.send('Input.insertText', { text });
      const windowsVirtualKeyCode = KEYS[key];
      for (let i = 0; windowsVirtualKeyCode && i < times; i++) {
        const press = { key, code: key, windowsVirtualKeyCode };
        const enter = key === 'Enter';
        await tab.cdp.send('Input.dispatchKeyEvent', { ...press, type: enter ? 'keyDown' : 'rawKeyDown', ...(enter && { text: '\r' }) });
        await tab.cdp.send('Input.dispatchKeyEvent', { ...press, type: 'keyUp' });
      }
    },
    async native_pane_field({ at, choice, ...request }) {
      const tab = owned(request);
      if (choice !== null && !humans.has(tab.sid)) throw 'denied';
      const expression = `(${fieldScript})(${JSON.stringify({ at, choice })})`;
      const { frameTree } = await tab.cdp.send('Page.getFrameTree');
      const place = await tab.cdp.send('Page.createIsolatedWorld', { frameId: frameTree.frame.id, worldName: 'studio' });
      return (await tab.cdp.send('Runtime.evaluate', { expression, contextId: place.executionContextId, returnByValue: true })).result.value;
    },
    async native_pane_sound({ heard, ...request }) {
      const tab = owned(request);
      tab.heard = heard;
      await interfacePage.evaluate(([name, on]) => nativeSound(name, on), [tab.binding, heard]);
    },
    native_pane_freeze: async (request) => ({ data: (await owned(request).cdp.send('Page.captureScreenshot')).data }),
    async native_browser_answer({ id, result }) {
      asked.get(id)?.(result);
      asked.delete(id);
    },
    async native_browser_directory_ticket() {
      const ticket = randomBytes(32).toString('hex');
      emit({ event: 'directoryTicket', epoch: 0, tab: '', params: { ticket } });
      return ticket;
    },
  };
  return {
    connectNative(onEvent) {
      emit = onEvent;
      return { get connected() { return connected; }, get silent() { return frozen; }, call, reset() {}, close() {}, retry: async () => connected };
    },
    /** `target`: the window of the application. Called before it opens Studio. */
    async attach(target) {
      await target.exposeFunction('nativeInvoke', async (command, payload) => {
        try {
          if (!commands[command]) throw command;
          return { value: await commands[command](payload) };
        } catch (error) {
          return { error: String(error) };
        }
      });
      await target.addInitScript(bridge);
      interfacePage = target;
    },
    /** The application is closed, or opened again. */
    async setOpen(open) {
      connected = open;
      if (open) return;
      for (const tab of tabs.values()) await tab.page.close().catch(() => {});
      for (const kept of [tabs, panes, active, humans]) kept.clear();
      emit({ event: 'disconnected', tab: '', epoch: 0, params: {} });
    },
    /** Closed for the server, it still takes its calls without a word. */
    freeze: (on) => void (frozen = on),
    page: (sid) => tabs.get(active.get(sid))?.page,
    /** The page starts or stops making a sound. */
    play: (sid, playing) => event(tabs.get(active.get(sid)), 'audioChanged', { playing }),
    /** The page asks the user for `kind`. True once it is allowed. */
    async ask(sid, kind, user = true) {
      const tab = tabs.get(active.get(sid));
      const { projectKey } = tab;
      const origin = `${new URL(tab.page.url()).origin}/`;
      const known = choices.find((one) => one.projectKey === projectKey && one.kind === kind && one.origin === origin);
      if (known) return known.allow;
      const { allow, keep } = await answered(tab, 'permissionRequested', { kind, origin, user });
      if (keep) choices.push({ projectKey, kind, origin, allow });
      return allow;
    },
    /** Whether the sound of the page is being taken from Windows. */
    heard: (sid) => !!tabs.get(active.get(sid))?.heard,
  };
}
