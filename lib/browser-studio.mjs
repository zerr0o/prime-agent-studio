// Bind private native callers to their root conversation. Only Studio UI routes can grant permission.
import { randomUUID } from 'node:crypto';
import { createBrowserManager } from './browser.mjs';
import { browserOperationErrorKey } from '../public/browser-operation-error.js';
import { formatMessage, requestLanguage } from '../public/i18n-core.js';
import { HttpError, validId } from './store.mjs';

function eventStream(res) {
  res.writeHead(200,{ 'Content-Type':'text/event-stream; charset=utf-8','Cache-Control':'no-store','X-Accel-Buffering':'no' });
  const timer = setInterval(() => res.write(': heartbeat\n\n'),15000); timer.unref();
  res.once('close',() => clearInterval(timer));
  return (type,data) => {
    if (res.destroyed || res.writableEnded) return;
    if (res.writableLength > 2 * 1024 * 1024) return res.destroy();
    res.write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`);
  };
}

export function createStudioBrowser({ store, runs, pushEvent, protectedPorts, connectNative, askBeforeNewDomain }) {
  const prompts = new Map(), permissions = new Map(), controllers = new Map();
  const streams = new Map(); // Unpromoted SSE connections contain no browser metadata.
  const active = sid => [...runs.values()].find(r => r.sessionId === sid && !r.finished && r.status === 'running');
  const choices = ['once', 'always', 'deny'];
  const manager = createBrowserManager({ protectedPorts, connectNative, askBeforeNewDomain,
    isArchived: sid => store.sessionMeta?.(sid)?.archived === true,
    allowedHosts: async cwd => (await store.knowledgeProject(cwd)).browserAllowedHosts || [],
    rememberHost: (cwd, host) => store.rememberBrowserHost(cwd, host),
    ask: ({ sid, host, signal, fresh }) => new Promise(resolve => {
      if (signal.aborted || prompts.has(sid)) return resolve('deny');
      const run = active(sid), id = `browser-${randomUUID()}`, language = run?.browserLanguage;
      const options = choices.map(choice => formatMessage(`browser.${choice}`, {}, language));
      const request = { id, method: 'select', title: formatMessage(fresh ? 'browser.freshDomain' : 'browser.newDomain', {host}, language), options, status: 'pending', createdAt: Date.now() };
      function finish(choice, cancelled = false) {
        if (prompts.get(sid)?.id !== id) return;
        clearTimeout(timer); signal.removeEventListener('abort', abort); prompts.delete(sid);
        if (run && !run.finished) pushEvent(run, { kind: 'interaction', request: { ...request, status: cancelled ? 'cancelled' : 'answered', answer: options[choices.indexOf(choice)] } });
        manager.emit(sid); resolve(choice);
      }
      const abort = () => finish('deny', true), timer = setTimeout(abort, 300000); timer.unref();
      signal.addEventListener('abort', abort, { once: true }); prompts.set(sid, { id, host, finish, run, options, fresh });
      if (run) pushEvent(run, { kind: 'interaction', request }); else manager.emit(sid);
    }),
  });
  const decorate = (sid, state) => {
    const p = prompts.get(sid);
    return { ...state, enabled: active(sid)?.browser ?? permissions.get(sid) ?? false,
      ...(p && !p.run ? { pendingApproval: { id: p.id, host: p.host, fresh: !!p.fresh } } : {}) };
  };
  function revoke(run) {
    controllers.get(run.id)?.abort(); controllers.delete(run.id);
    if (prompts.get(run.sessionId)?.run === run) prompts.get(run.sessionId).finish('deny', true);
  }
  return {
    manager, revoke,
    respond(run, body) {
      const p = prompts.get(run.sessionId);
      if (p?.run !== run || p.id !== body.id || run.finished || run.status !== 'running') throw new HttpError(409, 'This approval expired.');
      const idx = p.options.indexOf(body.response?.value);
      if (body.response?.cancelled !== true && idx < 0) throw new HttpError(400, 'Invalid browser approval.');
      p.finish(body.response?.cancelled ? 'deny' : choices[idx], !!body.response?.cancelled); return { answered: true };
    },
    async tool(action, caller, params, requestSignal) {
      const run = runs.get(caller.ownerId), sid = caller.rootSessionId;
      if (!run?.browser || run.status !== 'running' || run.finished || run.sessionId !== sid) throw new HttpError(403, 'Browser is off. Enable Navigateur in Studio.');
      if (!controllers.has(run.id)) controllers.set(run.id, new AbortController());
      const life = controllers.get(run.id).signal, signal = requestSignal ? AbortSignal.any([requestSignal, life]) : life;
      const opts = { signal, language:run.browserLanguage };
      switch (action) {
        case 'browser_tabs': return manager.list(sid);
        case 'browser_tab_new': return manager.tabNew(sid, run.projectCwd || run.cwd, params.url, opts);
        case 'browser_tab_select': return manager.tabSelect(sid, params.id, opts);
        case 'browser_tab_close': return manager.tabClose(sid, params.id, opts);
        case 'browser_open': return manager.open(sid, run.projectCwd || run.cwd, params.url, opts);
        case 'browser_snapshot': return manager.snapshot(sid, opts);
        case 'browser_screenshot': return manager.screenshot(sid, opts);
        case 'browser_click': return manager.click(sid, params.ref, opts);
        case 'browser_type': return manager.type(sid, params.ref, params.text, { ...opts, submit: params.submit === true });
        case 'browser_press': return manager.press(sid, params.key, opts);
        case 'browser_navigate': return manager.navigate(sid, params.action, opts);
        default: throw new HttpError(400, 'Unknown browser tool.');
      }
    },
    async http({ path, method, url, req, res, json, readBody }) {
      const body = method === 'POST' ? await readBody(req) : {};
      const sid = method === 'GET' ? url.searchParams.get('sessionId') : body.sessionId;
      if (method === 'GET' && path === '/api/browser/live-stream') {
        if (streams.size >= 32) throw new HttpError(429,'Too many browser streams.');
        const send = eventStream(res), streamId = randomUUID();
        let stop;
        const deadline = setTimeout(() => res.end(),15000); deadline.unref();
        streams.set(streamId,async ticket => {
          streams.delete(streamId); // A challenge authorizes one promotion attempt.
          try {
            stop = await manager.watchLive(ticket,sessions => send('live-sessions',{sessions}),() => {
              if (!res.destroyed && !res.writableEnded) { send('live-sessions',{sessions:[]}); res.end(); }
            });
          } catch (error) { res.end(); throw error; }
          clearTimeout(deadline);
          if (res.destroyed || res.writableEnded) stop();
        });
        send('live-ready',{streamId});
        res.once('close',() => { clearTimeout(deadline); streams.delete(streamId); stop?.(); }); return;
      }
      if (method === 'POST' && ['/api/browser/live-watch','/api/browser/live-close','/api/browser/live-mute'].includes(path)) {
        if (path === '/api/browser/live-watch') {
          const stream = streams.get(body.streamId);
          if (!stream) throw new HttpError(409,'Browser stream expired.');
          await stream(body.ticket);
        } else {
          const signal = manager.directorySignal(body.ticket), target = body.targetSessionId;
          if (!validId(target)) throw new HttpError(400,'Invalid conversation.');
          if (path === '/api/browser/live-close' && active(target)?.browser && body.confirm !== true)
            return json(res,200,{needsConfirmation:true});
          try {
            if (path === '/api/browser/live-close') await manager.closeLive(target);
            else {
              if (typeof body.muted !== 'boolean') throw new HttpError(400,'Invalid mute state.');
              await manager.muteLive(target,body.muted,signal);
            }
          } catch (error) { throw new HttpError(error.status || 409,error.message); }
        }
        return json(res,200,{});
      }
      if (!validId(sid)) throw new HttpError(400, 'Invalid conversation.');
      if (method === 'GET' && path === '/api/browser/state' && url.searchParams.get('presence') === '1') {
        const { url, control, tabs, agentOpenedAt } = manager.state(sid); return json(res, 200, { url, control, tabCount: tabs.length, agentOpenedAt });
      }
      const run = active(sid), history = run || await store.history(sid);
      if (!run) permissions.set(sid, history.generationSettings?.browser === true);
      const cwd = history.projectCwd || history.cwd;
      if (method === 'GET' && path === '/api/browser/stream') {
        const send = eventStream(res), unsub = manager.subscribe(sid,event => send(event.type,event.type === 'state' ? decorate(sid,event) : event));
        res.once('close',unsub); return;
      }
      const get = () => decorate(sid, manager.state(sid));
      if (method === 'GET' && path === '/api/browser/state') return json(res, 200, get());
      const action = path.slice('/api/browser/'.length);
      let out;
      try {
        if (method === 'GET' && action === 'snapshot') out = await manager.snapshot(sid, { watching: true });
        else if (method !== 'POST') throw new HttpError(404, 'Unknown browser route.');
        else if (action === 'permission') {
          if (typeof body.enabled !== 'boolean') throw new HttpError(400, 'Invalid permission.');
          const save = store.setConversationSettings(sid, { browser: body.enabled });
          if (run) { run.browser = body.enabled; if (!run.browser) revoke(run); }
          permissions.set(sid, body.enabled); manager.emit(sid); await save; out = get();
        } else if (action === 'approval') {
          const p = prompts.get(sid);
          if (!p || p.run || p.id !== body.id || !choices.includes(body.choice)) throw new HttpError(409, 'Approval expired or invalid.');
          p.finish(body.choice); out = get();
        } else if (action === 'native-retry') { await manager.retryPair(); out = {}; }
        else if (action === 'mount') { await manager.mount(sid, body.ticket); out = get(); }
        else if (action === 'native-report') {
          if (!['bridge','mount','pairing','layout'].includes(body.reason)) throw new HttpError(400,'Invalid reason.');
          manager.report(sid, body.reason); out = {};
        }
        else if (action === 'tab-new') { await manager.tabNew(sid,cwd,body.url,{user:true}); out=get(); }
        else if (action === 'tab-select') { await manager.tabSelect(sid,body.id,{user:true}); out=get(); }
        else if (action === 'tab-reopen') { await manager.tabReopen(sid,body.id); out=get(); }
        else if (action === 'tab-close') { await manager.tabClose(sid,body.id,{user:true}); out=get(); }
        else if (action === 'overlay') out = await manager.overlay(sid, body);
        else if (action === 'navigate') out = body.url === undefined ? await manager.navigate(sid, body.action, { user: true, tabId: body.tabId }) : await manager.open(sid, cwd, body.url, { user: true });
        else if (action === 'control') out = decorate(sid, await manager.setControl(sid, body.control, body.tabId));
        else if (action === 'click-at') { await manager.clickAt(sid,body); out = {}; }
        else if (action === 'describe-picked') out = await manager.describePicked(sid,body);
        else if (action === 'pick') out = await manager.pickAt(sid, body.x, body.y, body.tabId);
        else throw new HttpError(404, 'Unknown browser route.');
      } catch (error) {
        const key = browserOperationErrorKey(error);
        if (key) throw new HttpError(key === 'browser.operationTimeout' ? 504 : 409, formatMessage(key, {}, requestLanguage(req?.headers)));
        throw new HttpError(error.status || 409, error.message);
      }
      return json(res, 200, out);
    },
    async close() { for (const c of controllers.values()) c.abort(); for (const p of prompts.values()) p.finish('deny', true); await manager.shutdown(); },
  };
}
