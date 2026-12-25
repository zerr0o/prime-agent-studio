import { nativeBrowserErrorKey } from './browser-operation-error.js';
import { createCanvasPage, pages } from './browser-canvas.js';

// Only the trusted local desktop main view can obtain a mount ticket. Neither
// SSE state nor feature detection authorizes a controller or grants input.
export function nativeCore(w) {
  return w?.__PRIME_STUDIO_DESKTOP__ === true && w.location.protocol === 'http:' && w.location.hostname === '127.0.0.1' &&
    typeof w.__TAURI__?.core?.invoke === 'function' ? w.__TAURI__.core : null;
}
const surfaces = ['dialog[open]', '[popover]:popover-open:not(.toasts)', '[role=menu]', '[role=dialog]', '[role=tooltip]',
  '.browser-session-menu', '.popover-menu', '.dock-menu', '.dock-drop-preview', '.dock-tab-insertion', '.command-suggestions', '.rm-menu-list',
  '.browser-refusal','.roadmap-expanded .roadmap-panel', '.sidebar.mobile-open', '.explorer-popup', '.inspector-file-menu', '.inspector-viewer', '.details-panel.mobile-open', '.mobile-backdrop', '.toast'];
const selector = surfaces.join(',');
const gating=new Set();
let paneNumber=0, sequence=Date.now()*1000;
/** Every layout, whoever asks it, comes after the ones before. */
export const nextSequence=()=>++sequence;
const tick = () => new Promise(resolve=>requestAnimationFrame(resolve));
function installGate() {
  if (document.getElementById('browser-native-surfaces')) return;
  const style=document.createElement('style'); style.id='browser-native-surfaces';
  style.textContent=`html[data-native-cover] :is(${selector}),html[data-native-cover] dialog::backdrop {opacity:0!important;pointer-events:none!important}`;
  document.head.append(style);
}
export function paneRect(stage) {
  const r=stage.getBoundingClientRect();
  if (!stage.isConnected || !stage.checkVisibility({visibilityProperty:true}) || r.width<2 || r.height<2 ||
    r.left<-.5 || r.top<-.5 || r.right>innerWidth+.5 || r.bottom>innerHeight+.5) return null;
  for (let p=stage.parentElement;p && p!==document.body;p=p.parentElement) {
    const css=getComputedStyle(p), clip=p.getBoundingClientRect();
    if (css.overflowX!=='visible' && (r.left<clip.left-.5 || r.right>clip.right+.5) ||
      css.overflowY!=='visible' && (r.top<clip.top-.5 || r.bottom>clip.bottom+.5)) return null;
  }
  return [r.left,r.top,r.width,r.height];
}
export function createNativePane({stage,frame,mount,retryPair,report,refresh,input,onUse}) {
  const paneId=`browser-${++paneNumber}`;
  let core, ticket='', sid='', mounted=false, mountVersion=0, desired, binding, epoch, generation, raf, version=0, busy=false, again=false;
  let picking=false, last='', sent=0, frozen=false, covered=false, opener, dragPoint, freezeError=null, listeners, observer;
  // The document this interface cannot draw, as with a protected video.
  let page=null, above=false, held=false, gone=false, opaque;
  const failures=new Map();
  const still=document.createElement('img'); still.className='browser-still'; still.alt=''; still.draggable=false;
  function gate(on) {
    if (on) gating.add(paneId); else gating.delete(paneId);
    document.documentElement.toggleAttribute('data-native-cover',gating.size>0);
  }
  function clearStill() { still.removeAttribute('src'); still.remove(); frame.inert=false; frozen=false; }
  function offer(visible, rect=[0,0,0,0], canvas) {
    const pickGeneration=visible && picking && !canvas?.parked ? generation : null;
    const key=JSON.stringify([binding,epoch,visible,rect,pickGeneration,canvas]); if (last===key) return Promise.resolve();
    last=key; const seq=sent=nextSequence(), tab=binding, e=epoch;
    if (visible) above=true;
    return core.invoke('native_pane_layout',{paneId,ticket,binding:tab,epoch:e,seq,rect,visible,canvas,pickGeneration}).then(applied=>{
      if (sent===seq && binding===tab && epoch===e && applied!==seq) throw new Error('Layout not applied');
    }).finally(()=>{ if (sent===seq) above=visible; });
  }
  // Leaving the tabs for the canvas is animated: the page freezes first, as under a menu.
  const docked={ lift() { if (!above) return true; held=true; schedule(); return false; } };
  function detach(keep=false) {
    version++; if (raf) cancelAnimationFrame(raf); raf=0;
    if (binding) void offer(false).catch(()=>{});
    page?.close(keep); page=null; pages.delete(docked); held=gone=false;
    binding=null; last=''; covered=false; gate(false); if (!keep) clearStill();
    listeners?.abort(); observer?.disconnect(); dragPoint=null; freezeError=null; opener=null;
  }
  const releaseTicket=t=>{ if (t) void core.invoke('native_pane_mount',{sessionId:'',paneId,ticket:t}).catch(()=>{}); };
  function relinquish(keep=false) {
    ++mountVersion; detach(keep); mounted=false; sid='';
    releaseTicket(ticket); ticket='';
  }
  function fail(code,alreadyLogged=false,error) {
    if (!sid) return;
    failures.set(sid,{reason:code,key:nativeBrowserErrorKey(error)});
    if (!alreadyLogged) void report(sid,code);
    relinquish(); refresh();
  }
  function schedule() { if (binding && !raf) raf=requestAnimationFrame(()=>{ raf=0; void reconcile(); }); }
  // A modal backdrop owns the entire window, even outside the dialog box.
  const coveredAt=([x,y,w,h],own)=>[...document.querySelectorAll('dialog:modal,[aria-modal=true]')].some(n=>n.checkVisibility({visibilityProperty:true})) || (!own && dragPoint && dragPoint[0]>=x && dragPoint[0]<x+w && dragPoint[1]>=y && dragPoint[1]<y+h) ||
    [...document.querySelectorAll(selector)].some(n=>!n.contains(stage) && n.checkVisibility({visibilityProperty:true}) && [...n.getClientRects()].some(r=>
      r.width>0 && r.height>0 && r.left<x+w && r.right>x && r.top<y+h && r.bottom>y));
  function watch() {
    installGate(); listeners=new AbortController(); const opts={capture:true,signal:listeners.signal};
    for (const event of ['scroll','resize','toggle','transitionend','animationend']) window.addEventListener(event,schedule,opts);
    window.addEventListener('dragover',e=>{ dragPoint=[e.clientX,e.clientY]; schedule(); },opts);
    for (const event of ['dragend','drop','blur','dragleave']) window.addEventListener(event,()=>{ dragPoint=null; schedule(); },opts);
    window.addEventListener('focusin',e=>{ if (!e.target.closest?.(selector)) opener=e.target; },opts);
    observer=new MutationObserver(schedule); observer.observe(document.body,{subtree:true,childList:true,attributes:true,
      attributeFilter:['class','style','open','hidden','aria-expanded']});
    if (!stage.closest('.canvas')) { pages.add(docked); return gate(true); }
    page=createCanvasPage({stage,frame,name:binding,isPicking:()=>picking,opaque:()=>opaque===generation,input,onUse,
      place:(rect,canvas)=>offer(true,rect,canvas),
      reachable:()=>{ const rect=!document.hidden && paneRect(stage); return rect && !coveredAt(rect,page?.dragging) ? rect : null; }});
    window.addEventListener('studio:browser-canvas',({detail})=>{
      if (detail?.binding!==binding || detail.epoch!==epoch) return;
      if (detail.kind==='native') { opaque=generation; schedule(); } else page.drive(detail);
    },opts);
  }
  async function reconcile() {
    if (busy) { again=true; return; }
    if (!binding) return;
    if (page) return page.settle().catch(error=>{ if (page) fail('layout',false,error); });
    // Back from the canvas, the page waits for the end of the animation.
    if (document.documentElement.classList.contains('is-switching') && !held) return void setTimeout(schedule,60);
    const v=version, valid=()=>v===version && !!binding && mounted;
    busy=true;
    try {
      const rect=!document.hidden && paneRect(stage);
      if (!rect) { await offer(false); if (valid()) { gate(false); if (held) gone=true; else clearStill(); } return; }
      // Back in the tabs, behind the picture taken on the way out.
      if (gone) held=gone=false;
      // Native HWNDs sit above the DOM. Freeze during a dock drag/resize
      // even before the pointer enters this surface, or it can swallow drop/input.
      const overlap=held || !!stage.closest('.dock-workspace.is-dragging,.dock-workspace.is-resizing') || coveredAt(rect);
      covered=overlap;
      if (overlap && !frozen && !freezeError) {
        gate(true);
        try {
          const {data}=await core.invoke('native_pane_freeze',{binding,epoch,paneId,ticket});
          if (!valid()) return;
          still.src='data:image/png;base64,'+data; await still.decode();
        } catch (error) {
          if (valid()) {
            clearStill(); freezeError=nativeBrowserErrorKey(error) || 'browser.previewUnavailable'; frame.inert=true;
            await offer(false); if (valid()) { gate(false); refresh(); }
          }
          return;
        }
        if (!valid()) return;
        frame.append(still); await tick(); await tick(); if (!valid()) return;
        frame.inert=true; await offer(false); if (!valid()) return;
        frozen=true; gate(false);
      } else if (!overlap) {
        frame.inert=false; gate(false); await offer(true,rect); if (!valid()) return;
        if (freezeError) { freezeError=null; refresh(); }
        if (frozen) { clearStill(); if (document.activeElement===document.body && opener?.isConnected) opener.focus({preventScroll:true}); }
      }
    } catch (error) {
      if (valid()) { try { await offer(false); } catch { /* Lost/stale binding: unmount below. */ } if (valid()) fail('layout',false,error); }
    }
    finally { busy=false; if (again) { again=false; schedule(); } }
  }
  const api={
    mount(id,retry=false) {
      desired=id;
      if (sid && sid!==id) relinquish();
      if (!id || failures.has(id) || sid===id) return;
      core=nativeCore(window);
      if (!core) { failures.set(id,{reason:'bridge'}); void report(id,'bridge'); refresh(); return; }
      sid=id;
      const attempt=++mountVersion, current=()=>attempt===mountVersion;
      void (async()=>{
        if (!current()) return;
        let code='mount';
        try {
          if (retry) { code='pairing'; await retryPair(id); if (!current()) return; }
          code='mount';
          const fresh=await core.invoke('native_pane_mount',{sessionId:id,paneId});
          if (!current()) { releaseTicket(fresh); return; }
          ticket=fresh;
          if (!ticket) throw Error();
          code='pairing';
          await mount(id,ticket); if (!current()) return;
          mounted=true; refresh();
        } catch (error) { if (current()) fail(code,false,error); }
      })();
    },
    retry(id) {
      if (id && desired===id && failures.delete(id)) api.mount(id,true);
    },
    state(s) {
      const tab=mounted && s.transport==='native' && s.binding;
      if (binding && (binding!==tab || epoch!==s.epoch || !page && generation!==s.generation)) detach();
      if (tab && !binding) { binding=tab; epoch=s.epoch; generation=s.generation; watch(); }
      else if (page) generation=s.generation;
      schedule();
    },
    picker(active) { if (picking!==active) { picking=active; schedule(); } },
    /** `keep` leaves the last picture in place, for a panel that will come back. */
    release(keep) { desired=null; picking=false; relinquish(keep); },schedule,
    unavailable(code) { if (mounted) fail(code,true); },
    get pending() { return !!sid && !mounted; },
    get reason() { return failures.get(desired)?.reason; },
    get errorKey() { return failures.get(desired)?.key || freezeError; },
    get local() { return mounted; },
    get pickTicket() { return mounted ? ticket : undefined; },
    /** On the canvas: its window is the one in use. */
    get used() { return !!page?.used; },
    /** Gives the page the mouse made on its image. */
    send(events) { return core.invoke('native_pane_input',{binding,epoch,paneId,ticket,events}).catch(()=>{}); },
    get blocked() { return !page && (covered || frozen); },
  };
  return api;
}
