// Bind private native callers to their root conversation. Only Studio UI routes can grant permission.
import { randomUUID } from 'node:crypto';
import { open } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createBrowserManager } from './browser.mjs';
import { addresses, afarSize, through } from './browser-afar.mjs';
import { isFreeBrowser } from './browser-free.mjs';
import { createUploads } from './browser-site.mjs';
import { isOpenSession } from './lan.mjs';
import { browserOperationErrorKey } from '../public/browser-operation-error.js';
import { formatMessage, requestLanguage } from '../public/i18n-core.js';
import { LOCAL_FILES } from '../public/browser-address.js';
import { HttpError, validId } from './store.mjs';

// A device whose access is taken back loses its streams at once, and cannot open another one: its
// images, which do not go through the gateway, stop then too. A cut finds its stream again sooner.
const LIFELINE = 4000;
const OPENINGS = 30; // a minute, for all devices
const PIECE = 8 * 1024 * 1024; // of a file that a device sends to a page

async function piece(req) {
  const parts = []; let size = 0;
  for await (const part of req) { if ((size += part.length) > PIECE) throw new HttpError(413,'Piece too large.'); parts.push(part); }
  return Buffer.concat(parts);
}

function eventStream(res) {
  res.writeHead(200,{ 'Content-Type':'text/event-stream; charset=utf-8','Cache-Control':'no-store','X-Accel-Buffering':'no' });
  res.write('retry: 1000\n\n');
  const timer = setInterval(() => res.write(': heartbeat\n\n'),15000); timer.unref();
  res.once('close',() => clearInterval(timer));
  return (type,data) => {
    if (res.destroyed || res.writableEnded) return;
    if (res.writableLength > 2 * 1024 * 1024) return res.destroy();
    res.write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`);
  };
}

// What the window of an independent browser may ask; nothing reads or drives its page.
const AFAR_ROUTES = ['afar-open','afar-answer','afar-close','afar-stream','afar-input'];
// What a page asks of the user, answered from the window that shows it: a ticket no agent has.
const SITE_ROUTES = ['site','site-answer','site-forget','upload','choose','download-file','download-show','download-dismiss'];
const FREE_ROUTES = [...AFAR_ROUTES,...SITE_ROUTES,'watch','unwatch','native-retry','native-report','mount','tab-new','tab-select','tab-reopen','tab-close','navigate','mute','end'];

/** `chromium`: on a server, what stands for the Windows application (lib/browser-chromium.mjs). */
export function createStudioBrowser({ store, runs, pushEvent, protectedPorts, chromium, connectNative = chromium?.connectNative, askBeforeNewDomain, freePages, lifeline = LIFELINE,
  uploadsFolder = join(tmpdir(),'prime-studio-uploads'), openDirectory }) {
  const prompts = new Map(), permissions = new Map(), controllers = new Map();
  const streams = new Map(); // Neither promoted nor watching a panel, a connection says nothing.
  const lent = new Map(), openings = []; // ticket -> the session of the device it was given to
  function follow(session) {
    if (!session) return;
    const mine = [...lent.values()].filter(view => view.session === session);
    const alive = [...streams.values()].some(feed => feed.session === session);
    for (const view of mine) {
      clearTimeout(view.timer);
      if (!alive) { view.timer = setTimeout(() => giveBack(view.ticket),lifeline); view.timer.unref(); }
    }
  }
  function giveBack(ticket) {
    const view = lent.get(ticket);
    if (!view) return;
    clearTimeout(view.timer); lent.delete(ticket);
    return manager.afar('close',view.sid,{ticket}).catch(() => {});
  }
  const active = sid => [...runs.values()].find(r => r.sessionId === sid && !r.finished && r.status === 'running');
  const choices = ['once', 'always', 'deny'], uploads = createUploads(uploadsFolder);
  const manager = createBrowserManager({ protectedPorts, connectNative, createEgress: chromium?.egress, askBeforeNewDomain, freePages, onTabClosed: uploads.closed,
    isArchived: sid => store.sessionMeta?.(sid)?.archived === true,
    allowedHosts: async cwd => (await store.knowledgeProject(cwd)).browserAllowedHosts || [],
    rememberHost: (cwd, host) => store.rememberBrowserHost(cwd, host),
    ask: ({ sid, host, signal, fresh }) => new Promise(resolve => {
      if (signal.aborted || prompts.has(sid)) return resolve('deny');
      const run = active(sid), id = `browser-${randomUUID()}`, language = run?.browserLanguage;
      const options = choices.map(choice => formatMessage(`browser.${choice}`, {}, language));
      const request = { id, method: 'select', title: formatMessage(fresh ? 'browser.freshDomain' : 'browser.newDomain', {host:host === LOCAL_FILES ? formatMessage('browser.localFiles',{},language) : host}, language), options, status: 'pending', createdAt: Date.now() };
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
  chromium?.attach(manager.mount);
  const decorate = (sid, state) => {
    const p = prompts.get(sid);
    return { ...state, enabled: active(sid)?.browser ?? permissions.get(sid) ?? false,
      ...(p && !p.run ? { pendingApproval: { id: p.id, host: p.host, fresh: !!p.fresh } } : {}) };
  };
  function downloaded(sid,id) {
    const one = manager.downloaded(sid,Number(id));
    if (!one) throw new HttpError(404,'This download is over.');
    return one;
  }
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
      if (!run?.browser || run.status !== 'running' || run.finished || run.sessionId !== sid || isFreeBrowser(sid)) throw new HttpError(403, 'Browser is off. Enable Navigateur in Studio.');
      if (!controllers.has(run.id)) controllers.set(run.id, new AbortController());
      const life = controllers.get(run.id).signal, signal = requestSignal ? AbortSignal.any([requestSignal, life]) : life;
      const opts = { signal, language:run.browserLanguage };
      if (manager.lent(sid)) await manager.setControl(sid,'agent').catch(() => {});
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
        case 'browser_upload': return manager.upload(sid, params.files, { ...opts, ref: params.ref, folder: run.cwd });
        default: throw new HttpError(400, 'Unknown browser tool.');
      }
    },
    /** On a server, a command of the conversation opens a page for the user: docker/open.mjs. */
    async show(sid, url, signal) {
      const run = active(sid);
      if (!run) throw new HttpError(409,'This conversation is not in progress.');
      await manager.show(sid,run.projectCwd || run.cwd,url,{signal,language:run.browserLanguage});
    },
    /** `tunnel`: from the machine of a server, that its owner reaches by SSH. Its agents come from inside the container. */
    async http({ path, method, url, req, res, json, readBody, sendFile, tunnel = false }) {
      const body = method === 'POST' && path !== '/api/browser/upload' ? await readBody(req) : Object.fromEntries(url.searchParams);
      const named = req?.headers?.['x-prime-lan-session'], session = isOpenSession(named) ? named : null, view = lent.get(body.ticket);
      // A device goes through a gateway, with its code: an agent of this PC that comes straight here has none.
      if (!session && (named || !tunnel && AFAR_ROUTES.includes(path.slice('/api/browser/'.length)))) throw new HttpError(403,'Only for a device in full control.');
      // The gateway already refuses both.
      if (req?.headers?.['x-prime-lan-read-only'] && (method === 'POST' || ['/api/browser/live-stream','/api/browser/download-file'].includes(path))) throw new HttpError(403,'Reading only.');
      if (session && body.ticket !== undefined && view?.session !== session) throw new HttpError(409,formatMessage('browser.afarOver',{},requestLanguage(req.headers)));
      const {languages,zone} = body;
      if (chromium && [languages,zone].every(value => typeof value === 'string' && /^[\w,+/-]{2,200}$/.test(value))) chromium.adopt({languages,zone});
      const sid = method === 'GET' ? url.searchParams.get('sessionId') : body.sessionId;
      if (method === 'GET' && path === '/api/browser/live-stream') {
        if (streams.size >= 32) throw new HttpError(429,'Too many browser streams.');
        const send = eventStream(res), streamId = randomUUID();
        const feed = {send,session,panels:new Map()}; // A page has six connections: one carries every panel.
        const deadline = setTimeout(() => { if (!feed.stop && !feed.panels.size) res.end(); },15000); deadline.unref();
        feed.directory = async ticket => {
          if (feed.asked) throw new HttpError(409,'Browser stream expired.');
          feed.asked = true; // A challenge authorizes one promotion attempt.
          try {
            feed.stop = await manager.watchLive(ticket,sessions => send('live-sessions',{sessions}),() => {
              feed.stop = null;
              if (res.destroyed || res.writableEnded) return;
              send('live-sessions',{sessions:[]});
              if (!feed.panels.size) return res.end();
              feed.asked = false; send('live-ready',{streamId});
            });
          } catch (error) { if (!feed.panels.size) res.end(); throw error; }
          if (res.destroyed || res.writableEnded) feed.stop?.();
        };
        streams.set(streamId,feed); follow(session); send('live-ready',{streamId});
        res.once('close',() => { clearTimeout(deadline); streams.delete(streamId); follow(session); feed.stop?.(); for (const unwatch of feed.panels.values()) unwatch(); }); return;
      }
      if (method === 'POST' && ['/api/browser/live-watch','/api/browser/live-close','/api/browser/live-mute'].includes(path)) {
        if (path === '/api/browser/live-watch') {
          const feed = streams.get(body.streamId);
          if (!feed) throw new HttpError(409,'Browser stream expired.');
          await feed.directory(body.ticket);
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
      const free = isFreeBrowser(sid), action = path.slice('/api/browser/'.length);
      if (['afar-answer','afar-close'].includes(action) && !/^[a-f0-9]{64}$/.test(body.ticket)) throw new HttpError(400,'Invalid ticket.');
      if (free ? !FREE_ROUTES.includes(action) : !validId(sid)) throw new HttpError(400, 'Invalid conversation.');
      // A server is only reached by HTTPS: the images of a page and what is done to it go that way too.
      if (chromium && ['afar-stream','afar-input'].includes(action)) {
        if (!view) throw new HttpError(409,formatMessage('browser.afarOver',{},requestLanguage(req.headers)));
        return method === 'GET' ? chromium.stream(view.ticket,res) : json(res,200,chromium.input(view.ticket,body));
      }
      // Only the main window gives tickets, for itself or for a device in full control: no agent and
      // no API client gets further. Such a device also ends a browser it closes without showing it.
      const paneLife = SITE_ROUTES.includes(action) || free && !(session && action === 'end') && ![...AFAR_ROUTES,'unwatch','native-retry','native-report','mount'].includes(action) ? manager.heldBy(sid,body.ticket) : null;
      if (method === 'GET' && path === '/api/browser/state' && url.searchParams.get('presence') === '1') {
        const { url, control, tabs, agentOpenedAt, waiting } = manager.state(sid); return json(res, 200, { url, control, tabCount: tabs.length, agentOpenedAt, waiting });
      }
      const run = active(sid), known = free || SITE_ROUTES.includes(action), history = known ? {} : run || await store.history(sid);
      if (!run && !known) permissions.set(sid, history.generationSettings?.browser === true);
      const cwd = history.projectCwd || history.cwd;
      const get = () => decorate(sid, manager.state(sid));
      if (method === 'GET' && path === '/api/browser/state') return json(res, 200, get());
      let out;
      try {
        if (method === 'GET' && action === 'snapshot') out = await manager.snapshot(sid, { watching: true });
        else if (method === 'GET' && action === 'download-file') {
          const { path, name } = downloaded(sid,body.id);
          const handle = await open(path).catch(() => { throw Object.assign(new Error('Moved since.'),{code:'browser.fileUnavailable'}); });
          const { size, mtime } = await handle.stat();
          return await sendFile({ handle, name, size, modifiedAt: mtime, mime: 'application/octet-stream', download: true });
        }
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
        else if (action === 'mount') {
          if (body.viewer !== undefined && !/^[a-f0-9]{32}$/.test(body.viewer)) throw new HttpError(400,'Invalid viewer.');
          await manager.mount(sid, body.ticket, body.viewer); out = get();
        } else if (action === 'afar-open') {
          if (!/^[a-f0-9]{32}$/.test(body.viewer)) throw new HttpError(400,'Invalid viewer.');
          const now = Date.now(); while (openings[0] < now-60000) openings.shift();
          if (openings.push(now) > OPENINGS) { openings.pop(); throw new HttpError(429,'Too many openings.'); }
          const { ticket, offer } = await manager.afar('open',sid,{viewer:body.viewer,...afarSize(body),...(chromium && {touch:body.touch === true})});
          for (const [old,view] of lent) if (view.sid === sid) { clearTimeout(view.timer); lent.delete(old); }
          lent.set(ticket,{ticket,sid,session}); follow(session);
          out = { ticket, offer:through(offer,addresses(req.headers).here) };
        } else if (action === 'afar-answer') {
          await manager.afar('answer',sid,{ticket:body.ticket,answer:through(body.answer,addresses(req.headers).device)}); out = {};
        } else if (action === 'afar-close') { await manager.afar('close',sid,{ticket:body.ticket}); lent.delete(body.ticket); out = {}; }
        else if (action === 'watch' || action === 'unwatch') {
          const feed = streams.get(body.streamId);
          if (!feed) throw new HttpError(409,'Browser stream expired.');
          feed.panels.get(sid)?.(); feed.panels.delete(sid);
          if (action === 'watch') feed.panels.set(sid,manager.subscribe(sid,event => feed.send(event.type,{...(event.type === 'state' ? decorate(sid,event) : event),sessionId:sid})));
          out = {};
        }
        else if (action === 'native-report') {
          if (!['bridge','mount','pairing','layout'].includes(body.reason)) throw new HttpError(400,'Invalid reason.');
          manager.report(sid, body.reason); out = {};
        }
        else if (action === 'tab-new') { await manager.tabNew(sid,cwd,body.url,{user:true}); out=get(); }
        else if (action === 'tab-select') { await manager.tabSelect(sid,body.id,{user:true}); out=get(); }
        else if (action === 'tab-reopen') { await manager.tabReopen(sid,body.id); out=get(); }
        else if (action === 'tab-close') { await manager.tabClose(sid,body.id,{user:true}); out=get(); }
        else if (action === 'overlay') out = await manager.overlay(sid, body);
        else if (action === 'site') out = await manager.site.choices(sid);
        else if (action === 'site-answer') {
          if (!choices.includes(body.choice)) throw new HttpError(400, 'Invalid choice.');
          manager.site.answer(sid,body.id,body.choice); out = {};
        }
        else if (action === 'site-forget') { await manager.site.forget(sid,body.kind); out = await manager.site.choices(sid); }
        else if (action === 'upload') {
          const { tab, multiple } = manager.chooser(sid,body.id), [index,offset] = [Number(body.index),Number(body.offset)];
          if (!Number.isSafeInteger(index) || index < 0 || index && !multiple || !Number.isSafeInteger(offset) || offset < 0) throw new HttpError(400,'Invalid piece.');
          out = { size: await uploads.write({tab,chooser:body.id,index,name:body.name || '',offset},await piece(req)) };
        }
        else if (action === 'choose') {
          const { tab } = manager.chooser(sid,body.id);
          await manager.choose(sid,body.id,body.cancelled === true ? [] : await uploads.files(tab,body.id)); out = {};
        }
        else if (action === 'download-show') out = await openDirectory(dirname(downloaded(sid,body.id).path));
        else if (action === 'download-dismiss') { await manager.dismissDownload(sid,Number(body.id)); out = {}; }
        else if (action === 'navigate') out = body.url === undefined ? await manager.navigate(sid, body.action, { user: true, tabId: body.tabId }) : await manager.open(sid, cwd, body.url, { user: true });
        else if (action === 'control') {
          // An agent keeps the page it has used since its message, unless the user asks for it.
          if (body.borrow && controllers.has(run?.id)) throw new HttpError(409,'The agent is using this page.');
          out = decorate(sid, await manager.setControl(sid, body.control, body.tabId, body.borrow === true));
        }
        else if (free && action === 'mute') {
          if (typeof body.muted !== 'boolean') throw new HttpError(400,'Invalid mute state.');
          await manager.muteLive(sid,body.muted,paneLife); manager.emit(sid); out = {};
        }
        else if (free && action === 'end') { await manager.close(sid); out = {}; }
        else if (action === 'describe-picked') out = await manager.describePicked(sid,body);
        else if (action === 'pick') out = await manager.pickAt(sid, body.x, body.y, body.tabId);
        else throw new HttpError(404, 'Unknown browser route.');
      } catch (error) {
        if (error.key) throw new HttpError(error.status,formatMessage(error.key,{},requestLanguage(req?.headers)));
        const key = browserOperationErrorKey(error);
        if (key) throw new HttpError(key === 'browser.operationTimeout' ? 504 : 409, formatMessage(key, {}, requestLanguage(req?.headers)));
        throw new HttpError(error.status || 409, error.message);
      }
      return json(res, 200, out);
    },
    async close() { for (const c of controllers.values()) c.abort(); for (const p of prompts.values()) p.finish('deny', true); await manager.shutdown(); freePages?.flush(); },
  };
}
