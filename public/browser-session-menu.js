import { nativeCore } from './browser-native.js';
import { t, bindText, bindAttribute } from './i18n.js';

/**
 * The one connection of all the browser panels, and of the directory: a page has six
 * in all, agents at work included. Each watcher gets the events of its conversation, which may
 * have two: a panel here, and the page sent to another device.
 */
export function createBrowserFeed(api) {
  const watchers=new Map();
  let stream=null, streamId=null, directory=null;
  const ask=(action,sid,ticket)=>api(`/api/browser/${action}`,{method:'POST',body:{streamId,sessionId:sid,ticket}});
  const all=run=>{ for (const [sid,list] of watchers) for (const w of list) run(sid,w); };
  const start=(sid,w)=>void ask('watch',sid,w.ticket?.()).catch(()=>{ if (watchers.get(sid)?.has(w)) w.lost(); });
  function sync() {
    if (!watchers.size && !directory) { stream?.close(); stream=streamId=null; return; }
    if (stream) return;
    const s=stream=new EventSource('/api/browser/live-stream');
    const on=(type,run)=>s.addEventListener(type,e=>{ if (s===stream) run(JSON.parse(e.data)); });
    on('live-ready',data=>{
      if (streamId!==data.streamId) { streamId=data.streamId; all(start); }
      directory?.ready(streamId);
    });
    on('live-sessions',data=>directory?.sessions(data.sessions));
    for (const type of ['state','shortcut']) on(type,data=>{ for (const w of watchers.get(data.sessionId) || []) w[type]?.(data); });
    s.onerror=()=>{ // EventSource handles reconnection.
      if (s!==stream) return;
      streamId=null; directory?.lost(); all((sid,w)=>w.lost());
    };
  }
  return {
    watch(sid,w) { watchers.set(sid,(watchers.get(sid) || new Set()).add(w)); sync(); if (streamId) start(sid,w); },
    unwatch(sid,w) {
      const list=watchers.get(sid);
      if (!list?.delete(w) || list.size) return;
      watchers.delete(sid); if (streamId) void ask('unwatch',sid).catch(()=>{}); sync();
    },
    direct(value) { const fresh=value && value!==directory; directory=value; sync(); if (fresh && streamId) value.ready(streamId); },
  };
}

// Exactly one authorized directory for the main window, even when several panels
// are visible. It has no authority over display or page input.
export function createBrowserDirectory({api,feed,eligible,changed}) {
  let source, on=false, connection=0;
  const allowed=()=>eligible() && !document.hidden && !!nativeCore(window);
  function clear() { ++connection; if (source) { source=null; changed(); } }
  function stop() { on=false; feed.direct(null); clear(); }
  const receiver={
    lost:clear,
    sessions(rows) { if (source && allowed()) { source.sessions=rows; changed(); } },
    async ready(streamId) {
      if (!allowed()) return;
      clear(); const version=connection, valid=()=>on && version===connection && allowed();
      let ticket;
      try { ticket=await nativeCore(window).invoke('native_browser_directory_ticket',{}); } catch { /* Not paired yet. */ }
      if (!valid()) return;
      if (!ticket) { setTimeout(()=>{ if (valid()) void receiver.ready(streamId); },3000); return; }
      source={sessions:[],post(route,body) {
        if (valid()) return api(`/api/browser/${route}`,{method:'POST',body:{...body,ticket}});
      }};
      try { await api('/api/browser/live-watch',{method:'POST',body:{streamId,ticket}}); }
      catch { if (valid()) clear(); } // Pair loss: no cached listing or writes.
    },
  };
  function sync() {
    if (!allowed()) { stop(); return; }
    if (!on) { on=true; feed.direct(receiver); }
  }
  document.addEventListener('visibilitychange',sync); window.addEventListener('pagehide',stop);
  return {sync,getSource:()=>allowed() ? source : null,dispose() {
    stop(); document.removeEventListener('visibilitychange',sync); window.removeEventListener('pagehide',stop);
  }};
}

let menuNumber=0;
const node=(tag,cls)=>Object.assign(document.createElement(tag),cls ? {className:cls} : {});
const text=(cls,label)=>bindText(node('span',cls),label);
function button(action) {
  const b=node('button'); b.type='button'; b.dataset.action=action; return b;
}
function name(b,label) { bindAttribute(b,'aria-label',label); bindAttribute(b,'title',label); }

