// The browser of a Studio on a server, where there is no Windows application: pages of Chromium take the place of those
// of WebView2, and the devices of the user are its only screens. The manager (lib/browser.mjs) finds here the same
// operations and the same events as in the application (src-tauri/src/native_host.rs).
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { access, copyFile, mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { connect, createServer, Socket } from 'node:net';
import { basename, extname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { nativeEgress } from './browser-native-egress.mjs';
import { createScreen } from './browser-screen.mjs';

const SLOWEST = 20000;
const POPUP_KEPT = 60000;
const NOBODY = { w: 1280, h: 800, dpr: 1 };
const refused = (nativeCode, message = nativeCode) => Object.assign(new Error(message), { nativeCode });
const quiet = (promise) => promise.catch(() => {});

/** Commands and events of one Chromium, through `door`: texts in JSON, each ended by a zero. */
function speak(door, heard) {
  const waiting = new Map();
  let [last, parts] = [0, []];
  function read(text) {
    const message = JSON.parse(text);
    const asked = waiting.get(message.id);
    waiting.delete(message.id);
    if (message.method) heard(message);
    else if (message.error) asked?.reject(refused('host', message.error.message));
    else asked?.resolve(message.result);
  }
  door.on('data', (data) => {
    for (let end; (end = data.indexOf(0)) >= 0; data = data.subarray(end + 1))
      try {
        read(Buffer.concat([...parts.splice(0), data.subarray(0, end)]).toString());
      } catch (error) {
        // Nothing that a browser says may stop Studio, and its agents.
        console.warn(`[server-browser] ${error.message}`);
        return door.destroy();
      }
    if (data.length) parts.push(data);
  });
  door.on('close', () => {
    for (const { reject } of waiting.values()) reject(refused('stale'));
    waiting.clear();
  });
  const send = (method, params = {}, sessionId) =>
    new Promise((resolve, reject) => {
      if (door.destroyed) return reject(refused('stale'));
      waiting.set(++last, { resolve, reject, sessionId });
      door.write(`${JSON.stringify({ id: last, method, params, sessionId })}\0`);
    });
  /** A page that is gone leaves without an answer what it was asked: the click that closed it, for example. */
  send.over = (sessionId) => {
    for (const [id, one] of waiting)
      if (one.sessionId === sessionId) {
        waiting.delete(id);
        one.reject(refused('stale'));
      }
  };
  return send;
}

/**
 * Where Chromium runs: another container, without a network (docker/browser.mjs). They share two folders, and each one only
 * writes in its own: a page that would take this container over still changes nothing on the side of the agents.
 */
export function chromiumBeside(folder) {
  const [mine, its] = [join(folder, 'in'), join(folder, 'out')];
  const secret = randomBytes(32).toString('hex');
  let main = null;
  let over = false;
  const ask = (more) => {
    const door = connect(join(its, 'host.sock'));
    door.on('error', () => {});
    door.write(`${JSON.stringify({ secret, ...more })}\n`);
    return door;
  };
  // Left by a Studio that was stopped at once.
  const clean = readdir(mine).then((names) => Promise.all(names.map((name) => rm(join(mine, name), { recursive: true, force: true }))));
  return {
    given: join(mine, 'files'),
    taken: join(its, 'files'),
    forget: (name) => void main?.write(`${name}\n`),
    /** Held open, this connection is what makes Studio the only one that the browsers obey. */
    async watch(changed) {
      await quiet(clean);
      if (over) return;
      main = ask();
      main.once('data', () => changed(true));
      main.once('close', () => {
        changed(false);
        setTimeout(() => this.watch(changed), 1000).unref();
      });
    },
    open: (profile, proxy, habits) => ask({ profile, proxy, ...habits }),
    /** What a page asks comes in by a file of the folder, since its container has no network. */
    async egress(protectedPorts) {
      // Never what a host of servers only tells to the machine itself.
      const dial = (port, address) => (/^(?:::ffff:)?169\.254\./.test(address) ? new Socket().destroy(new Error('Refused.')) : connect(port, address));
      const proxy = await nativeEgress(protectedPorts, { dial });
      const door = createServer((page) => {
        const out = connect(proxy.port, '127.0.0.1');
        for (const [one, other] of [[page, out], [out, page]]) one.on('error', () => {}).on('close', () => other.destroy()).pipe(other);
      });
      await new Promise((ready, failed) => door.once('error', failed).listen(join(mine, `proxy-${proxy.port}.sock`), ready));
      return {
        ...proxy,
        close() {
          door.close();
          proxy.close();
        },
      };
    },
    close() {
      over = true;
      main?.destroy();
    },
  };
}

/** `link`: how to reach Chromium. `downloads`: where the files of the pages end. `memory`: the file where the habits of the
    user are kept. `field`: the text of src-tauri/src/native_field.js. `patience`: before a page leaves a device that does not
    answer. */
export function createChromium({ link, downloads, memory, field, patience = 10000 }) {
  let emit = () => {};
  let mounted = async () => {};
  let connected = false;
  let numbers = 0;
  // Those of the last device that came: the sites answer in its language, and tell its time. An agent can open the first page.
  let habits = { languages: 'en', zone: 'UTC' };
  try {
    Object.assign(habits, JSON.parse(readFileSync(memory, 'utf8')));
  } catch {
    // No device has come yet.
  }
  const [environments, tabs, active, humans, screens, transfers] = [new Map(), new Map(), new Map(), new Set(), new Map(), new Map()];
  const tell = (tab, event, params) => emit({ event, tab: tab.binding, epoch: tab.epoch, params });
  const shownOf = (sid) => tabs.get(active.get(sid));

  // ---------------------------------------------------------------- Chromium
  async function environment(projectKey, proxyPort) {
    const known = environments.get(projectKey);
    if (known) {
      if (known.proxyPort !== proxyPort || known.leaving) throw refused('stale');
      await known.ready;
      return known;
    }
    const door = link.open(projectKey, proxyPort, habits);
    const env = { door, projectKey, proxyPort, first: null, pages: new Map(), sessions: new Map(), popups: new Set(), arrived: new Map(), creating: 0, used: null };
    env.send = speak(door, (message) => heard(env, message));
    environments.set(projectKey, env);
    door.on('close', () => left(env));
    env.ready = (async () => {
      await env.send('Browser.setDownloadBehavior', { behavior: 'allowAndName', downloadPath: link.taken, eventsEnabled: true });
      await env.send('Target.setDiscoverTargets', { discover: true });
      // Held until it is ready: a window that a page opens has done nothing yet.
      await env.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true, filter: [{ type: 'page' }] });
    })();
    await env.ready.catch((error) => {
      door.destroy();
      throw error;
    });
    return env;
  }
  function left(env) {
    if (environments.get(env.projectKey) !== env) return;
    environments.delete(env.projectKey);
    for (const one of transfers.values()) if (one.env === env) finish(one, 'failed');
    for (const tab of env.pages.values()) if (tabs.delete(tab.binding)) tell(tab, 'failed', {});
    const { first, projectKey, proxyPort } = env;
    if (first) tell(first, 'environmentExited', { projectKey, proxyPort });
  }
  /** Without a page, nor a file on its way, a browser has no reason to stay. */
  function rest(env) {
    if (env.pages.size || env.leaving || [...transfers.values()].some((one) => one.env === env)) return;
    env.leaving = true;
    quiet(env.send('Browser.close'));
  }

  /** A page ready for Studio, whether it was asked for or opened by another one. */
  async function prepare(env, page) {
    const { session } = page;
    env.sessions.set(session, page);
    page.send = (method, params, child) => {
      if (method.startsWith('Input.')) env.used = page;
      return env.send(method, params, child || session);
    };
    const steps = [
      ['Page.enable'],
      ['Emulation.setFocusEmulationEnabled', { enabled: true }],
      // The menu of Chromium would open where nobody sees it, and take the next click. The one of the page still works.
      ['Page.addScriptToEvaluateOnNewDocument', { source: 'addEventListener("contextmenu", (event) => event.preventDefault())', worldName: 'studio' }],
      ['Emulation.setDeviceMetricsOverride', { width: page.size.w, height: page.size.h, deviceScaleFactor: page.size.dpr, mobile: false }],
      ['Runtime.runIfWaitingForDebugger'],
    ].map(([method, params]) => page.send(method, params));
    await Promise.all(steps);
    return page;
  }
  async function create(env) {
    env.creating++;
    try {
      const { targetId } = await env.send('Target.createTarget', { url: 'about:blank', newWindow: true });
      for (let i = 0; !env.arrived.has(targetId) && i < 200; i++) await delay(10);
      const session = env.arrived.get(targetId);
      env.arrived.delete(targetId);
      if (!session) throw refused('host');
      return await prepare(env, { env, targetId, session, size: NOBODY });
    } finally {
      env.creating--;
    }
  }
  /** A page opens another one, as many do to connect to an account: it stays the opener of the new tab. */
  function popup(env, opener, targetId, session) {
    const page = { env, targetId, session, size: opener.size, opener };
    env.popups.add(page);
    page.timer = setTimeout(() => forget(page), POPUP_KEPT);
    page.timer.unref();
    const ready = prepare(env, page);
    if (opener.opening) request(page, opener.opening);
    // Opened with a key held or the middle button, only being there says where it goes.
    else quiet(ready.then(() => page.send('Page.getFrameTree')).then(({ frameTree }) => there(page, frameTree.frame)));
    quiet(ready);
    opener.opening = '';
  }
  function request(page, url) {
    page.popup = url;
    tell(page.opener, 'popupRequested', { url });
  }
  function there(page, { parentId, url, unreachableUrl }) {
    if (page.opener && !page.popup && !parentId && url !== 'about:blank') request(page, unreachableUrl || url);
  }
  function forget(page) {
    clearTimeout(page.timer);
    if (page.env.popups.delete(page)) quiet(page.env.send('Target.closeTarget', { targetId: page.targetId }));
  }

  function heard(env, { method, params, sessionId }) {
    if (method === 'Target.detachedFromTarget') env.send.over(params.sessionId);
    if (!sessionId) {
      const page = [...env.pages.values()].find(({ targetId }) => targetId === (params.targetInfo?.targetId || params.targetId));
      if (method === 'Target.attachedToTarget') {
        const { targetId, openerId } = params.targetInfo;
        const opener = openerId ? [...env.pages.values()].find((one) => one.targetId === openerId) : !env.creating && env.used;
        if (opener) popup(env, opener, targetId, params.sessionId);
        else env.arrived.set(targetId, params.sessionId);
      } else if (method === 'Target.targetCrashed') {
        if (page) lost(page, 'failed');
      } else if (method === 'Target.targetDestroyed') {
        for (const one of env.popups) if (one.targetId === params.targetId) forget(one);
        // It closed itself, as the window of a connection does once it is done.
        if (page) lost(page, 'closed');
      } else if (method === 'Browser.downloadProgress') progress(params);
      return;
    }
    const tab = env.sessions.get(sessionId);
    if (!tab) return;
    if (method === 'Target.attachedToTarget') env.sessions.set(params.sessionId, tab);
    else if (method === 'Target.detachedFromTarget') env.sessions.delete(params.sessionId);
    else if (method === 'Page.windowOpen') tab.opening = params.url || 'about:blank';
    else if (/^Page\.frameSt(?:art|opp)edLoading$/.test(method) && params.frameId === tab.targetId) tab.loading = method === 'Page.frameStartedLoading';
    else if (method === 'Page.screencastFrame') return void screens.get(tab.sid)?.image(tab, params);
    else if (method === 'Page.downloadWillBegin') return void arrives(tab, params);
    if (!tab.binding) return void (method === 'Page.frameNavigated' && there(tab, params.frame));
    if (sessionId === tab.session && /^Page\.(?:frameNavigated|navigatedWithinDocument|domContentEventFired|frameStoppedLoading)$/.test(method)) {
      if (method === 'Page.frameNavigated' && !params.frame.parentId) tab.world = null;
      void quiet(history(tab));
    }
    if (method === 'Fetch.requestPaused' && sessionId === tab.session && params.resourceType === 'Document' && params.frameId === tab.targetId) tab.going = params;
    if (tab.subs.has(method)) emit({ event: method, tab: tab.binding, epoch: tab.epoch, params, ...(sessionId !== tab.session && { sessionId }) });
  }
  async function history(tab) {
    const { entries, currentIndex } = await tab.send('Page.getNavigationHistory');
    tell(tab, 'historyChanged', { canGoBack: currentIndex > 0, canGoForward: currentIndex < entries.length - 1 });
    titled(tab, entries[currentIndex].title);
  }
  const titled = (tab, title) => tell(tab, 'titleChanged', { title });
  function lost(tab, event) {
    drop(tab);
    tell(tab, event, {});
    if (event === 'failed') quiet(tab.env.send('Target.closeTarget', { targetId: tab.targetId }));
    rest(tab.env);
  }
  function drop(tab) {
    const { env } = tab;
    tabs.delete(tab.binding);
    env.pages.delete(tab.binding);
    for (const [session, one] of env.sessions) if (one === tab) env.sessions.delete(session);
    if (active.get(tab.sid) === tab.binding) active.delete(tab.sid);
    screens.get(tab.sid)?.gone(tab);
    void quiet(rm(join(link.given, tab.binding), { recursive: true, force: true }));
  }

  // --------------------------------------------------------------- downloads
  function arrives(tab, { guid, suggestedFilename }) {
    const one = { id: ++numbers, guid, env: tab.env, name: basename(suggestedFilename) || 'file', path: '', received: 0, total: 0, state: 'running' };
    transfers.set(one.id, one);
    tell(tab, 'downloadRequested', { id: one.id });
  }
  const say = ({ id, path, received, total }, state) => emit({ event: 'download', tab: '', epoch: 0, params: { id, path, received, total, state } });
  function progress({ guid, totalBytes, receivedBytes, state }) {
    const one = [...transfers.values()].find((each) => each.guid === guid);
    if (!one) return;
    Object.assign(one, { received: receivedBytes, total: totalBytes, state: { completed: 'done', canceled: 'failed' }[state] || 'running' });
    follow(one);
  }
  // Told once the user has accepted it, even if it was faster than them.
  function follow(one) {
    if (!one.path) return;
    if (one.state === 'running') say(one, 'running');
    else void finish(one, one.state);
  }
  async function finish(one, state) {
    if (!transfers.delete(one.id)) return;
    if (one.path && state === 'done') await copyFile(join(link.taken, one.guid), one.path).catch(() => (state = 'failed'));
    link.forget(one.guid);
    if (one.path) say(one, state);
    rest(one.env);
  }
  /** Beside the other files, without taking the place of any. */
  async function place(name) {
    await mkdir(downloads, { recursive: true });
    const end = extname(name);
    for (let i = 0; ; i++) {
      const path = join(downloads, i ? `${basename(name, end)} (${i})${end}` : name);
      const taken = [...transfers.values()].some((one) => one.path === path) || (await access(path).then(() => true, () => false));
      if (!taken) return path;
    }
  }

  // -------------------------------------------------------------- operations
  /** The page of a popup is already on its way: going there again would lose what it was opened with. */
  async function land(tab, params) {
    tab.popup = null;
    const { frame } = (await tab.send('Page.getFrameTree')).frameTree;
    // Unless its site was only allowed since.
    if (frame.unreachableUrl) return tab.send('Page.navigate', params);
    // What the manager has not seen, since it did not know this page yet.
    setImmediate(() => {
      tell(tab, 'Page.frameNavigated', { frame });
      if (!tab.loading) tell(tab, 'Page.frameStoppedLoading', { frameId: frame.id });
    });
    return { frameId: frame.id, loaderId: frame.loaderId };
  }
  /** Refused where it was going, a page stays as it is, and the manager asks the user for a new one. */
  async function stay(tab) {
    const { requestId, request } = tab.going;
    tab.going = null;
    await tab.send('Fetch.fulfillRequest', { requestId, responseCode: 204 });
    tell(tab, 'deniedNavigation', { url: request.url, frame: false });
  }
  /** A file for a page, where its browser can read it. */
  async function lend(tab, path) {
    const copy = join(link.given, tab.binding, String(++numbers), basename(path));
    await mkdir(join(copy, '..'), { recursive: true });
    await copyFile(path, copy);
    return copy;
  }
  const operations = {
    activate(tab) {
      active.set(tab.sid, tab.binding);
      screens.get(tab.sid)?.show(tab);
    },
    async close(tab) {
      drop(tab);
      await quiet(tab.env.send('Target.closeTarget', { targetId: tab.targetId }));
      rest(tab.env);
    },
    inputOwner({ sid }, { owner }) {
      if (owner === 'human' && !screens.has(sid)) throw refused('denied');
      humans[owner === 'human' ? 'add' : 'delete'](sid);
    },
    sub: (tab, { method }) => void tab.subs.add(method),
    async cdp(tab, { method, params, sessionId }) {
      if (sessionId && tab.env.sessions.get(sessionId) !== tab) throw refused('stale');
      if (method === 'Page.navigate' && tab.popup === params.url) return land(tab, params);
      if (method === 'Fetch.failRequest' && !sessionId && tab.going?.requestId === params.requestId) return stay(tab);
      if (method === 'DOM.setFileInputFiles') params = { ...params, files: await Promise.all(params.files.map((path) => lend(tab, path))) };
      return tab.send(method, params, sessionId);
    },
    capture: async (tab) => ({ data: (await tab.send('Page.captureScreenshot', { format: 'png' })).data }),
    async 'site/answer'(_tab, { id, allow }) {
      const one = transfers.get(id);
      if (!one) return;
      if (allow) {
        one.path = await place(one.name);
        follow(one);
      } else {
        quiet(one.env.send('Browser.cancelDownload', { guid: one.guid }));
        await finish(one, 'failed');
      }
    },
    // A server has no camera, no microphone and no place: nothing is ever asked of the user.
    'site/choices': () => [],
  };
  async function open(binding, epoch, { sid, projectKey, proxyPort, popup }) {
    const env = await environment(projectKey, proxyPort);
    const waiting = popup && [...env.popups].find((page) => page.popup && page.opener.sid === sid);
    if (waiting) {
      clearTimeout(waiting.timer);
      env.popups.delete(waiting);
    }
    const tab = waiting || (await create(env));
    Object.assign(tab, { binding, epoch, sid, subs: new Set() });
    env.first ||= tab;
    env.pages.set(binding, tab);
    tabs.set(binding, tab);
    if (waiting) void quiet(history(tab));
    return { binding, proxyPort, projectKey };
  }
  async function show({ action, sid, viewer, ticket, ...size }) {
    let screen = screens.get(sid);
    if (action === 'open') {
      if (screen && screen.viewer !== viewer) screen.close('taken');
      if (!screens.has(sid)) {
        screen = createScreen({
          ...{ viewer, patience, field, titled },
          human: () => humans.has(sid),
          closed() {
            screens.delete(sid);
            emit({ event: 'mount', tab: '', epoch: 0, params: { paneId: screen.paneId, sid: '', ticket: '' } });
          },
        });
        screens.set(sid, screen);
        const { paneId } = screen;
        emit({ event: 'mount', tab: '', epoch: 0, params: { paneId, sid, ticket: screen.ticket } });
        await mounted(sid, screen.ticket, viewer);
      }
      screen.resize(size);
      if (shownOf(sid)) screen.show(shownOf(sid));
      return { ticket: screen.ticket, offer: '' };
    }
    if (screen?.ticket !== ticket) return { stale: true };
    if (action === 'close') screen.close();
    return {};
  }
  async function run(op, binding, epoch, payload) {
    if (!connected) throw refused('stale');
    if (op === 'open') return open(binding, epoch, payload);
    if (op === 'interface') return show(payload);
    if (op === 'download/cancel') {
      const one = transfers.get(payload.id);
      return void (one && quiet(one.env.send('Browser.cancelDownload', { guid: one.guid })));
    }
    const tab = tabs.get(binding);
    if (tab?.epoch !== epoch) throw refused('stale');
    return (await operations[op]?.(tab, payload)) ?? null;
  }
  function call(op, binding, epoch, payload = {}, signal) {
    signal?.throwIfAborted();
    const limit = AbortSignal.timeout(SLOWEST);
    return new Promise((resolve, reject) => {
      limit.addEventListener('abort', () => reject(refused('timeout')), { once: true });
      signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
      run(op, binding, epoch, payload).then(resolve, reject);
    });
  }
  function reset() {
    for (const screen of [...screens.values()]) screen.close('app');
    const doors = [...environments.values()].map(({ door }) => door);
    for (const kept of [environments, tabs, active, humans, transfers]) kept.clear();
    for (const door of doors) door.destroy();
    emit({ event: 'disconnected', tab: '', epoch: 0, params: {} });
  }
  const find = (ticket) => {
    const screen = [...screens.values()].find((one) => one.ticket === ticket);
    if (!screen) throw Object.assign(new Error('This browser is no longer shown here.'), { status: 409, key: 'browser.afarOver' });
    return screen;
  };

  return {
    connectNative(heardBy) {
      emit = heardBy;
      void link.watch((up) => {
        if (connected === up) return;
        connected = up;
        if (!up) reset();
      });
      return {
        // An agent can use a page that nobody looks at.
        offscreen: true,
        silent: false,
        get connected() {
          return connected;
        },
        call,
        reset,
        retry: async () => connected,
        close: () => link.close(),
      };
    },
    egress: link.egress,
    /** `mount`: tells the manager who looks at a conversation. */
    attach: (mount) => void (mounted = mount),
    /** `languages`: `fr-FR,fr,en`; `zone`: `Europe/Paris`. */
    adopt(more) {
      if (more.languages === habits.languages && more.zone === habits.zone) return;
      habits = more;
      void quiet(writeFile(memory, JSON.stringify(more)));
    },
    stream: (ticket, res) => find(ticket).stream(res),
    input: (ticket, body) => find(ticket).input(body),
  };
}
