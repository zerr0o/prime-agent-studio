// Only the paired Node manager calls this asset. The page sees a decoration host,
// never a bridge, event receiver, node ID, CDP session, or open shadow root.
function render(labels, hit, action, refs, ...nodes) {
  let layer = globalThis.__studioDecoration;
  if (!layer) {
    const host = document.createElement('div'); host.setAttribute('aria-hidden','true'); host.inert = true;
    host.style.cssText = 'all:initial!important;position:fixed!important;inset:0!important;z-index:2147483647!important;pointer-events:none!important;contain:strict!important';
    const root = host.attachShadow({mode:'closed'}), style = document.createElement('style');
    style.textContent = `i{position:absolute;box-sizing:border-box;pointer-events:none} b{position:absolute;right:0;top:0;transform:translateY(-45%);color:#e0fff3;background:#254739;border:1px solid #68c99e;border-radius:4px;padding:0 3px;font:600 10px/14px Consolas,monospace;white-space:nowrap} .hit,.ring{border-radius:4px;outline:2px solid #65dfab;outline-offset:1px}.hit{background:#45ba842e}.ring:after{content:'';position:absolute;left:70%;top:56%;width:7px;height:7px;border-radius:50%;border:2px solid white;box-shadow:0 0 0 3px #36a879}`;
    root.append(style); let items = [], frame;
    const paint = () => {
      frame = 0;
      for (const [node, mark] of items) {
        const {x,y,width,height} = node.getBoundingClientRect();
        mark.hidden = !node.isConnected || !width || !height || y+height<=0 || x+width<=0 || x>=innerWidth || y>=innerHeight;
        if (!mark.hidden) Object.assign(mark.style,{left:x+'px',top:y+'px',width:width+'px',height:height+'px'});
      }
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(paint); };
    const sizes = new ResizeObserver(schedule);
    addEventListener('scroll',schedule,true); addEventListener('resize',schedule);
    layer = globalThis.__studioDecoration = { set(labels,nodes) {
      sizes.disconnect(); for (const [,mark] of items) mark.remove(); items = [];
      for (const [i,node] of nodes.entries()) {
        if (!node?.isConnected) continue;
        const mark=document.createElement('i'), badge=document.createElement('b');
        badge.textContent=labels[i]; mark.append(badge); root.append(mark); sizes.observe(node); items.push([node,mark]);
      }
      if (items.length && !host.isConnected && !globalThis.__studioPickGuard) document.documentElement.append(host);
      if (!items.length) host.remove(); paint();
    }, suspend() { host.remove(); }, resume() {
      if (items.length && !host.isConnected) { document.documentElement.append(host); paint(); }
    }, accent(hit,action,refs) {
      for (const [,mark] of items) {
        const ref=mark.firstChild.textContent;
        mark.className=ref===hit?'hit':ref===action?'ring':''; mark.firstChild.hidden=!refs && ref!==hit;
      }
    }};
  }
  if (labels !== null) layer.set(labels,nodes);
  layer.accent(hit,action,refs);
}
const tabs = new WeakMap();
const group = 'studio-overlay';
async function draw(t, s, {generation,refs,hit}) {
  const current = () => !t.dead && generation === t.generation && !s.next;
  if (!current() || !t.frame) return;
  const items=t.refs, changed = s.generation !== generation || s.items !== items;
  let labels = null, objects = [];
  if (changed) {
    if (s.context) await t.send('Runtime.releaseObjectGroup',{objectGroup:group}).catch(()=>{});
    s.context = (await t.send('Page.createIsolatedWorld',{frameId:t.frame,worldName:'studio-overlay'})).executionContextId;
    labels = [];
    // Bound the number of pending requests on the control pipe.
    for (let i=0; i<items.length && current(); i+=8) {
      const batch = await Promise.all(items.slice(i,i+8).map(async ({ref}) => {
        const backendNodeId=t.byRef.get(ref); if (!backendNodeId) return;
        const arg=await t.send('DOM.resolveNode',{backendNodeId,executionContextId:s.context,objectGroup:group}).catch(()=>null);
        if (arg?.object?.objectId) return [ref,{objectId:arg.object.objectId}];
      }));
      for (const pair of batch) if (pair) { labels.push(pair[0]); objects.push(pair[1]); }
    }
    if (!current() || items!==t.refs) return;
  }
  if (!current()) return;
  const args=[labels,hit,refs && t.control!=='user' ? t.lastAction?.ref || null : null,refs].map(value=>({value}));
  const reply=await t.send('Runtime.callFunctionOn',{executionContextId:s.context,functionDeclaration:render.toString(),arguments:[...args,...objects],returnByValue:true});
  if (reply.exceptionDetails) throw new Error('Browser decorations unavailable.');
  if (changed && current() && items===t.refs) { s.generation=generation; s.items=items; }
}
export function updateNativeOverlay(t, options) {
  if (t.dead || options.generation !== t.generation) return Promise.resolve();
  let s=tabs.get(t); if (!s) tabs.set(t,s={});
  s.next=options;
  if (!s.running) s.running=(async()=>{
    try { while (s.next) { const next=s.next; s.next=null; await draw(t,s,next); } }
    finally { s.running=null; }
  })();
  return s.running;
}
