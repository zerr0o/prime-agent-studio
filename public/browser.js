import { browserOrigin, LOCAL_FILES, normalizeBrowserAddress } from './browser-address.js';
import { createBrowserDirectory, createBrowserFeed, createBrowserSessionMenu } from './browser-session-menu.js';
import { createNativePane, nativeCore } from './browser-native.js';
import { createAfar } from './browser-afar.js';
import { createDevicePane, seesPages, soundless } from './browser-device.js';
import { createSiteTools } from './browser-site.js';
import { t as tr, bindText, bindAttribute } from './i18n.js';

export function browserReference(item, url) {
  try {
    const parsed = new URL(url);
    url = /^(?:https?|file):$/.test(parsed.protocol) ? browserOrigin(parsed) + parsed.pathname : '';
  } catch { url = ''; }
  const label = item.name ? `${item.role} « ${item.name} »` : item.role;
  return { source: 'browser', name: `${item.ref} · ${label}`, description: url,
    token: `[${tr('browser.element')} ${item.ref} · ${label} · ${url}]` };
}
/** Ends an independent browser with its window. On the PC, only a pane of the main window may ask. */
export async function endBrowser(api, sessionId) {
  const core=nativeCore(window);
  if (!core) return api('/api/browser/end',{method:'POST',body:{sessionId}});
  const paneId='browser-end', ticket=await core.invoke('native_pane_mount',{sessionId,paneId});
  try { for (const route of ['mount','end']) await api(`/api/browser/${route}`,{method:'POST',body:{sessionId,ticket}}); }
  finally { await core.invoke('native_pane_mount',{sessionId:'',paneId,ticket}); }
}
const siteOf=url=>{ try { return browserOrigin(new URL(url)); } catch { return ''; } };
let paneNumber=0;
/** The Windows application, or another device that has full control of it. */
export const showsPages = readOnly => window.__PRIME_STUDIO_DESKTOP__ === true || !readOnly && seesPages();
/** `free`: an independent browser, tied to no conversation and closed to the agents.
    `afar`: the pages of this PC shown on other devices. */
