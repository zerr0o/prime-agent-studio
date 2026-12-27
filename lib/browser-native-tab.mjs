// WebView2 has one root and forwards flattened CDP events for its own children.
// A child which cannot be held and guarded must never be resumed.
const events = ['Target.attachedToTarget', 'Target.detachedFromTarget', 'Fetch.requestPaused', 'Inspector.targetCrashed',
  'Inspector.detached', 'Page.frameNavigated', 'Page.navigatedWithinDocument', 'Page.javascriptDialogOpening', 'Page.fileChooserOpened'];
const childTypes = new Set(['iframe', 'worker']);
const ordinary = /^(?:Page|Target)\./;

export async function guardNativeTab(t, { request, onEvent, fail }) {
  const sessions = new Map(), starting = new Set(), warnings = new Set();
  function ignored(reason) {
    if (!warnings.has(reason)) { warnings.add(reason); console.warn(`[native-browser] child: ${reason}`); }
  }
  const cdp = (method, params = {}, sessionId) => t.call('cdp', { method, params, ...(sessionId ? { sessionId } : {}) });
  // A frame of another site asks for its files by itself. In ordinary mode, it is only followed for that, and never held.
  const follow = (autoAttach, sessionId) => cdp('Target.setAutoAttach', { autoAttach, waitForDebuggerOnStart: false, flatten: true,
    ...(autoAttach && { filter: [{ type: 'iframe' }] }) }, sessionId); // Chromium takes no filter to stop.
  /** Followed again, a frame has another session. */
  t.sessionOf = (frame) => [...sessions].find(([, one]) => one.frame === frame)?.[0];
  /** The page says that it wants a file, instead of opening the window of Windows. */
  t.interceptFiles = (enabled) => {
    t.asksFiles = enabled;
    // All sent at once: the click that opens the window may come right after.
    const tell = (id) => cdp('Page.setInterceptFileChooserDialog', { enabled }, id);
    return Promise.all([tell(), ...(t.strict ? [...sessions.keys()].map((id) => tell(id).catch(() => {})) : [follow(enabled)])]);
  };
  async function asks(sessionId) {
    await cdp('Page.enable', {}, sessionId);
    await cdp('Page.setInterceptFileChooserDialog', { enabled: t.asksFiles }, sessionId);
  }
  // No list of addresses here: while a navigation is held, Chromium keeps such a command until its
  // end, and never answers. The proxy refuses the origins that nobody allowed, this holds the requests.
  async function guards(sessionId) {
    const send = (method, params) => cdp(method, params, sessionId);
    await send('Network.enable');
    await send('Network.setCacheDisabled', { cacheDisabled: true });
    await send('Network.setBypassServiceWorker', { bypass: true });
    await send('Fetch.enable', { patterns: ['Request', 'Response'].map(requestStage => ({ urlPattern: '*', requestStage })) });
    await send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true,
      filter: [{ type: 'browser', exclude: true }, { type: 'tab', exclude: true }, {}] });
  }
  t.nativeEvent = async ({ event, sessionId, params }) => {
    if (t.dead || (!t.strict && !ordinary.test(event))) return;
    if (sessionId && !sessions.has(sessionId)) return ignored('stale-session');
    if (event === 'Target.attachedToTarget') {
      const id = params.sessionId, type = params.targetInfo?.type;
      if (!id || sessions.size >= 24 || sessions.has(id) || !childTypes.has(type) || !params.waitingForDebugger === t.strict) return ignored('unsupported');
      sessions.set(id, { parent: sessionId, frame: params.targetInfo.targetId });
      // A transient/unsupported child stays held. It cannot inherit a resume or
      // an origin grant. A child failure is not a main-document crash.
      const install = (t.strict ? guards(id) : follow(true, id)).then(() => type === 'iframe' && asks(id)).then(() => {
        if (t.strict && sessions.has(id)) return cdp('Runtime.runIfWaitingForDebugger', {}, id);
      }).catch(() => { sessions.delete(id); ignored('guard'); });
      starting.add(install);
      try { await install; } finally { starting.delete(install); }
    } else if (event === 'Target.detachedFromTarget') {
      if (!sessions.has(params.sessionId) || sessions.get(params.sessionId).parent !== sessionId) return ignored('stale-detach');
      sessions.delete(params.sessionId);
    } else if (event === 'Fetch.requestPaused') {
      if (!params.requestId) return;
      if (!t.ready || t.gates.size >= 64) {
        // Refuse only this request. If the command pipe is also full it stays paused.
        ignored('request-limit');
        await cdp('Fetch.failRequest', { requestId:params.requestId, errorReason:'BlockedByClient' }, sessionId).catch(() => {});
        return;
      }
      const gate = (async () => {
        try {
          const top = !sessionId && params.frameId === t.frame && params.resourceType === 'Document';
          if (params.responseStatusCode == null && !params.responseErrorReason) await request(params, top);
          else if ([301, 302, 303, 307, 308].includes(params.responseStatusCode)) {
            // Some Chromium redirects start the next network load before its request-stage pause.
            // Hold the original response instead; no redirect leaves before destination approval.
            const locations = params.responseHeaders.filter(h => h.name.toLowerCase() === 'location');
            if (locations.length !== 1) throw new Error('Navigation blocked: ambiguous redirect.');
            const url = new URL(locations[0].value, params.request.url).href;
            await request({ ...params, request: { url } }, top);
          }
        }
        catch (error) {
          if (params.resourceType === 'Document') t.blocked = error.message || 'Navigation blocked.';
          if (!t.dead) await cdp('Fetch.failRequest', { requestId: params.requestId, errorReason: 'BlockedByClient' }, sessionId);
          return;
        }
        t.life.signal.throwIfAborted();
        if (sessionId && !sessions.has(sessionId)) return ignored('stale-session');
        await cdp('Fetch.continueRequest', { requestId: params.requestId }, sessionId);
      })();
      t.gates.add(gate);
      try { await gate; }
      catch (error) {
        // A failed answer leaves this request held. Its frame gone in the meantime, losing a child or
        // hitting private command backpressure are not reasons to retire the main tab.
        if (sessionId || ['host','stale','limit','timeout'].includes(error.nativeCode)) ignored('request-ended');
        else throw error;
      } finally { t.gates.delete(gate); }
    } else if (event.startsWith('Inspector.')) { if (sessionId) { sessions.delete(sessionId); ignored('detached'); } else fail(event, params); }
    else if (!sessionId || event === 'Page.fileChooserOpened') onEvent(event, params, sessions.get(sessionId)?.frame);
  };
  // In ordinary mode the fixed proxy and host enforce scheme/port policy. Do not pause
  // every image, worker and media response (or auto-attach to transient child targets).
  const subscribed = t.strict ? events : events.filter(name => ordinary.test(name));
  for (const method of subscribed) await t.call('sub', { method });
  if (t.strict) await cdp('Inspector.enable');
  await cdp('Page.enable');
  t.frame = (await cdp('Page.getFrameTree')).frameTree.frame.id;
  await t.interceptFiles(true);
  if (t.strict) { await guards(); while (starting.size) await Promise.all(starting); }
  t.life.signal.throwIfAborted();
}