export function createBrowserSessionMenu({strip,icon,getSource,getInfo,shownHere,retargetsLock,select,toast}) {
  const trigger=button('browserSessions'), badge=node('span','browser-session-count'), bars=node('span','browser-audio-bars');
  bars.setAttribute('aria-hidden','true'); bars.append(node('i'),node('i'),node('i'));
  trigger.hidden=true; trigger.append(icon('layout'),bars,badge); trigger.setAttribute('aria-haspopup','menu');
  const menu=node('div','browser-session-menu'); menu.popover='auto'; menu.setAttribute('role','menu');
  menu.id=`browser-session-menu-${++menuNumber}`; trigger.setAttribute('aria-controls',menu.id); trigger.setAttribute('aria-expanded','false');
  bindAttribute(menu,'aria-label',()=>t('browser.sessions')); strip.append(trigger,menu);
  const heading=text('browser-session-heading',()=>t('browser.sessions')), list=node('div'); list.setAttribute('role','none'); menu.append(heading,list);
  const isOpen=()=>menu.matches(':popover-open');
  let key, confirmation, busy=false;
  function close(focus=false) {
    if (isOpen()) menu.hidePopover();
    trigger.setAttribute('aria-expanded','false'); if (focus && !trigger.hidden) trigger.focus({preventScroll:true});
  }
  function position() {
    if (!isOpen()) return;
    const r=trigger.getBoundingClientRect(), gap=6;
    const below=innerHeight-r.bottom-gap*2, above=r.top-gap*2;
    const up=below<menu.scrollHeight && above>below;
    menu.style.maxHeight=`${Math.max(32,up ? above : below)}px`;
    menu.style.left=`${Math.max(gap,Math.min(innerWidth-gap,r.right)-menu.offsetWidth)}px`;
    menu.style.top=`${up ? r.top-gap-menu.offsetHeight : r.bottom+gap}px`;
  }
  function ask(target,title) {
    close(true);
    const dialog=node('dialog','browser-session-confirm'), prompt=node('strong'), detail=node('p'), actions=node('div');
    prompt.id=`${menu.id}-prompt`; detail.id=`${menu.id}-detail`;
    bindText(prompt,()=>t('browser.confirmClose',{title})); bindText(detail,()=>t('browser.closeRunWarning'));
    dialog.setAttribute('aria-labelledby',prompt.id); dialog.setAttribute('aria-describedby',detail.id);
    const cancel=button('cancelClose'), accept=button('confirmClose');
    cancel.autofocus=true; bindText(cancel,()=>t('ui.annuler')); bindText(accept,()=>t('browser.closePages'));
    cancel.onclick=()=>dialog.close('cancel'); accept.onclick=()=>dialog.close('confirm');
    actions.append(cancel,accept); dialog.append(prompt,detail,actions); strip.append(dialog);
    confirmation={dialog,target};
    return new Promise(resolve=>{ dialog.onclose=()=>{ confirmation=null; dialog.remove(); resolve(dialog.returnValue==='confirm'); }; dialog.showModal(); });
  }
  async function activate(action,id) {
    const source=getSource(), row=source?.sessions.find(s=>s.sessionId===id);
    if (!row || busy) return;
    busy=true;
    try {
      if (action==='selectSession') { close(true); await select(id,row.cwd); }
      if (action==='muteSession') await source.post('live-mute',{targetSessionId:id,muted:!row.muted});
      if (action==='closeSession') {
        const body={targetSessionId:id};
        const result=await source.post('live-close',body);
        if (result?.needsConfirmation && getSource()===source && source.sessions.some(s=>s.sessionId===id) &&
          await ask(id,getInfo(id,row.cwd)?.title || id) && getSource()===source && source.sessions.some(s=>s.sessionId===id))
          await source.post('live-close',{...body,confirm:true});
      }
    } catch (e) { if (strip.isConnected) toast(e.message,true); }
    finally { busy=false; }
  }
  function item(action,id) {
    const b=button(action); b.setAttribute('role','menuitem'); b.tabIndex=-1; b.onclick=()=>activate(action,id); return b;
  }
  function paintRows(rows) {
    const views=rows.map(s=>[s,getInfo(s.sessionId,s.cwd) || {},shownHere(s.sessionId),retargetsLock(s.sessionId)]);
    const next=JSON.stringify(views); if (key===next) return; key=next;
    const hadFocus=list.contains(document.activeElement), focusedId=document.activeElement?.closest('.browser-session-row')?.dataset.sessionId;
    const focusedAction=document.activeElement?.dataset.action, oldIndex=[...list.children].findIndex(r=>r.dataset.sessionId===focusedId);
    const fragment=document.createDocumentFragment(); let restore;
    for (const [s,info,here,locked] of views) {
      const id=s.sessionId, title=info.title || id, row=node('div','browser-session-row');
      row.setAttribute('role','none'); row.dataset.sessionId=id; row.dataset.playing=String(s.playing); row.dataset.muted=String(s.muted);
      const main=item('selectSession',id), mute=item('muteSession',id), remove=item('closeSession',id);
      const project=info.projectName || s.cwd?.split(/[\\/]/).filter(Boolean).at(-1) || t('ui.projet');
      const identity=node('span','browser-session-identity'), dot=node('i'); dot.style.backgroundColor=info.projectColor || '';
      identity.append(dot,text('browser-session-project',project),text('browser-session-tabs',()=>t('browser.pageCount',{count:s.tabCount})));
      const detail=()=>[s.title || (!s.host && t('browser.newTab')),s.host && s.host!==s.title && s.host].filter(Boolean).join(' · ');
      const headline=node('span','browser-session-headline'); headline.append(text('browser-session-title',title));
      if (s.playing) { const playing=icon(s.muted ? 'speaker-muted' : 'speaker'); playing.classList.add('browser-session-playing'); headline.append(playing); }
      const marker=()=>here ? t('browser.shownHere') : s.displayed ? t('browser.shownElsewhere') : '';
      if (here || s.displayed) headline.append(text('browser-session-marker',marker));
      main.append(headline,identity,text('browser-session-detail',detail));
      if (here) main.setAttribute('aria-current','true');
      name(main,()=>[t(locked ? 'browser.showLocked' : 'browser.showHere'),title,project,t('browser.pageCount',{count:s.tabCount}),detail(),
        s.playing && t('browser.playingAudio'),s.muted && t('browser.audioMuted'),marker()].filter(Boolean).join(' · '));
      mute.append(icon(s.muted ? 'speaker-muted' : 'speaker')); name(mute,()=>t(s.muted ? 'browser.restoreSessionAudio' : 'browser.muteSessionAudio',{title}));
      remove.append(icon('x')); name(remove,()=>t('browser.closeSessionPages',{title})); row.append(main,mute,remove); fragment.append(row);
      if (id===focusedId) restore=[main,mute,remove].find(b=>b.dataset.action===focusedAction);
    }
    list.replaceChildren(fragment);
    if (hadFocus) (restore || list.children[Math.min(oldIndex,list.children.length-1)]?.firstChild)?.focus({preventScroll:true});
  }
  function update() {
    const rows=getSource()?.sessions || [], count=rows.length;
    if (confirmation && !rows.some(s=>s.sessionId===confirmation.target)) confirmation.dialog.close('cancel');
    if (!count) {
      const focused=menu.contains(document.activeElement) || document.activeElement===trigger;
      close(); trigger.hidden=true; badge.textContent=''; list.replaceChildren(); key=null;
      if (focused) strip.closest('.browser-panel')?.querySelector('button:not(:disabled):not([hidden])')?.focus();
      return;
    }
    const other=rows.some(s=>!shownHere(s.sessionId) && s.playing && !s.muted);
    trigger.hidden=false; bars.hidden=!other; badge.textContent=String(count);
    name(trigger,()=>[t('browser.sessionCount',{count}),other && t('browser.otherAudio')].filter(Boolean).join(' · '));
    if (isOpen()) { paintRows(rows); position(); }
  }
  function open(last=false) {
    if (!getSource()?.sessions.length) return;
    menu.showPopover({source:trigger}); trigger.setAttribute('aria-expanded','true'); update();
    (last ? list.lastElementChild : list.firstElementChild)?.firstChild.focus();
  }
  trigger.onclick=()=>isOpen() ? close(true) : open();
  trigger.onkeydown=e=>{ if (['ArrowDown','ArrowUp'].includes(e.key)) { e.preventDefault(); e.stopPropagation(); open(e.key==='ArrowUp'); } };
  menu.ontoggle=()=>trigger.setAttribute('aria-expanded',String(isOpen()));
  menu.onkeydown=e=>{
    const b=e.target.closest('[role=menuitem]'); if (!b) return;
    const row=b.parentElement, rows=[...list.children], i=rows.indexOf(row), j=[...row.children].indexOf(b), n=rows.length;
    let dest;
    if (e.key==='Escape') close(true);
    else if (e.key==='ArrowUp') dest=rows[(i+n-1)%n].children[j];
    else if (e.key==='ArrowDown') dest=rows[(i+1)%n].children[j];
    else if (e.key==='Home') dest=rows[0].children[j];
    else if (e.key==='End') dest=rows[n-1].children[j];
    else if (e.key==='ArrowLeft') dest=row.children[(j+2)%3];
    else if (e.key==='ArrowRight') dest=row.children[(j+1)%3];
    else if (e.key==='Tab') {
      const all=[...list.querySelectorAll('[role=menuitem]')]; dest=all[all.indexOf(b)+(e.shiftKey ? -1 : 1)];
      if (!dest) { close(true); return; }
    } else return;
    e.preventDefault(); e.stopPropagation(); dest?.focus();
  };
  window.addEventListener('resize',position);
  return {update, dispose() { window.removeEventListener('resize',position); confirmation?.dialog.close('cancel'); close(); trigger.remove(); menu.remove(); }};
}