export function createBrowserViewer({ api, getContext, icon, toast, onPick, free=false, fresh=false, onState, feed=createBrowserFeed(api), afar }) {
  const root = document.createElement('section');
  root.className = 'browser-panel';
  bindAttribute(root, 'aria-label', () => tr('browser.label'));
  if (!showsPages(getContext().readOnly)) {
    root.classList.add('browser-notice');
    bindText(root, () => tr('browser.desktopOnly'));
    return { root, sync() {}, leave() {}, dispose() { root.remove(); } };
  }
  let sid, stream, away = false, kept = false, ready = false, state = {}, refsOn = true, picking = false, hit, seq = 0;
  let choosing = false;
  const remote = seesPages();
  root.innerHTML = `<div class="browser-strip"><div role="tablist" class="browser-tab-list"></div></div><form class="browser-row browser-nav"><label class="browser-url"><input type="text" inputmode="url" autocomplete="off" spellcheck="false" dir="ltr"></label></form>
    <div class="browser-row browser-tools"><span class="browser-status" role="status"><i></i><span></span></span></div>
    <div class="browser-approval" hidden></div><div class="browser-stage"><div class="browser-empty"></div><div class="browser-frame" hidden><button type="button" class="browser-picker" hidden></button></div></div>
    <footer class="browser-foot"><span></span><output></output></footer>`;
  const $ = (s) => root.querySelector(s);
  const nav = $('form'), field = $('input'), tools = $('.browser-tools'), empty = $('.browser-empty'),
    frame = $('.browser-frame'), stage = $('.browser-stage'), input = $('.browser-picker'),
    approval = $('.browser-approval'), status = $('.browser-status');
  const label = (n, key) => bindAttribute(n, 'aria-label', () => tr(key));
  label(field, 'browser.url'); label(input, 'browser.keys');
  bindAttribute(field, 'placeholder', () => tr('browser.url'));
  const message = document.createElement('p');
  empty.append(icon('globe'), message);
  const foot = $('.browser-foot span'); foot.append(icon('monitor'), document.createElement('span'));
  function button(parent, key, glyph, click, text = false) {
    const b = document.createElement('button'); b.type = 'button'; b.dataset.action = key;
    const title = () => tr(`browser.${key}`);
    bindAttribute(b, 'title', title); bindAttribute(b, 'aria-label', title);
    if (glyph) b.append(icon(glyph));
    if (text) { const l = document.createElement('span'); bindText(l, title); b.append(l); }
    b.onclick = click; parent.append(b); return b;
  }
  const write = () => !!sid && sid === getContext().sessionId && !getContext().readOnly;
  async function post(route, body, silent = false) {
    if (!write()) return;
    const owner = stream;
    try { return await api(`/api/browser/${route}`, { method: 'POST', body: { sessionId: sid, ...(free && {ticket:native.pickTicket}), ...body } }); }
    catch (e) { if (!silent && owner === stream) toast(e.message, true); }
  }
  let mountable=false, lastOverlay='', wantedOverlay, paintingOverlay=false;
  const native=remote ? createDevicePane({stage,frame,api,fresh,onUse:()=>follow(),refresh:()=>{ update(); paint(); },
    may:()=>state.control==='user',refused:at=>native.used ? void follow(at) : showHint()}) : createNativePane({stage,frame,
    retryPair:id=>api('/api/browser/native-retry',{method:'POST',body:{sessionId:id}}),
    mount:(id,ticket)=>api('/api/browser/mount',{method:'POST',body:{sessionId:id,ticket}}),input:mouse,onUse:()=>follow(),
    report:(id,reason)=>api('/api/browser/native-report',{method:'POST',body:{sessionId:id,reason}}).catch(()=>{}), refresh:()=>{ update(); paint(); }});
  const blocked=()=>!ready || !native.local || state.transport!=='native' || !!state.nativeReason;
  function syncOverlay() {
    if (free || remote || blocked() || !state.binding || !write()) return;
    const data={binding:state.binding,epoch:state.epoch,generation:state.generation,refs:refsOn,hit:picking && hit?.ref || null};
    const key=JSON.stringify([data,state.refs?.map(r=>r.ref),state.lastAction?.ref,state.control]);
    if (key===lastOverlay) return; lastOverlay=key; wantedOverlay={data,s:stream};
    if (!paintingOverlay) void (async()=>{
      paintingOverlay=true;
      try { while(wantedOverlay) { const {data,s}=wantedOverlay; wantedOverlay=null; if (s===stream) await post('overlay',data,true); } }
      finally { paintingOverlay=false; }
    })();
  }
  const strip=$('.browser-tab-list'); label(strip,'browser.tabs');
  const named = tab => tab.title || (tab.url && tab.url!=='about:blank' ? tab.url : tr('browser.newTab'));
  let stripKey, focusAddress=false;
  async function tabAction(action,id) {
    if (!ready || !write() || blocked()) return;
    if (action==='select' && id===state.activeTab || action==='close' && !id) return;
    const owner=stream; focusAddress=action==='new';
    if (!await post(`tab-${action}`,id ? {id} : {}) && stream===owner) focusAddress=false;
  }
  const add=button(strip.parentElement,'newTab','plus',()=>tabAction('new'));
  function paintTabs(unavailable) {
    const items=state.tabs || [], active=state.activeTab, disabled=!ready || !write() || unavailable;
    add.disabled=disabled;
    const key=JSON.stringify([items,active,disabled]); if (stripKey===key) return; stripKey=key;
    const oldFocus=strip.contains(document.activeElement), focusedId=document.activeElement?.closest('[data-tab-id]')?.dataset.tabId;
    strip.replaceChildren();let selected, restore;
    for (const tab of items) {
      const wrap=document.createElement('span'); wrap.className='browser-tab'; wrap.dataset.tabId=tab.id; wrap.setAttribute('role','presentation');
      const main=document.createElement('button'), title=document.createElement('span'), close=document.createElement('button');
      main.type=close.type='button';main.setAttribute('role','tab');main.setAttribute('aria-selected',String(tab.id===active));
      main.setAttribute('aria-controls',stage.id);main.tabIndex=tab.id===active?0:-1;main.disabled=disabled;
      const retired=tab.evicted && tab.id!==active;
      const tabLabel=()=>retired ? `${tr('browser.reopen')} · ${named(tab)}` : named(tab);
      title.className='browser-tab-title'; const globe=icon('globe'); globe.classList.add('browser-tab-icon');
      main.append(globe,title);bindText(title,tabLabel);bindAttribute(main,'title',tabLabel);
      close.className='browser-tab-close';close.tabIndex=tab.id===active?0:-1;close.disabled=disabled;close.append(icon('x'));
      const closeName=()=>tr('browser.closeTab',{title:named(tab)});bindAttribute(close,'aria-label',closeName);bindAttribute(close,'title',closeName);
      main.onclick=()=>tabAction(retired ? 'reopen' : 'select',tab.id);close.onclick=()=>tabAction('close',tab.id);
      wrap.onmousedown=e=>{ if (e.button===1) e.preventDefault(); };
      wrap.onauxclick=e=>{ if (e.button===1) { e.preventDefault(); e.stopPropagation(); if (!disabled) void tabAction('close',tab.id); } };
      main.onkeydown=e=>{ const i=items.indexOf(tab), n=items.length;
        if(e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
        if(e.key==='Delete') { e.preventDefault(); void tabAction('close',tab.id);return; }
        const j={ArrowLeft:(i+n-1)%n,ArrowRight:(i+1)%n,Home:0,End:n-1}[e.key]; if(j===undefined)return;
        e.preventDefault();e.stopPropagation();strip.children[j].firstChild.focus();if (!items[j].evicted) void tabAction('select',items[j].id);
      };
      wrap.append(main,close);strip.append(wrap);if(tab.id===active)selected=main;if(tab.id===focusedId)restore=main;
    }
    if (oldFocus) (restore||selected||add).focus({preventScroll:true});
    if (selected) {
      const r=selected.parentElement.getBoundingClientRect(),s=strip.getBoundingClientRect();
      if(r.left<s.left)strip.scrollLeft+=r.left-s.left;else if(r.right>s.right)strip.scrollLeft+=r.right-s.right;
    }
  }
  stage.id=`browser-stage-${++paneNumber}`; stage.setAttribute('role','tabpanel'); label(stage,'browser.frame');
  // The label of the address holds a button too: it stands for the field alone.
  field.id=`browser-url-${paneNumber}`; field.parentElement.htmlFor=field.id;
  const actions = ['back','forward','reload'].map((action,i) => button(nav, action,
    ['arrow-left','arrow-right','refresh'][i], () => post('navigate', { action, tabId:state.activeTab })));
  nav.append(field.parentElement);
  const mute = !soundless && (free || remote) && button(nav,'mute','speaker',()=>remote && !state.muted ? native.mute() : post('mute',{muted:!state.muted}));
  // A field of the page in a frame of another site is not known here: its keyboard is asked for.
  const keys = remote && button(nav,'keyboard','keyboard',()=>native.keyboard());
  if (keys) keys.onmousedown=e=>e.preventDefault();
  const site = createSiteTools({api,button,icon,toast,native,remote,nav,field,after:approval,
    post:(route,body)=>post(route,{ticket:native.pickTicket,...body}),
    link:(route,about)=>`/api/browser/${route}?${new URLSearchParams({sessionId:sid,ticket:native.pickTicket,...about})}`});
  tools.hidden = free; root.classList.toggle('is-device',remote);
  const addressError=document.createElement('span'); addressError.className='browser-address-error';
  addressError.id=`browser-address-error-${paneNumber}`; addressError.setAttribute('role','status');
  field.setAttribute('aria-describedby',addressError.id); field.after(addressError);
  bindText(addressError,()=>tr('browser.invalidAddress'));
  function invalidAddress(value) { field.setAttribute('aria-invalid',String(value)); addressError.hidden=!value; }
  let typing=false;
  invalidAddress(false); field.oninput=()=>{ typing=true; invalidAddress(false); };
  nav.onsubmit=e=>{ e.preventDefault(); if (field.disabled) return;
    const url=normalizeBrowserAddress(field.value); invalidAddress(!url);
    if (url) { typing=false; field.value=url; if (remote) field.blur(); void post('navigate',{url}); }
  };
  const refreshRefs = () => api(`/api/browser/snapshot?${new URLSearchParams({ sessionId: sid })}`).catch(e => toast(e.message, true));
  const refs = button(tools,'refs','hash', () => { refsOn = !refsOn; paint(); if (refsOn) void refreshRefs(); }, true);
  const pick = button(tools,'pick','crosshair', () => { setPick(!picking); if (picking) { if (!state.refs?.length) void refreshRefs(); input.focus(); } }, true);
  const back = button(empty,'showHere',null,() => afar.takeBack(sid),true);
  const retry = button(empty,'retry',null,() => { native.retry(sid); update(); paint(); },true);
  const reopen = button(empty,'reopen',null,() => tabAction('reopen',state.activeTab),true);
  const control = button(tools,'take','hand', () => { borrowed=false; refusal.remove(); void setControl(state.control === 'user' ? 'agent' : 'user'); }, true);
  // Less of a small screen for the buttons, more for the page.
  if (remote) {
    tools.hidden=true;
    const hold=document.createElement('div'); hold.className='browser-tools browser-hold'; strip.parentElement.append(hold);
    if (!free) hold.append(control);
    button(hold,'fullscreen','fit',()=>void (document.fullscreenElement ? document.exitFullscreen() : root.requestFullscreen()).catch(()=>{}));
  }
  const setControl=(owner,more)=>post('control',{tabId:state.activeTab,control:owner,...more},!!more);
  let hintTimer;
  function clearHint() { clearTimeout(hintTimer); control.classList.remove('browser-control-hint'); }
  function hint(e) {
    if (!native.local || native.blocked || control.disabled || state.control!=='agent' ||
      !state.binding || state.binding!==e.detail?.binding || state.epoch!==e.detail.epoch) return;
    if (native.used) void follow(e.detail); else showHint();
  }
  function showHint() {
    clearHint(); void control.offsetWidth; control.classList.add('browser-control-hint');
    hintTimer=setTimeout(clearHint,matchMedia('(prefers-reduced-motion: reduce)').matches ? 1500 : 1200);
  }
  window.addEventListener('studio:browser-control-hint',hint);
  // On the canvas, the page of the window in use is the user's, and its agent's again once the
  // user goes elsewhere. An agent at work in it keeps it: a click there says so, where it is.
  let borrowed=false, borrowing, asked;
  const onScreen=({x,y})=>{ const r=stage.getBoundingClientRect(), zoom=r.width/stage.offsetWidth; return [r.left+x*zoom,r.top+y*zoom]; };
  async function follow(click) {
    if (!native.used) {
      asked=null; refusal.remove();
      if (borrowed) { borrowed=false; await setControl('agent',{}); }
      return;
    }
    if (free || state.control!=='agent' || control.disabled || asked===state.binding && !click) return;
    asked=state.binding;
    borrowing=setControl('user',{borrow:true});
    if (await borrowing) {
      borrowed=true;
      if (!native.used) void follow();
      else if (click) remote ? native.tap(click) : void native.send([[0x201,1],[0x202,0]].map(([kind,keys])=>({kind,keys,data:0,at:[click.x,click.y],corner:onScreen(click)})));
    } else if (click) refuse(click);
  }
  /** The mouse made on the image of the page. */
  async function mouse(events) {
    await borrowing;
    const press=events.find(event=>event.kind===0x201);
    if (state.control==='user' || borrowed) return native.send(events);
    if (press) await follow({x:press.at[0],y:press.at[1]});
  }
  // The address of a link, until its page can be opened here.
  let link=null;
  async function openLink() {
    if (!link || blocked() || !write()) return;
    const {url,until}=link; link=null;
    const next=Date.now()<until && await post('tab-new',{url});
    // For the user to read: the agent has the page back as soon as it needs it.
    if (next?.control==='agent' && !native.used) await post('control',{tabId:next.activeTab,control:'user',borrow:true},true);
  }
  const refusal=document.createElement('div'), refusalText=document.createElement('p');
  refusal.className='browser-refusal'; refusal.setAttribute('role','status'); refusal.append(refusalText);
  bindText(refusalText,()=>tr('browser.agentInPage'));
  button(refusal,'takeOver','hand',()=>control.click(),true);
  let refusalTimer;
  // At the size of the screen: readable at every zoom.
  function refuse({x,y}) {
    const [left,top]=onScreen({x,y});
    refusal.style.left=`${Math.min(left,innerWidth-250)}px`; refusal.style.top=`${Math.min(top,innerHeight-90)}px`;
    document.body.append(refusal); clearTimeout(refusalTimer); refusalTimer=setTimeout(()=>refusal.remove(),4000);
  }
  function setPick(value) { picking = value; hit = null; ++seq; paint(); }
  async function describe(item, id) {
    if (!item?.ref || !picking || id !== seq || !write()) return;
    const generation = state.generation;
    if (item.generation !== undefined && item.generation !== generation) return;
    const result = await post('describe-picked', {tabId:state.activeTab,generation,ref:item.ref,ticket:native.pickTicket});
    // Never use an unverified AX name for a fallback. Only the server knows
    // whether that label or its painted pixels can contain editable data.
    if (id !== seq || !picking || !write() || result?.ref !== item.ref) return;
    const reference = browserReference(result, result.url);
    const card = result.card || {fallback:true,ref:result.ref,role:result.role,name:result.name,url:reference.description};
    if (onPick(sid, {...reference,card})) setPick(false);
  }
  async function choose(pt, item) {
    if (choosing || !picking || blocked() || native.blocked) return;
    choosing = true;
    const id = ++seq;
    try {
      if (pt) item = await post('pick', {...pt,tabId:state.activeTab});
      await describe(item, id);
    } finally { choosing = false; }
  }
  function nativePick(event) {
    const p = event.detail;
    if (!p || p.binding !== state.binding || p.epoch !== state.epoch || p.generation !== state.generation) return;
    void choose({x:p.x,y:p.y});
  }
  window.addEventListener('studio:browser-pick',nativePick);
  // On the canvas, the page is under this button.
  input.onclick=e=>{
    const r=stage.getBoundingClientRect(), zoom=r.width/stage.offsetWidth;
    if (e.detail) void choose({x:(e.clientX-r.x)/zoom,y:(e.clientY-r.y)/zoom});
  };
  function resize() {
    $('output').textContent=native.local ? `${stage.clientWidth} × ${stage.clientHeight}` : '';
    native.schedule();
  }
  const observer = new ResizeObserver(resize); observer.observe(stage);
  function paint() {
    const selected = state.tabs?.find(tab => tab.id === state.activeTab);
    const evicted = selected?.evicted === true;
    const page = !evicted && !!state.url && state.url!=='about:blank', user = state.control === 'user', ro = getContext().readOnly;
    const mode = sid && !ready ? 'connecting' : !page ? 'idle' : user ? 'user' : 'agent';
    bindText(foot.lastChild, () => tr(state.hiddenAction ? 'browser.paneRequired' : 'browser.native'));
    status.dataset.mode = mode; bindText(status.lastElementChild, () => tr(`browser.${mode}`));
    native.state(ready && page && !blocked() ? state : {});
    const unavailable=blocked();
    paintTabs(unavailable);
    // What the PC lacks is not what a device waits for: it says so itself.
    const reason=native.reason || !remote && state.nativeReason;
    const why=()=>tr('browser.nativeUnavailable',{reason:tr(`browser.reason.${reason}`)});
    const lent=!!sid && !!afar?.shows(sid);
    bindText(message, () => !sid ? tr('browser.session') : lent ? tr('browser.onDevice') : native.errorKey ? tr(native.errorKey) : reason ? why() : unavailable ?
      tr(ro ? 'browser.desktopOnly' : 'browser.connecting') :
      evicted ? tr({policy:'browser.policyClosed',restart:'browser.restartClosed'}[selected.evictionReason] || 'browser.memoryClosed') : tr(state.missing ? 'browser.fileUnavailable' : free ? 'browser.freeEmpty' : 'browser.empty'));
    // Coming back, it stays as it was left until its page answers.
    const same=(kept || native.holding) && !native.reason && !lent;
    frame.hidden = !page || unavailable && !same || !!native.errorKey; empty.hidden = !frame.hidden;
    back.hidden=!lent || ro;
    retry.hidden=!sid || !native.reason || ro;
    if (remote) bindText(retry.lastChild,()=>tr(['ask','taken','pc'].includes(native.reason) ? 'browser.showHere' : 'browser.retry'));
    reopen.hidden=!evicted || unavailable || ro;
    if (document.activeElement !== field) typing=false;
    if (!typing) field.value = (evicted ? selected.url : page ? state.url : state.missing) || '';
    field.disabled = !sid || ro || evicted || unavailable || (page && !user);
    actions[0].disabled = field.disabled || !user || !selected?.canGoBack;
    actions[1].disabled = field.disabled || !user || !selected?.canGoForward;
    actions[2].disabled = field.disabled || !page;
    refs.disabled = !page || unavailable; control.disabled = !ready || (!page && !selected?.canGoBack && !selected?.canGoForward) || ro || unavailable;
    pick.disabled=control.disabled || !page;
    native.picker(picking && !pick.disabled);
    refs.setAttribute('aria-pressed', String(refsOn)); pick.setAttribute('aria-pressed',String(picking));
    const cLabel = () => tr(`browser.${user ? 'release' : 'take'}`);
    bindText(control.lastChild,remote ? () => tr(user ? 'browser.giveBack' : 'browser.takeOver') : cLabel); bindAttribute(control,'title',cLabel); bindAttribute(control,'aria-label',cLabel);
    control.dataset.owner=user ? 'user' : 'agent';
    if (user || control.disabled) { clearHint(); refusal.remove(); }
    if (mute) {
      const muted=!!state.muted || remote && native.muted, key=muted ? 'browser.unmute' : 'browser.mute';
      mute.hidden=!page || unavailable; mute.setAttribute('aria-pressed',String(muted)); mute.dataset.playing=String(!!state.playing);
      mute.replaceChildren(icon(muted ? 'speaker-muted' : 'speaker'));
      for (const name of ['title','aria-label']) bindAttribute(mute,name,()=>tr(key));
    }
    if (keys) { keys.hidden=!page || unavailable || !user; keys.setAttribute('aria-pressed',String(native.typing)); }
    if (ready) onState?.({title:named(selected || {}),playing:!!state.playing,muted:!!state.muted,page});
    input.hidden = pick.disabled || !picking;
    const p = state.pendingApproval;
    approval.hidden = !p;
    if (p && (approval.dataset.id !== p.id || approval.dataset.ro !== String(ro))) {
      approval.replaceChildren(); const title = document.createElement('strong');
      bindText(title, () => tr(p.fresh ? 'browser.freshDomain' : 'browser.newDomain', {host:p.host===LOCAL_FILES ? tr('browser.localFiles') : p.host})); approval.append(title);
      for (const choice of ['once','always','deny']) button(approval,choice,null,() => post('approval',{id:p.id,choice}),true).disabled = ro;
      approval.dataset.id = p.id; approval.dataset.ro = String(ro);
    }
    site.paint(state,{place:[sid,page ? siteOf(state.url) : ''],ro});
    resize(); syncOverlay(); void follow(); void openLink();
  }
  let readOnly, previousEligibility;
  function update() {
    if (away) return;
    const ctx = getContext();
    // The network of the device went away: the page is still there when it comes back.
    if (remote && sid && !ctx.online) return;
    const next = ctx.online && !ctx.unavailable ? ctx.sessionId : null;
    const eligible=!!next && mountable && !ctx.readOnly && !afar?.shows(next);
    const changed=ctx.readOnly!==readOnly || eligible!==previousEligibility;
    readOnly=ctx.readOnly; previousEligibility=eligible;
    native.mount(eligible ? ctx.sessionId : null);
    // Subscribe after pairing so an old pre-mount error cannot undo a successful Retry.
    if (next === sid && !!stream===!!(next && !native.pending)) { if (changed) setPick(false); return; }
    unwatch(); lastOverlay=''; wantedOverlay=null;
    if (!kept || next!==sid) {
      kept=false; clearHint(); invalidAddress(false); native.state({}); sid = next; focusAddress=false; ready = false; state = {}; field.value = ''; setPick(false);
    }
    if (!sid || native.pending || free && !native.local) return;
    stream = {
      ticket: () => free ? native.pickTicket : undefined,
      state(nextState) {
        const switched=nextState.activeTab!==state.activeTab;
        if(switched){clearHint();invalidAddress(false);field.value='';picking=false;hit=null;++seq;}
        if (state.control==='user' && nextState.control==='agent') borrowed=false;
        if (nextState.url !== state.url || nextState.generation !== state.generation) { hit = null; ++seq; }
        state = nextState; ready = true; kept = false;
        if (remote) native.taken(state.afar);
        if (native.local && (state.nativeReason || state.transport!=='native')) native.unavailable(state.nativeReason || 'binding');
        if (typeof state.enabled === 'boolean' && !free) setBrowserPermission(sid, state.enabled); paint();
        if (switched && focusAddress && !field.disabled) { focusAddress=false; field.focus(); }
        // Just added by the user, who has not gone on to write somewhere else.
        if (fresh && !field.disabled) { fresh=false; if (!document.activeElement?.matches('input,textarea')) field.focus({preventScroll:true}); }
      },
      shortcut(key) {
        if (!native.local || native.blocked || !write() || state.control !== 'user') return;
        if (key.binding === state.binding && key.epoch === state.epoch) shortcut(key.action);
      },
      lost() { ready = false; setPick(false); },
    };
    feed.watch(sid,stream);
  }
  function unwatch() { if (stream) feed.unwatch(sid,stream); stream = null; }
  function shortcut(action) {
    if (action === 'new') void tabAction('new');
    else if (action === 'close') void tabAction('close',state.activeTab);
    else if (action === 'address' && !field.disabled) { field.focus(); field.select(); }
    else if (action === 'nextTab' || action === 'prevTab') {
      // Cycling never recreates an evicted controller or grants page input.
      const tabs=state.tabs?.filter(t=>!t.evicted) || [];
      const i=tabs.findIndex(t=>t.id===state.activeTab);
      if (i>=0 && tabs.length>1) {
        const tab=tabs[(i + tabs.length + (action==='nextTab' ? 1 : -1)) % tabs.length];
        strip.querySelector(`[data-tab-id="${CSS.escape(tab.id)}"] [role=tab]`)?.focus({preventScroll:true});
        void tabAction('select',tab.id);
      }
    } else if (action==='back' || action==='forward' || action==='reload') actions[['back','forward','reload'].indexOf(action)].click();
  }
  // Cancel every stage of a side click; request exactly once (on release).
  for (const type of ['mousedown','mouseup','auxclick']) root.addEventListener(type, e => {
    if (e.button!==3 && e.button!==4) return;
    e.preventDefault(); e.stopPropagation();
    if (type==='mouseup') shortcut(e.button===3 ? 'back' : 'forward');
  });
  root.addEventListener('keydown', e => {
    let action;
    if (!e.isComposing && !e.metaKey) {
      if (e.ctrlKey && !e.altKey) {
        if (e.key==='Tab') action=e.shiftKey ? 'prevTab' : 'nextTab';
        else if (!e.shiftKey) action={pagedown:'nextTab',pageup:'prevTab',t:'new',w:'close',l:'address'}[e.key.toLowerCase()];
      } else if (!e.ctrlKey && !e.shiftKey) {
        action=e.altKey ? {ArrowLeft:'back',ArrowRight:'forward'}[e.key] : {BrowserBack:'back',BrowserForward:'forward',F5:'reload'}[e.key];
      }
    }
    if (action) { e.preventDefault(); e.stopPropagation(); if (!e.repeat) shortcut(action); return; }
    if (e.key === 'Escape' && picking) { e.preventDefault(); e.stopPropagation(); setPick(false); pick.focus(); return; }
    if (e.target !== input || !picking || e.isComposing) return;
    if (e.key === 'Enter') { e.preventDefault(); void choose(null, hit); }
    else if (e.key.startsWith('Arrow')) { e.preventDefault(); const items = state.refs || [], i = items.findIndex(r => r.ref === hit?.ref); hit = items[(i + (['ArrowLeft','ArrowUp'].includes(e.key) ? -1 : 1) + items.length) % items.length]; syncOverlay(); }
  });
  const leave=()=>native.release(); window.addEventListener('pagehide',leave);
  document.addEventListener('visibilitychange',native.schedule);
  return { root, sync(allowNative) { away=false; mountable=allowNative; update(); },
    /** Another device takes the page, or gives it back. */
    lend() { update(); paint(); },
    /** Opens the page of a link in a new tab, wherever the browser was shown until then. */
    open(asked) {
      link=asked;
      if (afar?.shows(sid)) afar.takeBack(sid); else if (native.reason) native.retry(sid);
      update(); paint();
    },
    /** Its page is shown in another panel, and will come back: nothing here is lost. */
    leave() {
      if (away) return;
      away=kept=true; unwatch(); clearHint(); setPick(false);
      state={...state,binding:null}; native.release(true); void follow();
    },
    dispose() { site.dispose(); clearHint(); window.removeEventListener('studio:browser-pick',nativePick); window.removeEventListener('studio:browser-control-hint',hint); window.removeEventListener('pagehide',leave); (native.dispose || native.release)(); void follow(); unwatch(); ++seq; observer.disconnect(); document.removeEventListener('visibilitychange',native.schedule); root.remove(); }
  };
}

// Ownership is about visible tool instances, not conversation views. Keep the
// existing owner across dock reorders; only an explicit takeover overrides it.
// Panels out of sight come last in `hosts`: they only own what no other one shows.
export function chooseBrowserOwners(hosts, current = new Map(), preferred = null) {
  const owners = new Map();
  for (const { id, sessionId, unavailable, away } of hosts) {
    if (!sessionId || unavailable) continue;
    if (!owners.has(sessionId) || !away && current.get(sessionId) === id) owners.set(sessionId,id);
  }
  if (preferred && hosts.some(h => !h.unavailable && h.sessionId === preferred.sessionId && h.id === preferred.id))
    owners.set(preferred.sessionId,preferred.id);
  return owners;
}

export function createBrowserPanels({ api, icon, toast, getContext, onPick, getBrowserSessionInfo=()=>null, onSelectBrowserSession, onPageState }) {
  const panels = new Map();
  let owners = new Map(), visible = [], placed = [], link = null;
  const writable=()=>getContext().online && !getContext().readOnly;
  const shows=()=>showsPages(getContext().readOnly);
  const feed=createBrowserFeed(api), directory=createBrowserDirectory({api,feed,eligible:()=>visible.some(h=>!h.free) && writable(),changed:paintMenus});
  function paintMenus() { for (const p of panels.values()) p.menu?.update(); }
  const afar=nativeCore(window) && createAfar({api,feed,changed:()=>{ for (const p of panels.values()) p.viewer?.lend(); }});
  /** `ids`: every browser that has a place, in the tabs or on the canvas. Out of sight, hidden
      tab or other mode, a panel stays as it is: coming back loads nothing again. */
  function sync(hosts, preferred, ids = placed) {
    visible = hosts; placed = ids;
    const away = [...panels].filter(([id]) => ids.includes(id) && !hosts.some(h => h.id === id))
      .map(([id,p]) => ({id,sessionId:p.sessionId,away:true}));
    owners = chooseBrowserOwners([...hosts,...away],owners,preferred);
    // Release every obsolete display ticket before a replacement can mount,
    // including the case where two panels exchange conversations in one turn.
    for (const [id,p] of panels) {
      const target = hosts.find(h => h.id === id && h.host === p.host && h.sessionId === p.sessionId);
      if (target && p.conflict === isConflict(target) && p.shows === shows()) continue;
      if (away.some(h => h.id === id)) { if (owners.get(p.sessionId) !== id) p.viewer?.leave(); continue; }
      p.menu?.dispose(); p.dispose(); panels.delete(id);
    }
    for (const target of hosts) {
      const {id,host,sessionId} = target;
      if (!panels.has(id)) {
        const conflict = isConflict(target);
        if (conflict) {
          const box = document.createElement('section'), label = document.createElement('p'), button = document.createElement('button');
          box.className='browser-panel browser-conflict'; button.type='button'; button.dataset.action='showHere';
          bindText(label,()=>tr('browser.shownElsewhere')); bindText(button,()=>tr('browser.showHere'));
          button.onclick=()=>{ if (writable()) { sync(visible,{id,sessionId}); host.querySelector('.browser-url input')?.focus(); } };
          const strip=document.createElement('div'), content=document.createElement('div'); strip.className='browser-strip'; content.className='browser-conflict-message';
          content.append(label,button); box.append(strip,content); host.append(box);
          panels.set(id,{host,sessionId,conflict,shows:shows(),showHere:button,dispose:()=>box.remove()});
        } else {
          const {free,fresh} = target;
          const viewer = createBrowserViewer({api,feed,afar,icon,toast,onPick,free,fresh,getContext:()=>({...getContext(),sessionId}),onState:s=>onPageState?.(id,s)});
          host.append(viewer.root);
          panels.set(id,{host,sessionId,conflict,shows:shows(),viewer,dispose:()=>viewer.dispose()});
        }
        const p=panels.get(id), strip=host.querySelector('.browser-strip');
        if (strip && !target.free) p.menu=createBrowserSessionMenu({strip,icon,toast,getInfo:getBrowserSessionInfo,
          getSource:()=>panels.get(id)===p ? directory.getSource() : null,
          shownHere:s=>owners.get(s)===id,retargetsLock:s=>visible.some(h=>h.id===id && h.locked && h.sessionId!==s),
          select:async (s,cwd)=>{
            if (!writable() || !await onSelectBrowserSession?.(id,s,cwd)) return;
            sync(visible,{id,sessionId:s});
            panels.get(id)?.host.querySelector('[data-action=browserSessions]:not([hidden])')?.focus({preventScroll:true});
          },
        });
      }
      const p=panels.get(id); p.viewer?.sync(!target.unavailable);
      if (p.showHere) p.showHere.disabled=!writable();
    }
    directory.sync(); paintMenus(); openLink();
  }
  function openLink() {
    if (!link || !visibleFor(link.sessionId)) return;
    const asked=link; link=null; if (Date.now()<asked.until) panels.get(owners.get(asked.sessionId)).viewer?.open(asked);
  }
  const visibleFor=sid=>visible.some(h=>h.id===owners.get(sid));
  function isConflict({id,sessionId,unavailable}) {
    return shows() && !!sessionId && !unavailable && owners.get(sessionId)!==id;
  }
  return {sync,shows:visibleFor,
    /** The page of a link, in the browser of a conversation: as soon as it is there, and never long after. */
    open(sessionId,url) { link={sessionId,url,until:Date.now()+30000}; openLink(); },
    dispose() { sync([],null,[]); directory.dispose(); }};
}

// One binding per editor: late replies must never paint a different conversation.
const optionBindings = new WeakMap();
export function setBrowserPermission(sid, enabled) {
  for (const box of document.querySelectorAll('#allow-browser,[data-cvw="allow-browser"]')) {
    const binding = optionBindings.get(box);
    if (binding?.sid === sid) { binding.version++; box.checked = enabled; }
  }
}
export function paintBrowserOption({ box, view, sessionId, disabled, api, persist, toast }) {
  if (!box) return;
  let b = optionBindings.get(box);
  if (!b || b.sid !== sessionId || b.view !== view) {
    b = { sid: sessionId, view, version: 0 }; optionBindings.set(box,b);
    box.checked = sessionId ? false : !!view?.gen?.browser;
    if (sessionId) api(`/api/browser/state?${new URLSearchParams({sessionId})}`).then(s => {
      if (optionBindings.get(box) === b && !b.version) box.checked = s.enabled === true;
    }).catch(() => {});
    box.onchange = async () => {
      if (box.disabled) return;
      if (!sessionId) { if (view) { view.gen = {...view.gen, browser:box.checked}; persist(); } return; }
      const enabled = box.checked; ++b.version; b.saving = true; box.disabled = true;
      try { await api('/api/browser/permission',{method:'POST',body:{sessionId,enabled}}); setBrowserPermission(sessionId,enabled); }
      catch (e) { if (optionBindings.get(box) === b) box.checked = !enabled; toast(e.message,true); }
      finally { b.saving = false; if (optionBindings.get(box) === b) box.disabled = b.disabled; }
    };
  }
  if (!sessionId) box.checked = !!view?.gen?.browser;
  b.disabled = disabled; box.disabled = disabled || !!b.saving;
}

const actions = { open:'globe', snapshot:'code', click:'crosshair', type:'pencil', press:'terminal', navigate:'compass', screenshot:'monitor' };
export function renderBrowserTool({ t, d, summary, content, status, el, icon, stringify }) {
  const action = t.name?.startsWith('browser_') && t.name.slice(8);
  if (!Object.hasOwn(actions,action)) return false;
  const info = t.details || t.result?.details || {}, a = t.args || {}, ref = info.ref || a.ref || '';
  const params = { url: String(info.url || a.url || '').replace(/^https?:\/\//i,''), count:info.count ?? '…',
    text:String(a.text ?? '').slice(0,100), key:a.key || '', target:ref + (info.name ? ` (${info.name})` : '') };
  const label = () => action === 'navigate' ? tr(`browser.${['back','forward','reload'].includes(a.action) ? a.action : 'reload'}`) : tr(`browser.${action}`,params);
  d.classList.add('browser-card'); summary.replaceChildren(icon(actions[action]),el('strong','tool-name',() => tr('browser.label')),
    el('span','browser-card-label', () => `· ${label()}`), el('span', `tool-status${t.isError ? ' error' : ''}`), icon('chevron','chevron'));
  const marker = summary.querySelector('.tool-status'); bindAttribute(marker,'aria-label', () => status);
  if (t.status === 'done' && !t.isError) marker.append(icon('check')); else bindText(marker, () => status);
  const text = stringify(t.result);
  content.append(el('h4','',() => tr(action === 'snapshot' && !t.isError ? 'browser.tree' : 'ui.resultat_2')));
  content.append(el('pre','browser-result', () => text || tr('ui.en_attente_du_resultat')));
  d.append(content); return true;
}

