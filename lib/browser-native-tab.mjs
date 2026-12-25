import { LOCAL_FILES } from '../public/browser-address.js';

// WebView2 has one root and forwards flattened CDP events for its own children.
// A child which cannot be held and guarded must never be resumed.
const events = ['Target.attachedToTarget', 'Target.detachedFromTarget', 'Fetch.requestPaused', 'Inspector.targetCrashed',
  'Inspector.detached', 'Page.frameNavigated', 'Page.navigatedWithinDocument', 'Page.javascriptDialogOpening'];
const childTypes = new Set(['iframe', 'worker']);

export async function guardNativeTab(t, { protectedPorts, request, onEvent, fail }) {
  const sessions = new Map(), starting = new Set(), warnings = new Set();
  function ignored(reason) {
    if (!warnings.has(reason)) { warnings.add(reason); console.warn(`[native-browser] child: ${reason}`); }
  }
  const cdp = (method, params = {}, sessionId) => t.call('cdp', { method, params, ...(sessionId ? { sessionId } : {}) });
  // Legacy CDP ignores urlPatterns; the '*' fallback blocks everything on those runtimes.
  // Network service keeps this deny list even when the shell cancels before Fetch can pause a redirect.
  function rules() {
    const origins = new Set([...t.grants.top, ...t.grants.frame]);
    return { urls: ['*'], urlPatterns: [...origins].filter(origin => {
      const u = new URL(origin); return origin === LOCAL_FILES || !protectedPorts().includes(Number(u.port || (u.protocol === 'https:' ? 443 : 80)));
    }).map(origin => ({ urlPattern: `${origin}/*`, block: false })) };
  }
  t.updateNetwork = async () => {
    const params = rules();
    await cdp('Network.setBlockedURLs', params);
    // A child may be gone before it says so. Forgotten, one still there gets no answer to its requests.
    for (const id of sessions.keys()) await cdp('Network.setBlockedURLs', params, id).catch(() => { if (sessions.delete(id)) ignored('guard'); });
  };
  async function guards(sessionId) {
    const send = (method, params) => cdp(method, params, sessionId);
    await send('Network.enable');
    await send('Network.setCacheDisabled', { cacheDisabled: true });
    await send('Network.setBypassServiceWorker', { bypass: true });
    await send('Network.setBlockedURLs', rules());
    await send('Fetch.enable', { patterns: ['Request', 'Response'].map(requestStage => ({ urlPattern: '*', requestStage })) });
    await send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true,
      filter: [{ type: 'browser', exclude: true }, { type: 'tab', exclude: true }, {}] });
  }
  t.nativeEvent = async ({ event, sessionId, params }) => {
    if (t.dead || (!t.strict && !event.startsWith('Page.'))) return;
    if (sessionId && !sessions.has(sessionId)) return ignored('stale-session');
    if (event === 'Target.attachedToTarget') {
      const id = params.sessionId;
      if (!id || sessions.size >= 24 || sessions.has(id) || !childTypes.has(params.targetInfo?.type) || !params.waitingForDebugger) return ignored('unsupported');
      sessions.set(id, sessionId);
      // A transient/unsupported child stays held. It cannot inherit a resume or
      // an origin grant. A child failure is not a main-document crash.
      const install = guards(id).then(() => {
        if (sessions.has(id)) return cdp('Runtime.runIfWaitingForDebugger', {}, id);
      }).catch(() => { sessions.delete(id); ignored('guard'); });
      starting.add(install);
      try { await install; } finally { starting.delete(install); }
    } else if (event === 'Target.detachedFromTarget') {
      if (!sessions.has(params.sessionId) || sessions.get(params.sessionId) !== sessionId) return ignored('stale-detach');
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
          t.blocked = error.message || 'Navigation blocked.';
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
    else if (!sessionId) onEvent(event, params);
  };
  // In ordinary mode the fixed proxy and host enforce scheme/port policy. Do not pause
  // every image, worker and media response (or auto-attach to transient child targets).
  const subscribed = t.strict ? events : events.filter(name => name.startsWith('Page.'));
  for (const method of subscribed) await t.call('sub', { method });
  if (t.strict) await cdp('Inspector.enable');
  await cdp('Page.enable');
  t.frame = (await cdp('Page.getFrameTree')).frameTree.frame.id;
  await cdp('Page.setInterceptFileChooserDialog', { enabled: true });
  if (t.strict) { await guards(); while (starting.size) await Promise.all(starting); }
  t.life.signal.throwIfAborted();
}
