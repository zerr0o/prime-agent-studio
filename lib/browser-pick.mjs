// Fixed functions run on one resolved backend node in the private decoration world.
// Never trust AX names alone: they may concatenate field values or hidden labelledby text.
import { stale } from './browser-page.mjs';
import { browserOrigin } from '../public/browser-address.js';

export function pickedUrl(raw) {
  try { const u=new URL(raw); return /^(?:https?|file):$/.test(u.protocol) ? (browserOrigin(u)+u.pathname).slice(0,512) : ''; }
  catch { return ''; }
}
// getNodeForLocation expects document coordinates on some Chromium/WebView builds.
// A native picker event and elementFromPoint both use viewport CSS pixels, even after scroll.
export async function nodeAtPoint(t,x,y) {
  const group='studio-pick-point', {executionContextId}=await t.send('Page.createIsolatedWorld',{frameId:t.frame,worldName:'studio-overlay'});
  try {
    const {result}=await t.send('Runtime.callFunctionOn',{executionContextId,objectGroup:group,timeout:500,
      functionDeclaration:'function(x,y){return document.elementFromPoint(x,y)}',arguments:[{value:x},{value:y}]});
    if (result?.objectId) return (await t.send('DOM.describeNode',{objectId:result.objectId,depth:0})).node.backendNodeId;
  } finally { await t.send('Runtime.releaseObjectGroup',{objectGroup:group}).catch(()=>{}); }
}
function startGuard() {
  globalThis.__studioPickGuard?.end();
  const mark=()=>{ guard.changed=true; }, observer=new MutationObserver(mark);
  const guard=globalThis.__studioPickGuard={changed:false,end() {
    observer.disconnect(); removeEventListener('scroll',mark,true); removeEventListener('resize',mark);
    clearTimeout(timer); delete globalThis.__studioPickGuard; globalThis.__studioDecoration?.resume();
  }};
  globalThis.__studioDecoration?.suspend();
  observer.observe(document,{subtree:true,childList:true,attributes:true,characterData:true});
  addEventListener('scroll',mark,true); addEventListener('resize',mark);
  const timer=setTimeout(()=>guard.end(),5000); // Restore even if the native caller disappears.
  return true;
}
function endGuard() {
  globalThis.__studioPickGuard?.end();
  return this.isConnected && this.ownerDocument===document;
}
function examine(axName) {
  if (!this.isConnected || this.ownerDocument!==document || this.getRootNode()!==document) return null;
  const clean=(s,n)=>String(s||'').slice(0,n*4).replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g,' ')
    .replace(/[?#][^\s]+/g,'').replace(/\s+/g,' ').trim().slice(0,n);
  const fields='input,textarea,select,option,[contenteditable]:not([contenteditable="false" i]),[autocomplete],[role~="textbox" i],[role~="searchbox" i],[role~="combobox" i],[role~="listbox" i],[role~="option" i],iframe,frame,embed,object,video,audio,canvas';
  const r=this.getBoundingClientRect(), dpr=devicePixelRatio, vw=innerWidth, vh=innerHeight;
  const viewportWidth=Math.round(vw*dpr), viewportHeight=Math.round(vh*dpr);
  // Respect scroll-container clipping as well as the viewport. Never scroll to the selection.
  let l=0,t=0,h=vh,w=vw,ancestors=0;
  for (let p=this.parentElement;p;p=p.parentElement) {
    if (++ancestors>80) return null;
    const css=getComputedStyle(p), rect=p.getBoundingClientRect();
    if (css.overflowX!=='visible') { l=Math.max(l,rect.left); w=Math.min(w,rect.right); }
    if (css.overflowY!=='visible') { t=Math.max(t,rect.top); h=Math.min(h,rect.bottom); }
  }
  if (!this.checkVisibility({opacityProperty:true,visibilityProperty:true}) || Math.min(w,r.right)<=Math.max(l,r.left) || Math.min(h,r.bottom)<=Math.max(t,r.top)) return {unavailable:true};
  const x=Math.max(0,Math.floor(Math.max(l,r.left-3)*dpr)), y=Math.max(0,Math.floor(Math.max(t,r.top-3)*dpr));
  const right=Math.min(viewportWidth,Math.ceil(Math.min(w,r.right+3)*dpr)), bottom=Math.min(viewportHeight,Math.ceil(Math.min(h,r.bottom+3)*dpr));
  const crop={x,y,width:right-x,height:bottom-y,viewportWidth,viewportHeight};
  const clip=[x/dpr,y/dpr,right/dpr,bottom/dpr];
  const intersects=b=>b.width>0 && b.height>0 && b.left*dpr<right && b.right*dpr>x && b.top*dpr<bottom && b.bottom*dpr>y;
  const protectedNode=!!this.closest(fields) || this.isContentEditable;
  let protect=protectedNode, unsafe=!globalThis.__studioPickGuard || globalThis.__studioPickGuard.changed ||
    visualViewport?.scale!==1 || visualViewport.offsetLeft!==0 || visualViewport.offsetTop!==0 || document.getAnimations().length>0;
  // Inspect *all* sensitive boxes, not just descendants or pointer hit targets. Fail
  // closed on complex pages. Descendants can overflow an editable parent's box.
  const tree=document.createTreeWalker(document,NodeFilter.SHOW_ELEMENT); let n,count=0;
  while (!protect && (n=tree.nextNode())) {
    if (++count>2500) { unsafe=true; break; }
    if ((n.isContentEditable || n.closest(fields)) && (this.contains(n) || intersects(n.getBoundingClientRect()))) protect=true;
  }
  const css=getComputedStyle(this), styles={};
  for (const key of ['color','backgroundColor','fontFamily','fontSize','fontWeight','borderRadius']) styles[key]=key==='fontFamily' ? clean(css[key],100) : String(css[key]).slice(0,100);
  let text='', name='', locator='';
  if (!protect) {
    const texts=document.createTreeWalker(this,NodeFilter.SHOW_TEXT); let visited=0;
    while (text.length<300 && (n=texts.nextNode()) && ++visited<=200) {
      const p=n.parentElement;
      if (!p || p.closest(fields+',script,style,template,noscript,[hidden],[aria-hidden="true" i]') ||
          !p.checkVisibility({opacityProperty:true,visibilityProperty:true,contentVisibilityAuto:true})) continue;
      // Do not use textContent/innerText on a subtree (offscreen, clipped and
      // visually hidden labels). Require actual painted, unobscured text bounds.
      let ok=true,depth=0;
      for (let a=p;a;a=a.parentElement) {
        const s=getComputedStyle(a);
        if (++depth>80 || s.clip!=='auto' || s.clipPath!=='none' || s.filter!=='none' || s.maskImage!=='none' ||
            Number(s.opacity)<0.05 || parseFloat(s.fontSize)<2) { ok=false; break; }
      }
      const style=getComputedStyle(p);
      if (!ok || /(?:rgba\([^)]*,\s*0\)|transparent)/.test(style.webkitTextFillColor)) continue;
      const range=document.createRange(), length=Math.min(n.length,300-text.length);
      range.setStart(n,0); range.setEnd(n,length);
      const rects=Array.from(range.getClientRects());
      if (!rects.length || !rects.every(b=>b.height>=2 && b.width>0 && b.left>=Math.max(l,r.left)-1 && b.right<=Math.min(w,r.right)+1 &&
          b.top>=Math.max(t,r.top)-1 && b.bottom<=Math.min(h,r.bottom)+1 &&
          [0.02,0.5,0.98].every(k=>document.elementFromPoint(b.left+b.width*k,b.top+b.height/2)===p))) continue;
      const value=clean(n.substringData(0,length),300);
      if (value) text=(text+' '+value).trim().slice(0,300);
    }
    const aria=clean(this.getAttribute('aria-label'),180);
    name=clean(axName,180);
    if (!name || !(name===aria && !this.hasAttribute('aria-labelledby') || text.includes(name))) name='';
    for (const key of ['data-testid','id','aria-label']) {
      const v=this.getAttribute(key);
      if (v && /^[\w .:-]{1,60}$/.test(v) && (key!=='aria-label' || name===v)) {
        locator=key==='id' ? '#'+CSS.escape(v) : `${this.localName}[${key}="${v}"]`; break;
      }
    }
  }
  return {name,text,locator,styles,width:Math.round(r.width),height:Math.round(r.height),title:clean(document.title,120),
    partial:r.left<l || r.top<t || r.right>w || r.bottom>h,protected:protect,rect:[r.x,r.y,r.width,r.height],clip,crop:protect || unsafe ? null : crop};
}

