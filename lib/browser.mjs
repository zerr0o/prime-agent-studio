import { browserOrigin, isLocalFile, LOCAL_FILES, normalizeBrowserAddress } from '../public/browser-address.js';
import { createHash, randomBytes } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { browserToolDeadline, browserOperationErrorKey } from '../public/browser-operation-error.js';
import { cwdKey } from './store.mjs';
import { nativeBrowserPipe } from './browser-native-pipe.mjs';
import { nativeEgress } from './browser-native-egress.mjs';
import { describePicked, nodeAtPoint, pickedUrl } from './browser-pick.mjs';
import { guardNativeTab } from './browser-native-tab.mjs';
import { FREE_PROFILE, isFreeBrowser } from './browser-free.mjs';
import { createPageRequests, fieldOf, fill, openedField, projectFiles } from './browser-site.mjs';
import { element, inspectPage, keypress, clickPoint, clickHidden, stale, viewport } from './browser-page.mjs';

export function browserUrl(raw) {
  if (typeof raw !== 'string' || raw.length > 8192) throw new Error('Invalid browser URL.');
  let u;
  try { u = new URL(raw); } catch { throw new Error('Enter an absolute HTTP or HTTPS URL, or the path of a file on a drive of this PC.'); }
  if (u.href !== 'about:blank' && !isLocalFile(u) && (!['http:', 'https:'].includes(u.protocol) || u.username || u.password))
    throw new Error('Only http/https URLs without credentials, files on a drive of this PC, or about:blank, are allowed.');
  return u;
}
/** An address asked by the page itself: only a page of this PC leads to a file of this PC. */
function pageUrl(t, raw, opening) {
  const u = browserUrl(raw);
  if (u.protocol === 'file:' && t.origin !== LOCAL_FILES && !opening) throw new Error('Navigation blocked: a web page cannot open a file of this PC.');
  return u;
}
const quiet = (p) => p.catch(() => {});
const REST = 60*60000;
const moved = () => Object.assign(new Error('The tab or page changed.'),{status:409,key:'browser.nativeStale'});
const unavailableFile = () => Object.assign(new Error('File not found or unreadable.'),{code:'browser.fileUnavailable'});
const commandLocal = err => err?.nativeCode === 'limit' || err?.nativeCode === 'timeout';
// Also bounds non-native waits (queue, permission storage, approval and proxy startup).
function until(promise, signal) {
  if (!signal) return promise;
  return new Promise((resolve,reject) => {
    const abort = () => reject(signal.reason);
    if (signal.aborted) abort(); else signal.addEventListener('abort',abort,{once:true});
    Promise.resolve(promise).then(resolve,reject).finally(() => signal.removeEventListener('abort',abort));
  });
}
export function createBrowserManager({ ask, allowedHosts = async () => [], rememberHost,
  isArchived = () => false, protectedPorts = () => [], connectNative = nativeBrowserPipe, createEgress = nativeEgress, askBeforeNewDomain = false, freePages, onTabClosed = () => {} } = {}) {
  let strict = typeof askBeforeNewDomain === 'boolean' ? askBeforeNewDomain : undefined, readingPreference;
  async function loadPolicy() {
    if (strict === undefined) {
      readingPreference ??= Promise.resolve().then(askBeforeNewDomain).finally(() => { readingPreference = null; });
      const value = await readingPreference;
      if (typeof value !== 'boolean') throw new Error('Browser preference unavailable.');
      strict ??= value;
    }
  }
  const tabs = new Map(), viewers = new Map(), queues = new Map();
  let finished = false, serial = 0, generation = 0, epoch = 0, pairLife = new AbortController(), clock = 0;
  const projects = new Map(), generations = new Map(), bindings = new Map(), recoveries = new Map();
  const forSid = sid => [...bindings.values()].filter(t => t.sid === sid);
  // A ticket authorizes a pane, not a controller. Losing the pane only ends UI access.
  const lent = new Set(), panes = new Map(), evicted = new Map((freePages?.all() || []).map(p => [p.id,{...p,reason:'restart'}])), sessions = new Map();
  let directory, nextTicket = new AbortController(), liveScheduled = false;
  const requests = createPageRequests({ changed:sid => emit(sid), left:leave,
    cancel:id => native.call('download/cancel','0'.repeat(32),1,{id}) });
  function revokeDirectory() {
    const old = directory; directory = null;
    if (old) { old.life.abort(); old.revoked?.(); }
  }
  const hiddenActions = new Set(), agentOpenedAt = new Map();
  const waiting = new Set(); // Conversations of a server whose page is for the user, until they see it.
  const paneFor = sid => [...panes.values()].find(p => p.sid === sid && p.accepted);
  const retained = sid => [...evicted.values()].filter(t => t.sid === sid);
  function session(sid) {
    if (!sessions.has(sid)) sessions.set(sid, new AbortController());
    return sessions.get(sid);
  }
  const environments = new Map(), nativeReasons = new Map();
  function report(sid, reason, code) {
    if (!native.offscreen) nativeReasons.set(sid,reason); // On a server, nobody has to try again by hand.
    console.warn(`[native-browser] ${reason}${code ? ': '+code : ''}`); emit(sid);
  }
  function release(env) {
    if (environments.get(env.key) !== env) return;
    environments.delete(env.key); env.origins.clear(); env.proxy?.close(); env.exited(); requests.gone(env);
  }
  const native = connectNative(event => {
    if (event.event === 'directoryTicket') {
      if (event.tab !== '' || event.epoch !== 0 || event.sessionId !== undefined) return;
      revokeDirectory();
      const ticket = event.params.ticket;
      if (typeof ticket === 'string' && /^[a-f0-9]{64}$/.test(ticket))
        directory = {ticket,life:new AbortController()};
      nextTicket.abort(); nextTicket = new AbortController();
      return;
    }
    if (event.event === 'environmentExited') {
      const env = environments.get(event.params.projectKey);
      if (env?.first === event.tab && env.proxy?.port === event.params.proxyPort) release(env);
      return;
    }
    if (event.event === 'mount' || event.event === 'disconnected') {
      const loss = event.event === 'disconnected';
      const { sid, ticket, paneId } = event.params || {};
      if (!loss && (event.tab !== '' || event.epoch !== 0)) return;
      const key = paneId || 'default';
      const changed = new Set();
      for (const [id,p] of panes) {
        if (loss || (!paneId && !sid) || id === key || p.sid === sid) {
          changed.add(p.sid); recoveries.get(p.sid)?.abort(); p.life.abort(); panes.delete(id);
        }
      }
      if (loss) {
        revokeDirectory(); pairLife.abort(); pairLife = new AbortController();
        for (const env of environments.values()) release(env);
        for (const t of bindings.values()) changed.add(t.sid);
        if (!native.offscreen) for (const sid of changed) nativeReasons.set(sid,'disconnected');
        for (const t of bindings.values()) lose(t);
      } else if (/^[a-zA-Z0-9_-]{1,128}$/.test(sid) && typeof ticket === 'string' && /^[a-f0-9]{64}$/.test(ticket)) {
        panes.set(key,{sid,ticket,life:new AbortController()});
      }
      for (const sid of changed) emit(sid);
      return;
    }
    if (event.event === 'download') { if (event.tab === '' && event.epoch === 0) requests.follow(event.params); return; }
    const t = bindings.get(event.tab);
    if (t?.epoch !== event.epoch) return;
    if (t && event.event === 'paneVisibility') {
      t.visible = event.params.visible === true;
      if (!t.visible) t.surface.abort();
      else if (t.surface.signal.aborted) t.surface = new AbortController();
      return;
    }
    if (t && event.event === 'audioChanged') {
      if (typeof event.params.playing === 'boolean' && t.playing !== event.params.playing) {
        t.playing = event.params.playing; emit(t.sid);
      }
      return;
    }
    if (t && event.event === 'historyChanged') {
      const {canGoBack,canGoForward} = event.params;
      if (typeof canGoBack === 'boolean' && typeof canGoForward === 'boolean' &&
          (t.canGoBack !== canGoBack || t.canGoForward !== canGoForward)) {
        Object.assign(t,{canGoBack,canGoForward}); emit(t.sid);
      }
      return;
    }
    if (t && event.event === 'titleChanged') {
      if (typeof event.params.title === 'string') {
        const title = event.params.title.slice(0,512);
        if (t.title !== title) { t.title = title; emit(t.sid); }
      }
      return;
    }
    if (t && event.event === 'processWarning') {
      const kind = event.params.kind;
      if (Number.isInteger(kind) && kind >= 0 && kind <= 32 && !t.warnings.has(kind)) {
        t.warnings.add(kind); console.warn(`[native-browser] process-warning: ${kind}`);
      }
      return;
    }
    if (t && event.event === 'popupRequested') {
      if (tabs.get(t.sid) !== t || t.popupPending) return;
      t.popupPending = true;
      quiet(openPopup(t,event.params.url).finally(() => { t.popupPending = false; }));
      return;
    }
    if (t && requests.heard(t,event)) {
      // The page stays after all: what was allowed for the address of the file is for its own again.
      if (event.event === 'downloadRequested' && t.strict) quiet(permitNative(t,t.url,'top'));
      return;
    }
    if (t && event.event === 'failed') { report(t.sid,'host'); lose(t); return; }
    // The window of a connection closed itself, once done: the page that opened it is back.
    if (t && event.event === 'closed') {
      const [next] = tabs.get(t.sid) === t ? forSid(t.sid).filter(p => p !== t && p.ready).sort((a,b) => b.used - a.used) : [];
      quiet((next ? selectPage(next) : Promise.resolve()).finally(() => closePage(t)));
      return;
    }
    if (t && event.event === 'deniedNavigation') {
      t.blocked = 'Navigation blocked.';
      // The host cancelled it without discarding the document. Never replay a form or
      // a hidden redirect. A human can explicitly approve a fresh GET in a new tab.
      if (t.strict && tabs.get(t.sid) === t && t.control === 'user' && event.params.frame === false)
        quiet(recoverAddress(t,event.params.url));
      return;
    }
    if (event.event === 'shortcut') {
      if (t && paneFor(t.sid) && tabs.get(t.sid) === t && t.control === 'user' && t.visible !== false && ['new','close','address','reload','back','forward','nextTab','prevTab'].includes(event.params.action))
        emit(t.sid, { type: 'shortcut', binding: t.binding, epoch: t.epoch, action: event.params.action });
      return;
    }
    if (!t?.nativeEvent) { if (t) guardFailed(t); return; }
    t.nativeEvent(event).catch(error => guardFailed(t,error));
  });
  function guardFailed(t,error) { if (!t.dead) { report(t.sid,'guard',error?.nativeCode); quiet(closePage(t)); } }
  /** `viewer`: the other device this pane is lent to, by the interface of this PC. */
  async function mount(sid, ticket, viewer = null) {
    if (!native.connected || typeof ticket !== 'string' || !/^[0-9a-f]{64}$/.test(ticket)) throw new Error('Desktop browser is not paired.');
    const find = () => [...panes.values()].find(p => p.sid === sid && p.ticket === ticket && !p.accepted);
    for (let i = 0; i < 20 && native.connected && !find(); i++) await delay(50);
    const pane = find();
    if (!pane) throw new Error('Desktop browser mount expired.');
    nativeReasons.delete(sid); pane.accepted = true; pane.viewer = viewer; if (tabs.has(sid)) touch(tabs.get(sid)); emit(sid); await hand(sid); return state(sid);
  }
  async function hand(sid) {
    if (paneFor(sid) && waiting.delete(sid)) await quiet(api.setControl(sid,'user',undefined,true));
  }
  async function openPopup(t,raw) {
    const user = t.control === 'user', pane = paneFor(t.sid), generation = t.generation;
    if (user && !pane) return;
    const u = pageUrl(t,raw), signal = AbortSignal.any([t.life.signal,t.operationSignal,user && pane.life.signal].filter(Boolean));
    // The host cancelled the real window. Authorize its destination on the opener
    // before allocating a new controller; never navigate or close the opener on denial.
    await permitNative(t,u.href,null,signal);
    signal.throwIfAborted();
    if (tabs.get(t.sid) !== t || t.generation !== generation || (t.control === 'user') !== user) throw stale();
    await api.tabNew(t.sid,t.cwd,u.href,{user,opener:t,openerGeneration:generation,approvedOrigin:browserOrigin(u),signal});
  }
  async function recoverAddress(t, raw) {
    const u = browserUrl(raw); portCheck(u); const pane = paneFor(t.sid); if (!u.hostname || !pane || !native.connected) return;
    const life = new AbortController(); recoveries.get(t.sid)?.abort(); recoveries.set(t.sid, life);
    try {
      const choice = await ask?.({ sid: t.sid, cwd: t.cwd, host: u.host, fresh: true, signal: life.signal });
      if (!['once','always'].includes(choice) || life.signal.aborted || paneFor(t.sid) !== pane || !native.connected || tabs.get(t.sid) !== t || t.control !== 'user') return;
      if (choice === 'always' && rememberHost) await rememberHost(t.cwd, u.origin);
      await api.tabNew(t.sid,t.cwd,u.href,{user:true,opener:t,signal:life.signal});
    } finally { if (recoveries.get(t.sid) === life) recoveries.delete(t.sid); }
  }
  function nativeReason(sid) {
    if (nativeReasons.has(sid)) return nativeReasons.get(sid);
    if (!native.connected) return 'pairing';
    return paneFor(sid) ? null : 'mount';
  }
  function requireAccess(sid, ui = false) {
    const reason = ui ? nativeReason(sid) : nativeReasons.get(sid) || (!native.connected && 'pairing');
    if (reason) throw new Error(native.offscreen && !ui ? 'The browser of this server is starting. Try again in a few seconds.' : `Native desktop browser unavailable (${reason}). Open the browser pane and retry native pairing.`);
  }
  // On a server, a page is drawn even when nobody looks at it.
  const visible = sid => native.offscreen ? tabs.has(sid) : paneFor(sid) && tabs.get(sid)?.visible !== false;
  function paneError(sid,language) {
    hiddenActions.add(sid); emit(sid);
    return Object.assign(new Error(language === 'fr' ? 'Affichez le navigateur de cette conversation pour cette action.' : 'Show this conversation’s browser pane for this action.'),{code:'browser.paneRequired'});
  }
  function requireKeys(sid,language) { if (!visible(sid)) throw paneError(sid,language); }
  function state(sid) {
    const t = tabs.get(sid), saved = retained(sid);
    const current = t || saved.find(p => p.selected) || saved[0];
    return { agentOpenedAt:agentOpenedAt.get(sid) || 0, ...(waiting.has(sid) && {waiting:true}), hiddenAction:hiddenActions.has(sid), nativeOnly:true, nativeReason:nativeReason(sid), transport:'native', binding: t?.ready && paneFor(sid) ? t.binding : null, epoch: t?.ready && paneFor(sid) ? t.epoch : 0,
      tabs: [...forSid(sid).map(p => ({ id:p.id, url:p.url, title:p.title, canGoBack:!!p.canGoBack, canGoForward:!!p.canGoForward, loading:!p.ready || !!p.loading })), ...saved.map(({id,url,title,reason}) => ({id,url,title,loading:false,evicted:true,evictionReason:reason}))],
      afar:paneFor(sid)?.viewer || null, playing:forSid(sid).some(p => p.playing),
      ...(isFreeBrowser(sid) && {muted:forSid(sid).some(p => p.ready) && forSid(sid).every(p => p.muted)}),
      activeTab: current?.id ?? null, ownership:t?.control || 'agent', url:current?.url || '', missing:t?.missing || '', title:current?.title || '', control:t?.control || 'agent', busy:!!t?.busy,
      viewport: t?.viewport || viewport, refs: t?.refs || [], generation: t?.generation ?? generations.get(sid) ?? 0, lastAction: t?.lastAction || null,
      ...requests.state(sid,t), chooser: t?.chooser && t.control === 'user' && paneFor(sid)?.viewer ? { id:t.chooser.id, multiple:t.chooser.multiple, accept:t.chooser.accept } : null };
  }
  /** Asked for a file, the page of the user of this PC opens the window of Windows. The one of an agent,
      or shown on another device, waits for theirs. */
  function aimChooser(t) {
    const pane = paneFor(t.sid), here = t.control === 'user' && !!pane && !pane.viewer;
    if (!t.ready || t.dead || t.picksHere === here) return;
    t.picksHere = here; quiet(t.interceptFiles(!here));
  }
  function emit(sid, event = { type: 'state', ...state(sid) }) {
    if (tabs.has(sid)) aimChooser(tabs.get(sid));
    for (const cb of viewers.get(sid) || []) cb(event);
    if (event.type === 'state') notifyLive();
    if (event.type === 'state' && !finished && isFreeBrowser(sid)) freePages?.set(sid,event.tabs.map(p => ({...p,selected:p.id === event.activeTab})));
  }
  function liveSummary() {
    const rows = new Map();
    for (const t of bindings.values()) if (t.ready && !isFreeBrowser(t.sid)) {
      if (!rows.has(t.sid)) {
        const page = tabs.get(t.sid) || t;
        rows.set(t.sid,{sessionId:t.sid,cwd:t.cwd,tabCount:0,title:page.title,host:URL.parse(page.url)?.host || '',
          playing:false,muted:true,displayed:!!paneFor(t.sid)});
      }
      const row = rows.get(t.sid);
      row.tabCount++; row.playing ||= !!t.playing; row.muted &&= !!t.muted;
    }
    return [...rows.values()];
  }
  function notifyLive() {
    if (!directory?.send || liveScheduled) return;
    liveScheduled = true;
    queueMicrotask(() => { liveScheduled = false; publishLive(); });
  }
  function publishLive() {
    if (!directory?.send) return;
    const rows = liveSummary(), key = JSON.stringify(rows);
    if (directory.key !== key) { directory.key = key; directory.send(rows); }
  }
  function touch(t) { t.used = ++clock; t.at = Date.now(); }
  // Sixteen pages at most, as in the shell. Evict a whole hidden conversation; never interrupt
  // an operation, approval or human owner, nor an independent browser: only its window ends it.
  function makeRoom(sid) {
    if (bindings.size < 16) return;
    const live = new Set([...bindings.values()].map(t => t.sid).filter(id => !isFreeBrowser(id)));
    let victim, oldest = Infinity;
    for (const id of live) {
      const pages = forSid(id);
      if (id === sid || visible(id) || queues.has(id) || recoveries.has(id) ||
          pages.some(t => !t.ready || t.busy || t.gates.size || t.control === 'user')) continue;
      const used = Math.max(...pages.map(t => t.used));
      if (used < oldest) { oldest = used; victim = pages; }
    }
    if (!victim) throw new Error('Native browser is full. Close a tab or hide an idle conversation.');
    return retire(victim,'memory');
  }
  function remember({sid,cwd,id,url,title,ready},reason) {
    if (ready) evicted.set(id,{sid,cwd,id,url,title,reason,selected:tabs.get(sid)?.id === id});
  }
  function retire(pages,reason) {
    for (const t of pages) remember(t,reason);
    return Promise.all(pages.map(closePage));
  }
  // The memory of a server is for its agents: pages that nobody has used for an hour close, until someone reopens them.
  function rest() {
    for (const sid of new Set([...bindings.values()].map(t => t.sid))) {
      const pages = forSid(sid);
      if (paneFor(sid) || queues.has(sid) || pages.some(t => !t.ready || t.busy || t.gates.size)) for (const t of pages) t.at = Date.now();
      else if (pages.every(t => t.at < Date.now()-REST)) quiet(retire(pages,'memory'));
    }
  }
  const resting = native.offscreen && setInterval(rest,60000);
  if (resting) resting.unref();
  // The window of an independent browser survives its pages, and so does the panel of a server: keep their addresses.
  function lose(t) {
    if (native.offscreen || isFreeBrowser(t.sid)) remember(t,'restart');
    forget(t);
  }
  /** The last tab of an environment closes it, once its downloads are over. */
  function leave(t) {
    const env = t.environment;
    if (env && env.tabs.delete(t) && !env.tabs.size) {
      env.closing = true; env.origins.clear(); env.proxy?.set([]);
    }
  }
  function forget(t) {
    if (t.dead) return;
    if (!requests.loading(t)) leave(t);
    t.dead = true; t.life.abort(); onTabClosed(t.id);
    if (tabs.get(t.sid) === t) tabs.delete(t.sid);
    bindings.delete(t.binding); generations.set(t.sid, ++generation); emit(t.sid);
  }
  async function close(sid, keepPane = false) {
    agentOpenedAt.delete(sid); waiting.delete(sid); hiddenActions.delete(sid); projects.delete(sid); sessions.get(sid)?.abort(); sessions.delete(sid); recoveries.get(sid)?.abort();
    for (const [key,p] of panes) if (!keepPane && p.sid === sid) { p.life.abort(); panes.delete(key); }
    for (const t of retained(sid)) evicted.delete(t.id);
    nativeReasons.delete(sid); requests.clear(t => t.sid === sid);
    await Promise.all(forSid(sid).map(closePage)); generations.delete(sid); emit(sid);
  }
  async function closePage(t) {
    if (t.dead) return;
    forget(t);
    if (native.connected) await native.call('close', t.binding, t.epoch).catch(error => {
      // A stale binding is already gone. An unconfirmed close may leave a tab using shared grants.
      if (native.connected && error.nativeCode !== 'stale') native.reset();
    });
  }
  const internalPorts = () => [...new Set([...protectedPorts(), ...[...environments.values()].map(env => env.proxy?.port).filter(Boolean)])];
  function invalidate(t, url) {
    t.generation = ++generation; t.parents = null; t.ids.clear(); t.byRef.clear(); t.refs = []; t.lastAction = null; t.url = url;
    emit(t.sid);
  }
  function onEvent(t, method, e, frame) {
    if (t.dead) return;
    if (method === 'Page.frameNavigated' && !e.frame.parentId) {
      t.frame = e.frame.id;
      const raw = e.frame.url;
      const failed = raw === 'chrome-error://chromewebdata/';
      t.missing = failed && e.frame.unreachableUrl?.startsWith(LOCAL_FILES) ? e.frame.unreachableUrl.slice(0,8192) : '';
      if (failed) { requests.visited(t); invalidate(t, 'about:blank'); t.commit?.reject(t.missing ? unavailableFile() : new Error(t.blocked || 'Navigation failed.')); return; }
      try {
        const u = pageUrl(t,raw,t.announced), origin = browserOrigin(u);
        portCheck(u);
        if (t.strict && u.href !== 'about:blank' && origin !== t.origin && origin !== t.intent) throw new Error('Unapproved navigation.');
        t.origin = origin; t.intent = null; t.announced = false; t.loading = true; requests.visited(t); invalidate(t, raw + (e.frame.urlFragment || '')); t.loader = e.frame.loaderId; t.commit?.observed(t.url,t.loader);
      } catch { t.blocked = 'Navigation blocked: unsupported page.'; guardFailed(t); }
    } else if (method === 'Page.navigatedWithinDocument' && e.frameId === t.frame) {
      invalidate(t,e.url); t.commit?.observed(e.url,null,true);
    } else if (method === 'Page.frameStoppedLoading' && e.frameId === t.frame && t.loading) {
      t.loading = false; emit(t.sid);
    }
    else if (method === 'Page.fileChooserOpened') quiet(requests.opened(t,e,frame));
    else if (method === 'Page.javascriptDialogOpening') quiet(t.send('Page.handleJavaScriptDialog', { accept: false }));
  }
  function newTab(sid, cwd) {
    return { sid, cwd, id: randomBytes(16).toString('hex'), life:new AbortController(), surface:new AbortController(), warnings:new Set(), control: 'agent', url: 'about:blank', viewport,
      title: '', generation: ++generation, ids: new Map(), byRef: new Map(), refs: [], gates: new Set(), nextRef: () => `e${++serial}`,
      visit:new AbortController(), decided:new Map(), wanted:[], fetches:0, picksHere:false };
  }
  function portCheck(u) {
    if (u.protocol !== 'file:' && internalPorts().includes(Number(u.port || (u.protocol === 'https:' ? 443 : 80)))) throw new Error('Studio and debugging ports are protected.');
  }
  async function permitNative(t, url, scope, operationSignal = t.operationSignal) {
    operationSignal?.throwIfAborted();
    const u = browserUrl(url), origin = browserOrigin(u), host = u.host || origin;
    if (u.href === 'about:blank') return;
    if (u.hostname && !/^[a-z0-9.-]+$/.test(u.hostname) && !/^\[[0-9a-f:]+\]$/.test(u.hostname)) throw new Error('Unsupported browser hostname.');
    portCheck(u); if (!t.strict) return;
    const signal = operationSignal ? AbortSignal.any([t.life.signal, operationSignal]) : t.life.signal;
    const before = t.generation;
    if (origin !== t.origin && origin !== t.intent && t.typed !== origin && !t.environment.origins.has(origin) && !(await until(allowedHosts(t.cwd),signal)).includes(origin)) {
      signal.throwIfAborted();
      const choice = await until(ask?.({ sid: t.sid, cwd: t.cwd, host, signal }),signal);
      signal.throwIfAborted();
      if (before !== t.generation) throw stale();
      if (!['always', 'once'].includes(choice)) throw new Error(`Navigation blocked: ${host}.`);
      if (choice === 'always' && rememberHost) await until(rememberHost(t.cwd, origin),signal);
    }
    signal.throwIfAborted(); portCheck(u);
    if (before !== t.generation) throw stale();
    if (!scope) return;
    const grant = async () => {
      signal.throwIfAborted(); portCheck(u); if (before !== t.generation) throw stale();
      if (scope === 'top') t.intent = origin;
      for (const kind of scope === 'top' ? ['top', 'frame'] : [scope]) {
        // Frames of several origins live side by side, until the page goes elsewhere.
        const held = t.grants[kind], old = scope === 'top' ? [...held].filter(o => o !== origin) : [];
        if (held.has(origin) && !old.length) continue;
        try {
          for (const o of old) { held.delete(o); await t.call('policy/revoke',{origin:o,scope:kind},signal); }
          if (!held.has(origin)) await t.call('policy/grant',{origin,scope:kind},signal);
          signal.throwIfAborted(); held.add(origin);
        } catch (error) { quiet(closePage(t)); throw error; }
        signal.throwIfAborted(); t.environment.origins.add(origin); t.environment.proxy.set(t.environment.origins);
      }
    };
    const pending = (t.granting || Promise.resolve()).then(grant);
    t.granting = quiet(pending); await until(pending,signal);
  }
  async function init(sid, cwd, op, activate = true) {
    if (isArchived(sid)) throw new Error('Unarchive this conversation to open its browser.');
    const room = makeRoom(sid);
    const existing = forSid(sid);
    const free = isFreeBrowser(sid);
    const t = newTab(sid, cwd); t.strict = strict && !free; t.setup = op;
    t.muted = existing.length > 0 && existing.every(p => p.muted);
    t.binding = t.id; t.epoch = ++epoch; t.grants = {top:new Set(),frame:new Set()};
    t.call = async (name, payload, signal = t.setup?.signal) => {
      if (t.dead) throw stale(); signal?.throwIfAborted();
      if (signal && (t.setup || t.operation)) (t.setup || t.operation).phase = payload?.method || name;
      return until(native.call(name,t.binding,t.epoch,payload,signal),signal);
    };
    t.send = async (method, params = {}, signal = t.operationSignal) => {
      signal?.throwIfAborted();
      if (t.agentAction && t.control !== 'agent' && (/^Input\./.test(method) || /^(DOM\.(focus|scrollIntoViewIfNeeded)|Page\.(navigate|reload))/.test(method))) return Promise.reject(stale());
      return t.call('cdp', { method, params },signal);
    };
    let phase='proxy';
    bindings.set(t.binding, t);
    try {
      if (room) { await until(room,op.signal); t.life.signal.throwIfAborted(); }
      const projectKey = free ? FREE_PROFILE : createHash('sha256').update(cwdKey(cwd)).digest('hex');
      let env = environments.get(projectKey);
      if (env?.closing) {
        // Never transfer a fresh grant to the previous browser's pending jobs.
        await until(Promise.race([env.closed, delay(5000, undefined, { ref: false })]),op.signal);
        t.life.signal.throwIfAborted(); env = environments.get(projectKey);
        if (env?.closing) throw stale();
      }
      if (!env) {
        env = { key: projectKey, first: t.binding, tabs: new Set(), origins: new Set() };
        env.closed = new Promise(ok => { env.exited = ok; });
        environments.set(projectKey, env);
        env.ready = createEgress(internalPorts).then(proxy => {
          if (environments.get(projectKey) !== env) { proxy.close(); throw stale(); }
          env.proxy = proxy; return proxy;
        });
      }
      t.environment = env; env.tabs.add(t);
      const proxy = await until(env.ready.catch(error => { release(env); throw error; }),op.signal);
      if (t.dead) { if (!env.opened && !env.tabs.size) release(env); throw stale(); }
      phase='open'; env.dispatched = true;
      const result = await t.call('open', { sid, projectKey, proxyPort: proxy.port, askBeforeNewDomain:t.strict, protectedPorts:protectedPorts(), ...(native.offscreen && {popup:op.popup}) }).catch(error => {
        // A timed-out open can still create an environment. Reserve its deny-only proxy until exit/peer loss.
        if (!op.signal.aborted && error.nativeCode !== 'timeout' && !env.opened && env.tabs.size <= 1) release(env); throw error;
      });
      env.opened = true; phase='binding';
      if (result?.binding !== t.binding || result.proxyPort !== proxy.port || result.projectKey !== projectKey) throw new Error('Native browser binding mismatch.');
      if (t.muted) await t.call('mute',{muted:true}); // Before any activation or navigation.
      phase='guard';
      await guardNativeTab(t, {
        request: (e, top) => {
          const u = pageUrl(t, e.request.url, t.intent === LOCAL_FILES);
          // What a page is made of comes from the origins of its tab. The user is only asked where to go.
          if (e.resourceType !== 'Document' && ![t.grants.top,t.grants.frame].some(held => held.has(browserOrigin(u)))) throw new Error('Resource blocked.');
          // The host already refused where the user was going, and asks them for a new tab: this page stays.
          if (top && t.control === 'user' && !t.commit && e.responseStatusCode == null && !t.grants.top.has(browserOrigin(u))) throw new Error('Navigation blocked.');
          return permitNative(t, u.href, e.resourceType === 'Document' ? (top ? 'top' : 'frame') : null);
        },
        onEvent: (...event) => onEvent(t, ...event), fail: () => guardFailed(t) });
      await t.call('sub',{method:'Page.frameStoppedLoading'});
      t.life.signal.throwIfAborted();
      if (!t.strict) proxy.set([], { unrestricted:true });
      phase='activate'; t.ready = true; if (activate) await selectPage(t,op.signal); delete t.setup; nativeReasons.delete(sid); return t;
    } catch (error) {
      if (!t.dead) {
        if (!op.signal.aborted && !commandLocal(error)) report(sid,phase,error.nativeCode);
        if (phase === 'proxy' && t.environment?.tabs.size === 1 && !t.environment.dispatched) release(t.environment);
        if (phase === 'open' && error.nativeCode === 'limit') forget(t); // Admission refused; no controller to close.
        else quiet(closePage(t));
      }
      throw error;
    }
  }
  async function selectPage(t,signal) {
    if (!t?.ready || t.dead) throw stale();
    const old = tabs.get(t.sid);
    if (old === t) return;
    if (old?.changingOwner) throw stale();
    await t.call('activate',{},signal);
    if (t.dead) throw stale();
    tabs.set(t.sid,t); t.control = old?.control || 'agent';
    if (isFreeBrowser(t.sid) && t.control !== 'user') { await t.call('inputOwner',{owner:'human'},signal); t.control = 'user'; }
    if (old) { old.control = 'agent'; touch(old); }
    // Refs belong to a page activation. Never route a stale active-tab click to a different document.
    invalidate(t,t.url); touch(t); emit(t.sid);
  }
  // The root commit is authoritative, not the end of the network load. Subscribe
  // before sending: the commit can arrive before the private command reply.
  // True: the address was the one of a file to download, and the page stays.
  async function navigation(t,method,params,expected,signal = t.operationSignal) {
    // The host opens no other file for a page of the web, whatever it asks.
    if (expected.startsWith(LOCAL_FILES)) { await t.call('policy/file',{url:expected},signal); t.announced = true; }
    const commit = Promise.withResolvers(), dispatched = new AbortController();
    const initial = t.loader, {fetches} = t, commandSignal = AbortSignal.any([signal,dispatched.signal]);
    let last, accepted;
    t.commit = {reject:commit.reject,observed(url,loader,sameDocument) {
      last = loader;
      if ((url === expected && (sameDocument || !initial || loader !== initial)) || (loader && accepted === loader)) commit.resolve();
    }};
    try {
      t.send(method,params,commandSignal).then(res => {
        if (res.isDownload) return commit.resolve(true);
        if (/ERR_(?:FILE|ACCESS)_/.test(res.errorText)) throw unavailableFile();
        if (res.errorText) throw new Error(t.blocked || `Navigation failed: ${res.errorText}.`);
        accepted = res.loaderId;
        if (accepted && accepted === last) commit.resolve();
      }).catch(commit.reject);
      const file = await until(commit.promise,signal);
      // The download itself is asked for right after: its tab has to be there.
      for (let i = 0; file && i < 100 && t.fetches === fetches; i++) await delay(50,undefined,{signal});
      return file;
    } catch (error) {
      if (signal.aborted) t.unresponsive = true; // Never attribute this late commit to a subsequent GET.
      throw error;
    } finally { t.commit = null; dispatched.abort(); }
  }
  async function go(t,url) {
    if (t.operation) t.operation.phase='approval';
    await permitNative(t,url,'top');
    const href = browserUrl(url).href;
    return navigation(t,'Page.navigate',{url:href},href);
  }
  function enqueue(sid, work) {
    const result = (queues.get(sid) || Promise.resolve()).then(work);
    const tail = quiet(result); queues.set(sid, tail);
    tail.then(() => { if (queues.get(sid) === tail) queues.delete(sid); }); return result;
  }
  async function run(sid, tool, opts, work) {
    const {user,watching,cwd,visual} = opts, ui = user || watching, free = isFreeBrowser(sid);
    if (free && !user) throw Object.assign(new Error('This browser belongs to the user.'),{status:403});
    const pane = (ui || visual && !native.offscreen) && paneFor(sid), controller = new AbortController();
    const surface = visual && tabs.get(sid)?.surface.signal;
    const signal = AbortSignal.any([controller.signal,session(sid).signal,pairLife.signal,opts.signal,pane?.life?.signal,surface].filter(Boolean));
    const started = Date.now(), op = {signal,phase:'queue',popup:!!opts.opener};
    const timer = setTimeout(() => controller.abort(new DOMException('Browser operation timed out.','TimeoutError')),browserToolDeadline(tool)-200);
    if (cwd) projects.set(sid,cwdKey(cwd));
    function check() {
      signal.throwIfAborted(); if (finished) throw stale(); requireAccess(sid,ui);
      if (visual) requireKeys(sid,opts.language);
      if (!ui && tabs.get(sid)?.control === 'user') throw Object.assign(new Error('Return browser control to the agent.'),{code:'browser.userHasControl'});
    }
    try {
      if (visual) { requireAccess(sid,ui); requireKeys(sid,opts.language); }
      check();
      return await until(enqueue(sid,async () => {
        check(); let t = tabs.get(sid);
        if (opts.opener && (t !== opts.opener || (t.control === 'user') !== !!user ||
            (opts.openerGeneration !== undefined && t.generation !== opts.openerGeneration))) throw stale();
        if (opts.reopen && evicted.get(opts.reopen.id) !== opts.reopen) throw stale();
        if (!t && retained(sid).length && !opts.newTab) throw new Error('Tab closed to free memory. Reopen it explicitly.');
        if ((!t || opts.newTab) && (cwd || free)) { op.phase='settings'; await until(loadPolicy(),signal); check(); op.phase='proxy'; t = await init(sid,cwd,op); }
        if (!t && opts.selectId) { const other = bindings.get(opts.selectId); if (other?.sid !== sid) throw stale(); return selectPage(other,signal); }
        if (opts.tabId !== undefined && t?.id !== opts.tabId) throw stale();
        if (!t?.ready) throw new Error('Open a browser page first; take a new snapshot for valid refs.');
        check(); t.busy = true; t.agentAction = !ui; t.operation = op;
        t.operationSignal = opts.closing ? signal : AbortSignal.any([signal,t.life.signal]);
        // Open intent belongs to this conversation, not to whichever pane is mounted.
        if (!ui && !opts.opener && (tool === 'open' || tool === 'tab_new'))
          agentOpenedAt.set(sid, Math.max(Date.now(), (agentOpenedAt.get(sid) || 0) + 1));
        t.blocked = null; emit(sid); touch(t);
        try {
          if (['click','upload','pick'].includes(tool)) {
            const {cssVisualViewport:v} = await t.send('Page.getLayoutMetrics');
            if (v.clientWidth > 0 && v.clientHeight > 0) t.viewport = {w:v.clientWidth,h:v.clientHeight};
          }
          const gen = t.generation, result = await work(t,op);
          if (['click','type','press','upload'].includes(tool)) {
            op.phase='settle'; await delay(180,undefined,{signal:t.operationSignal});
            if (t.gates.size) { await until(Promise.all(t.gates),t.operationSignal); await delay(100,undefined,{signal:t.operationSignal}); }
            if (t.blocked) throw new Error(t.blocked);
          }
          signal.throwIfAborted();
          if (!opts.closing && !result?.recreated) t.life.signal.throwIfAborted();
          if (visual) hiddenActions.delete(sid);
          const current = result?.recreated ? tabs.get(sid) : t, told = !ui && !opts.opener && current.refused;
          if (told) current.refused = false;
          if (tool==='pick' || tool==='describe-picked') {
            if (gen!==current.generation || tabs.get(sid)!==t) throw stale();
            return result; // No raw page URL, title or AX field values in a pick result.
          }
          return {...result,url:current.url,title:current.title,loading:!!current.loading,navigated:gen !== current.generation,
            ...(current.question && {waitsForUser:current.question.kinds}), ...(current.chooser && {fileField:'open'}),
            ...(told && {download:'Refused: only the user can download in this browser.'})};
        } catch (error) {
          if (browserOperationErrorKey(error) === 'browser.operationTimeout') t.unresponsive = true;
          throw error;
        } finally { t.busy = false; t.agentAction = false; t.operation = t.operationSignal = t.typed = null; touch(t); emit(sid); }
      }),signal);
    } catch (error) {
      const key = browserOperationErrorKey(error) || (signal.aborted && 'browser.operationCancelled');
      if (key === 'browser.operationTimeout' || key === 'browser.operationCancelled') console.warn(`[native-browser] tool-timeout browser_${tool} ${Date.now()-started} ${op.phase}`);
      if (error?.nativeCode === 'hidden' || (visual && (surface?.aborted || pane?.life.signal.aborted) && !opts.signal?.aborted)) throw paneError(sid,opts.language);
      throw error;
    } finally { clearTimeout(timer); }
  }
  // Only an explicit GET or reload may replace an unresponsive document. Do not
  // replay input/history entries. Keep the old page selected until a guarded
  // replacement commits; a late reply cannot activate the abandoned binding.
  async function replace(t,url,op) {
    const next = await init(t.sid,t.cwd,op,false);
    next.operation = op; next.operationSignal = op.signal;
    try {
      next.typed = t.typed; await go(next,url);
      op.signal.throwIfAborted(); if (tabs.get(t.sid) !== t || t.agentAction && t.control !== 'agent') throw stale();
      await selectPage(next,op.signal); quiet(closePage(t)); return {recreated:true};
    } catch (error) { quiet(closePage(next)); throw error; }
    finally { next.operationSignal = next.operation = next.typed = null; }
  }
  async function clickElement(t,ref) {
    const { id, box, name } = await element(t, ref);
    const gen = t.generation, { node } = await t.send('DOM.describeNode', { backendNodeId: id });
    let href = null;
    if (node.localName === 'a') {
      const attr = new Map(); for (let i=0; i<node.attributes.length; i+=2) attr.set(node.attributes[i],node.attributes[i+1]);
      href = attr.get('href') ?? null;
      if (attr.has('href') && !attr.has('download') && (!attr.get('target') || attr.get('target') === '_self')) {
        await permitNative(t, pageUrl(t, new URL(attr.get('href'), t.url).href).href, 'top');
        if (t.generation !== gen) throw stale();
      }
    }
    t.lastAction = { kind: 'click', ref, box }; emit(t.sid);
    if (!visible(t.sid)) await clickHidden(t,id,gen,href,()=>!visible(t.sid) && tabs.get(t.sid)===t);
    else await clickPoint(t, box.x + box.w / 2, box.y + box.h / 2);
    return { ref, name };
  }
  const shown = sid => { requireAccess(sid,true); const t = tabs.get(sid); if (!t?.ready) throw moved(); return t; };
  function list(sid) { requireAccess(sid); const { tabs, activeTab } = state(sid); return { tabs, activeTab }; }
  const api = {
    list,
    async tabNew(sid,cwd,url,opts={}) {
      const u = browserUrl(normalizeBrowserAddress(url ?? 'about:blank')), before = tabs.get(sid);
      const {download} = await run(sid,'tab_new',{...opts,cwd,newTab:true},async (t,op) => {
        if (u.href === 'about:blank') return;
        if (opts.user || opts.approvedOrigin === browserOrigin(u)) t.typed = browserOrigin(u);
        // Opened for a file only, it leaves its place to the tab before.
        if (await go(t,u.href) && before && !before.dead) {
          before.refused ||= t.refused; await selectPage(before,op.signal); quiet(closePage(t)); return {recreated:true};
        }
      });
      return {...list(sid), ...(download && {download})};
    },
    /** A page for the user, opened by a command on a server. The agent has it back as soon as it needs it. */
    async show(sid,cwd,url,opts) {
      if (tabs.get(sid)?.control === 'user') await api.setControl(sid,'agent'); // They may be in another one.
      await api.tabNew(sid,cwd,url,opts);
      waiting.add(sid); await hand(sid);
    },
    async tabReopen(sid,id) {
      requireAccess(sid,true);
      const saved = evicted.get(id);
      if (!saved || saved.sid !== sid) throw stale();
      await run(sid,'tab_new',{user:true,cwd:saved.cwd,newTab:true,reopen:saved},async t => {
        const u = browserUrl(saved.url);
        if (u.href !== 'about:blank') await go(t,u.href);
      });
      evicted.delete(id); emit(sid); return list(sid);
    },
    async tabSelect(sid,id,opts={}) {
      if (!tabs.has(sid)) {
        requireAccess(sid,opts.user);
        if (evicted.get(id)?.sid === sid) {
          for (const p of retained(sid)) p.selected = p.id === id;
          emit(sid); return list(sid);
        }
      }
      await run(sid,'tab_select',{...opts,selectId:id},async(t,op)=>{ await selectPage(forSid(sid).find(t=>t.id===id),op.signal); }); return list(sid);
    },
    async tabClose(sid,id,opts={}) {
      requireAccess(sid,opts.user);
      if (evicted.get(id)?.sid === sid) { evicted.delete(id); emit(sid); return list(sid); }
      await run(sid,'tab_close',{...opts,closing:true},async (active,op)=>{
        const t=forSid(sid).find(p=>p.id===id); if (!t) throw stale();
        const next=forSid(sid).find(p=>p!==t && p.ready); if (t===active && next) await selectPage(next,op.signal);
        await until(closePage(t),op.signal);
      }); return list(sid);
    },
    state, close, emit, mount, report,
    /** Only the interface of this PC can lend a pane, and send the images of a page elsewhere. */
    async afar(action, sid, ask) {
      const failed = (status,key) => Object.assign(new Error(key),{status,key});
      const away = () => native.connected || native.silent ? failed(504,'browser.appSilent') : failed(503,'browser.appClosed');
      if (!native.connected) throw away();
      let result;
      try { result = await native.call('interface','0'.repeat(32),1,{action,sid,...ask},AbortSignal.timeout(12000)); }
      catch { throw away(); }
      if (result?.stale) throw failed(409,'browser.afarOver');
      return result;
    },
    async watchLive(ticket, send, revoked) {
      // Rust sends the offer privately before returning to the main view. The HTTP
      // request can race the pipe reader; wait once, never poll or cache credentials.
      if (native.connected && typeof ticket === 'string' && /^[a-f0-9]{64}$/.test(ticket) && directory?.ticket !== ticket)
        await delay(1000,undefined,{signal:nextTicket.signal,ref:false}).catch(() => {});
      if (!native.connected || !directory || directory.ticket !== ticket || directory.send)
        throw Object.assign(new Error('Desktop browser directory expired.'),{status:403});
      const grant = directory;
      grant.send = send; grant.revoked = revoked; publishLive();
      return () => { if (directory === grant) revokeDirectory(); };
    },
    directorySignal(ticket) {
      if (!native.connected || !directory?.send || directory.ticket !== ticket)
        throw Object.assign(new Error('Desktop browser directory expired.'),{status:403});
      return directory.life.signal;
    },
    async muteLive(sid, muted, directorySignal) {
      if (!forSid(sid).some(t => t.ready)) throw stale();
      const signal = AbortSignal.any([directorySignal,session(sid).signal]);
      await until(enqueue(sid, async () => {
        signal.throwIfAborted();
        const pages = forSid(sid).filter(t => t.ready);
        if (!pages.length) throw stale();
        // Finish the batch before another tab can be admitted to this conversation.
        const results = await Promise.allSettled(pages.map(async t => {
          await t.call('mute',{muted},signal); t.muted = muted;
        }));
        notifyLive();
        const failure = results.find(r => r.status === 'rejected');
        if (failure) throw failure.reason;
      }),signal);
    },
    /** The window that shows a browser: an independent one answers to nothing else, nor do the questions of a page. */
    heldBy(sid, ticket) {
      const pane = paneFor(sid);
      if (!pane || typeof ticket !== 'string' || pane.ticket !== ticket) throw Object.assign(new Error('This browser belongs to its window.'),{status:403});
      return pane.life.signal;
    },
    async closeLive(sid) {
      if (!forSid(sid).some(t => t.ready)) throw stale();
      await close(sid,true); // Close pages, not this conversation's display ticket.
    },
    async setAskBeforeNewDomain(value) {
      if (typeof value !== 'boolean') throw new Error('Invalid browser preference.');
      if (strict === value) return;
      strict = value; pairLife.abort(); pairLife = new AbortController();
      for (const env of environments.values()) if (env.key !== FREE_PROFILE) { env.origins.clear(); env.proxy?.set([]); }
      for (const c of recoveries.values()) c.abort();
      requests.clear(t => !isFreeBrowser(t.sid)); // Nothing may keep the old environments open.
      await retire([...bindings.values()].filter(t => !isFreeBrowser(t.sid)),'policy');
    },
    async retryPair() {
      if (!native.connected && !await native.retry()) throw new Error('Desktop browser is not paired.');
    },
    async closeProject(cwd) {
      const key = cwdKey(cwd);
      await Promise.all([...projects].filter(([,project]) => project === key).map(([sid]) => close(sid)));
    },
    async overlay(sid, body) {
      requireAccess(sid,true);
      const t = tabs.get(sid);
      if (!t?.ready || !t.binding || body.binding !== t.binding || body.epoch !== t.epoch || body.generation !== t.generation) throw stale();
      const { updateNativeOverlay } = await import('./browser-native-overlay.mjs');
      await updateNativeOverlay(t, { generation: body.generation, refs: body.refs === true, hit: typeof body.hit === 'string' ? body.hit : null });
      return {};
    },
    open(sid, cwd, url, opts = {}) {
      const u = browserUrl(normalizeBrowserAddress(url));
      return run(sid,'open',{...opts,cwd},async (t,op) => {
        if (opts.user) t.typed = browserOrigin(u);
        // Probe the old document before dispatching a GET. A wedged probe can
        // be cancelled safely; blindly replaying a submitted GET cannot.
        if (!t.unresponsive && t.url !== 'about:blank') {
          const stalled = AbortSignal.timeout(1000);
          try { await t.send('Page.getLayoutMetrics',{},AbortSignal.any([t.operationSignal,stalled])); }
          catch (error) { t.operationSignal.throwIfAborted(); if (!stalled.aborted) throw error; t.unresponsive = true; }
        }
        if (t.unresponsive) return replace(t,u.href,op);
        await go(t,u.href);
      });
    },
    snapshot: (sid, opts = {}) => run(sid,'snapshot',opts, async t => {
      // A late document commit may split the two read-only CDP samples. Retry only the read, never input.
      const before = t.generation;
      return inspectPage(t).catch(error => {
        if (t.dead || t.operationSignal?.aborted || t.generation === before) throw error;
        return inspectPage(t);
      });
    }),
    screenshot: (sid, opts = {}) => run(sid,'screenshot',{...opts,visual:true},async t => {
      return { ...await t.call('capture',{},t.operationSignal), mimeType:'image/png' };
    }),
    click: (sid, ref, opts = {}) => run(sid,'click',opts,t => clickElement(t,ref)),
    /** An agent gives files of its project to a field: `ref`, what `ref` opens, or what its last click opened. */
    upload: (sid, files, { ref, folder, ...opts }) => run(sid,'upload',opts, async t => {
      const paths = await projectFiles(files,folder);
      let field = t.chooser;
      if (ref) { const { id:node } = await element(t,ref); field = await fieldOf(t,{node}) ? {node} : await openedField(t,() => clickElement(t,ref)); }
      const read = field && await fieldOf(t,field);
      if (!read) throw new Error('No file field is open. Give the ref of the field, or of the button that opens it.');
      if (paths.length > 1 && !('multiple' in read)) throw new Error('This field takes a single file.');
      await fill(t,field,paths); t.chooser = null;
      return { files:paths.length };
    }),
    /** What the user decides for the page in front. */
    site: { answer(sid,id,choice) { if (!requests.answer(shown(sid),id,choice)) throw moved(); },
      choices: async sid => requests.choices(shown(sid)),
      forget: async (sid,kind) => requests.forget(shown(sid),bindings.values(),kind) },
    /** The field that waits for files of another device, and these files. */
    chooser(sid,id) { const t = shown(sid); if (t.chooser?.id !== id) throw moved(); return { tab:t.id, multiple:t.chooser.multiple }; },
    async choose(sid,id,files) {
      const t = shown(sid), {chooser} = t; if (chooser?.id !== id) throw moved();
      t.chooser = null; emit(sid); if (files.length) await fill(t,chooser,files);
    },
    downloaded: requests.downloaded, dismissDownload: requests.dismiss,
    type: (sid, ref, text, { submit = false, ...opts } = {}) => run(sid,'type',{...opts,visual:submit},async t => {
      if (submit) requireKeys(sid,opts.language);
      const { id, box, name } = await element(t, ref);
      await t.send('DOM.focus', { backendNodeId: id });
      if (submit) requireKeys(sid,opts.language);
      if (typeof text !== 'string' || text.length > 16000) throw new Error('Invalid text (maximum 16000 characters).');
      await t.send('Input.insertText', {text});
      t.lastAction = { kind: 'type', ref, box };
      if (submit) { requireKeys(sid,opts.language); await keypress(t, 'Enter'); }
      return { ref, name };
    }),
    press: (sid, key, opts = {}) => run(sid,'press',{...opts,visual:true},t => { requireKeys(sid,opts.language); return keypress(t,key); }),
    navigate: (sid, action, opts = {}) => run(sid,'navigate',opts,async (t,op) => {
      if (action === 'reload') {
        const url = t.url;
        if (!t.unresponsive) {
          await permitNative(t,url,'top');
          const stalled = AbortSignal.timeout(2500);
          try { await navigation(t,'Page.reload',{ignoreCache:true},url,AbortSignal.any([t.operationSignal,stalled])); return; }
          catch (error) { t.operationSignal.throwIfAborted(); if (!stalled.aborted) throw error; }
        }
        return replace(t,url,op);
      }
      if (!['back', 'forward'].includes(action)) throw new Error('Unknown browser action.');
      if (opts.user && (t.control !== 'user' || t.changingOwner)) throw stale();
      const { entries, currentIndex } = await t.send('Page.getNavigationHistory');
      const entry = entries[currentIndex + (action === 'back' ? -1 : 1)];
      if (!entry) throw new Error('No history entry in that direction.');
      await permitNative(t, entry.url, 'top');
      if (opts.user && (t.control !== 'user' || t.changingOwner)) throw stale();
      await navigation(t,'Page.navigateToHistoryEntry',{entryId:entry.id},entry.url);
    }),
    pickAt: (sid, x, y, tabId) => run(sid,'pick',{watching:true,tabId}, async t => {
      const { refs } = await inspectPage(t);
      if (![x, y].every(Number.isFinite) || x < 0 || y < 0 || x >= t.viewport.w || y >= t.viewport.h) throw new Error('Pointer is outside the page.');
      const point = await nodeAtPoint(t,x,y);
      let hit;
      for (let id = point; id && !hit; id = t.parents?.get(id)) hit = refs.find(r => t.ids.get(id) === r.ref);
      if (!hit) throw new Error('No interactive element at this point.');
      return {ref:hit.ref,role:hit.role,box:hit.box,generation:t.generation,url:pickedUrl(t.url)};
    }),
    describePicked: (sid,{tabId,generation,ref,ticket}) => run(sid,'describe-picked',{watching:true,tabId},async t=>{
      const current=()=>tabs.get(sid)===t && !t.dead && t.id===tabId && generation===t.generation;
      if (!current() || typeof ref!=='string' || !/^e[1-9]\d{0,14}$/.test(ref)) throw stale();
      const hit=t.refs.find(item=>item.ref===ref); if (!hit) throw stale();
      const surface=t.surface.signal;
      return describePicked(t,hit,current,()=>!surface.aborted && visible(sid) && paneFor(sid).ticket===ticket);
    }),
    /** Lent by the use of its window, not taken with the button: the agent that needs the page gets it back. */
    lent: sid => lent.has(sid) && tabs.get(sid)?.control === 'user',
    setControl(sid, control, tabId, borrow = false) {
      requireAccess(sid,control === 'user');
      if (!['user', 'agent'].includes(control)) throw new Error('Invalid browser control.');
      const t = tabs.get(sid); if (!t || tabId !== undefined && t.id !== tabId) throw stale();
      if (!t.ready || control === 'user' && !paneFor(sid) || t.changingOwner) throw stale();
      const previous = t.control;
      if (previous !== control) t.chooser = null; // It was opened for the other one.
      t.changingOwner = true; t.control = 'user'; // Stop agent input before enabling physical input; never resume before shell ack.
      return t.call('inputOwner', { owner: control === 'user' ? 'human' : 'agent' }).then(() => {
        if (t.dead) throw stale(); t.control = control; lent[borrow ? 'add' : 'delete'](sid); touch(t); emit(sid); return state(sid);
      }).catch(async error => {
        if (!t.dead) {
          // A denied/stale command did not enable input. On an uncertain reply,
          // explicitly revoke physical input; never resume agent input ahead of its ack.
          if (['denied','stale','limit'].includes(error.nativeCode)) t.control = previous;
          else try { await t.call('inputOwner',{owner:'agent'}); t.control = 'agent'; }
          catch { if (!t.dead) { report(sid,'host'); await closePage(t); } }
          emit(sid);
        }
        throw error;
      }).finally(() => { t.changingOwner = false; });
    },
    subscribe(sid, cb) {
      const list = viewers.get(sid) || new Set(); list.add(cb); viewers.set(sid, list);
      cb({ type: 'state', ...state(sid) });
      return () => { list.delete(cb); if (!list.size) viewers.delete(sid); };
    },
    async shutdown() { finished = true; clearInterval(resting); revokeDirectory(); await Promise.all([...sessions.keys()].map(sid => close(sid))); native.close(); for (const env of environments.values()) release(env); viewers.clear(); },
  };
  return api;
}