// Closed author shadow trees are opaque to the DOM walk (including forms inside
// them). Do not sample their pixels. The private overlay is detached for this read.
async function safeLayout(t,id,rect,clip) {
  const {documents,strings}=await t.send('DOMSnapshot.captureSnapshot',{computedStyles:[]});
  const doc=documents?.[0], nodes=doc?.nodes, layout=doc?.layout;
  if (!Array.isArray(layout?.text) || layout.text.length>5000 || !Array.isArray(strings) || nodes.shadowRootType?.value.some(i=>strings[i]!=='user-agent')) return false;
  // Snapshot layout may be in scaled *document* pixels rather than viewport CSS
  // pixels (WebView2 at 125%). Anchor the two coordinate systems to this exact node.
  const anchor=layout.nodeIndex.indexOf(nodes.backendNodeId.indexOf(id)), box=layout.bounds[anchor];
  if (!box || layout.nodeIndex.lastIndexOf(layout.nodeIndex[anchor])!==anchor) return false;
  const sx=box[2]/rect[2], sy=box[3]/rect[3];
  if (!(sx>0 && sy>0) || !Number.isFinite(sx+sy) || Math.abs(sx/sy-1)>0.02) return false;
  const [left,top,right,bottom]=clip.map((v,i)=>box[i%2]+(v-rect[i%2])*(i%2 ? sy : sx)+(i<2 ? -1 : 1));
  // Layout also sees overflow text and generated content. Do not send pixels of
  // visibly printed URL queries/fragments, even as a neighbour inside the margin.
  for (let i=0;i<layout.nodeIndex.length;i++) {
    const text=strings[layout.text[i]]; if (!text) continue;
    const [x,y,w,h]=layout.bounds[i];
    if (x>=right || x+w<=left || y>=bottom || y+h<=top) continue;
    if (text.length>4096 || /[?#][^\s]+/.test(text)) return false;
    let depth=0;
    for (let idx=layout.nodeIndex[i];idx>=0;idx=nodes.parentIndex[idx]) {
      if (++depth>80) return false;
      if (/^(INPUT|TEXTAREA|SELECT|OPTION)$/.test(strings[nodes.nodeName[idx]])) return false;
      if (nodes.attributes[idx]?.some((a,j)=>!(j%2) && strings[a]==='contenteditable')) return false;
    }
  }
  return true;
}

export async function describePicked(t,hit,current,visible) {
  const id=t.byRef.get(hit.ref), fallback={ref:hit.ref,role:hit.role,name:'',url:pickedUrl(t.url)};
  const check=()=>{ t.operationSignal.throwIfAborted(); if (!current() || !id || t.byRef.get(hit.ref)!==id) throw stale(); };
  check();
  const group='studio-picked', {executionContextId}=await t.send('Page.createIsolatedWorld',{frameId:t.frame,worldName:'studio-overlay'});
  let objectId;
  const invoke=async (fn,values=[])=>{
    check(); const reply=await t.send('Runtime.callFunctionOn',{objectId,functionDeclaration:fn.toString(),arguments:values.map(value=>({value})),returnByValue:true,timeout:500});
    check(); if (reply.exceptionDetails) throw new Error('Element inspection unavailable.'); return reply.result?.value;
  };
  try {
    try { objectId=(await t.send('DOM.resolveNode',{backendNodeId:id,executionContextId,objectGroup:group})).object?.objectId; }
    catch { check(); throw stale(); }
    if (!objectId) throw stale();
    if (!visible()) return fallback;
    await invoke(startGuard);
    const sample=await invoke(examine,[hit.name]);
    if (!sample) throw stale();
    if (sample.unavailable) return fallback;
    const {crop,rect,clip,...data}=sample, card={...fallback,...data};
    const result={...fallback,name:card.name,card};
    if (card.protected) return result;
    try {
      if (!crop || !visible() || !(await safeLayout(t,id,rect,clip))) return fallback;
      check(); const image=await t.call('capture',{crop},t.operationSignal);
      check(); if (!visible() || image?.cropped!==true || typeof image.data!=='string' || !image.data.length || image.data.length>2700000) return fallback;
      if (!(await safeLayout(t,id,rect,clip))) return fallback;
      const after=await invoke(examine,[hit.name]);
      if (!after) throw stale();
      if (!visible() || JSON.stringify(after)!==JSON.stringify(sample)) return fallback;
      card.image={type:'image',mimeType:'image/png',data:image.data}; return result;
    } catch (error) { check(); if (!visible() || error.nativeCode || error.message==='Element inspection unavailable.') return fallback; throw error; }
  } finally {
    const connected=objectId && await invoke(endGuard).catch(()=>false);
    await t.send('Runtime.releaseObjectGroup',{objectGroup:group}).catch(()=>{});
    check(); if (!connected) throw stale();
  }
}
