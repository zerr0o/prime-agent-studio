// Test backend ONLY: copied to disposable studio/server.mjs by test-native-shell --manager.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { connect } from 'node:net';
import { nativeEgress } from './lib/browser-native-egress.mjs';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createBrowserManager } from './lib/browser.mjs';
import { nativeBrowserPipe } from './lib/browser-native-pipe.mjs';
const root = process.env.PRIME_STUDIO_DESKTOP_DATA_ROOT, sid = 'policy';
if (!root?.includes('prime-native-shell-') || process.env.PORT === '3088') throw Error('Not a fixture');
let step = 'mount', total = 0, choice = 'deny', resolveDecision, prompts = 0, active, wire, start;
const summary = {}, children = [], failures = [], frameTrace=[]; let dispatched = 0, childResumes = 0;
const mark = (ok, message) => writeFileSync(join(root, 'result.json'), JSON.stringify({ ok, step: message || step, summary }));
setTimeout(() => { mark(false,'timeout: '+step); process.exit(1); }, 75000).unref();
setInterval(() => { if (existsSync(join(root, 'stop')) || !existsSync(root)) process.exit(); }, 100).unref();
const listen = async (server, host='127.0.0.1') => { await new Promise(ok => server.listen(0, host, ok)); return `http://${host}:${server.address().port}`; };
let layouts, mountTicket, expectedSeq = 0, appliedSeq = 0;
async function show(binding,epoch) {
  const seq=++expectedSeq;
  layouts.write(JSON.stringify({binding,epoch,seq})+'\n');
  for(let n=0; appliedSeq!==seq && n<100; n++) await delay(20);
  assert.equal(appliedSeq,seq,'trusted main pane did not acknowledge visible layout');
}
let tcp = 0, visits = 0;
const denied = createServer((_, r) => { total++; r.end('unexpected'); });
denied.on('connection', () => tcp++); denied.on('upgrade', (_q,s) => { total++; s.destroy(); });
const bad = (await listen(denied)).replace('127.0.0.1','localhost');
let home, childOrigin, childVisits = 0;
const popupProof = { dispatch:[], events:0, opens:0, navigates:0 };
const off = { privatePage:0, privateFetch:0, publicPage:0, image:0, frame:0, popup:0, worker:0 };
const virtual = host => `http://${host}.fixture.test:${fixture.address().port}`;
const fixture = createServer((q, r) => {
  if (q.url.startsWith('/off-')) {
    r.setHeader('content-type','text/html');
    if (q.url === '/off-private') { off.privatePage++; return r.end(`<script>fetch('${childOrigin}/off-fetch')</script>`); }
    if (q.url === '/off-fetch') { off.privateFetch++; r.setHeader('access-control-allow-origin',home); return r.end('ok'); }
    if (q.url === '/off-redirect') { r.writeHead(302,{ location:virtual('page')+'/off-public' }); return r.end(); }
    if (q.url === '/off-public') { off.publicPage++; const assets=virtual('assets'); return r.end(`<title>Resource fixture</title>
      <script>addEventListener('click',e=>window.fixtureClick={tag:e.target.tagName,trusted:e.isTrusted,active:navigator.userActivation.isActive},true);new Worker('/off-worker')</script><img src="${assets}/off-image"><iframe src="${assets}/off-frame"></iframe><a href="${assets}/off-popup" target="_blank">Positive popup</a>`); }
    if (q.url === '/off-image') { off.image++; r.setHeader('content-type','image/svg+xml'); return r.end('<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="40" height="40" fill="blue"/></svg>'); }
    if (q.url === '/off-worker') { off.worker++; r.setHeader('content-type','text/javascript'); return r.end('self.close()'); }
    if (q.url === '/off-frame') off.frame++;
    if (q.url === '/off-popup') off.popup++;
    return r.end('fixture');
  }
  if (q.url === '/frame-start') { r.writeHead(302,{ location: childOrigin+'/child' }); return r.end(); }
  if (q.url === '/redirect') { r.writeHead(302,{ location: bad }); return r.end(); }
  if (q.url === '/shared.js' || q.url === '/sw.js') { r.setHeader('content-type','text/javascript'); return r.end(`fetch('${bad}/background').catch(()=>{})`); }
  if (q.url === '/worker.js') { r.setHeader('content-type','text/javascript'); return r.end(`fetch('${bad}/worker').catch(()=>{})`); }
  r.setHeader('content-type','text/html');
  if (q.url === '/child') { childVisits++; return r.end(`<script>fetch('${bad}/child').catch(()=>{})</script>`); }
  visits++; r.end(`<title>Policy fixture</title><a href="${bad}/anchor">Anchor</a><a href="${bad}/popup" target="_blank">Popup</a>
    <button onclick="fetch('${bad}/fetch').catch(()=>{})">Fetch</button><button onclick="new Worker('/worker.js')">Worker</button>
    <button onclick="document.body.appendChild(document.createElement('iframe')).src='${childOrigin}/child'">Isolated</button>
    <button onclick="document.body.appendChild(document.createElement('iframe')).src='${bad}/frame'">Frame</button>`);
});
home = await listen(fixture); childOrigin=home.replace('127.0.0.1','localhost');
// Only two synthetic public hostnames resolve; their numeric dials are redirected to the fixture.
// This backend is copied into a disposable shell, never loaded by production.
const pinned = '93.184.216.34';
const createEgress = ports => nativeEgress(ports, {
  async lookup(host) {
    if (host === 'localhost') return { address:'127.0.0.1' };
    if (['assets.fixture.test','page.fixture.test'].includes(host)) return { address:pinned };
    throw Error('Not a fixture host');
  },
  dial(port, ip) {
    assert.ok(ip === '127.0.0.1' || ip === pinned); // never dial an external address
    assert.ok([fixture.address().port, denied.address().port, Number(process.env.PORT)].includes(port));
    return connect(port,'127.0.0.1');
  },
});
const b = createBrowserManager({ dataDir:root, createEgress, protectedPorts:()=>[Number(process.env.PORT)], ask: async ({host}) => {
  prompts++; if(host===`localhost:${fixture.address().port}`) return 'once'; if (choice === 'wait') return new Promise(r=>resolveDecision=r); return choice;
}, connectNative(receive) {
  wire = nativeBrowserPipe(e => { if(e.event==='popupRequested' && e.params?.url===virtual('assets')+'/off-popup') popupProof.events++; if (e.event === 'Target.attachedToTarget') children.push(e.params.targetInfo?.type); if(step==='OOPIF')frameTrace.push([e.event,e.params?.request?.url?.replace(home,'home').replace(childOrigin,'child'),e.params?.url?.replace(home,'home').replace(childOrigin,'child')]); receive(e); });
  return { close:wire.close, reset:wire.reset, retry:wire.retry, get connected(){return wire.connected;}, call: async(op,tab,epoch,payload)=>{
    if (step === 'managed popup') {
      if (op === 'open') popupProof.opens++;
      if (payload?.method === 'Page.navigate' && payload.params.url===virtual('assets')+'/off-popup') popupProof.navigates++;
      if (payload?.method === 'Input.dispatchMouseEvent') popupProof.dispatch.push({type:payload.params.type,x:payload.params.x,y:payload.params.y});
    }
    if (op === 'open') active = {tab,epoch,proxyPort:payload.proxyPort};
    if (payload?.method === 'Input.dispatchMouseEvent') dispatched++;
    if (payload?.method === 'Runtime.runIfWaitingForDebugger' && payload?.sessionId) childResumes++;
    try {const result=await wire.call(op,tab,epoch,payload); if(op==='activate') await show(tab,epoch); return result;} catch(e){ failures.push(payload?.method || op);throw e; }
  }};
} });
const closeTabs = async () => { for (const { id } of b.list(sid).tabs) await b.tabClose(sid,id,{user:true}); };
const fresh = async () => { await b.open(sid,root,home,{user:true}); assert.equal(b.state(sid).transport,'native'); };
const click = async name => { const snap = await b.snapshot(sid); const hit = snap.refs.find(x=>x.name===name); assert.ok(hit, name+' fixture missing'); const before = dispatched; await b.click(sid,hit.ref).catch(e=>{ if (!/blocked|expired|stale|rejected/i.test(e.message))throw e; }); if(name!=='Anchor')assert.ok(dispatched>before,name+' input not dispatched'); };
async function check(name, run) {
  step=name; await fresh(); const before=total; assert.equal(before,0); await run(); await delay(240); summary[name]=total-before; assert.equal(total,0,name); assert.equal(tcp,0,name+' TCP');
}
async function suite(ticket) {
  await b.mount(sid,ticket); await assert.rejects(b.mount(sid,ticket));
  if (process.env.PRIME_STUDIO_TEST_MATRIX !== 'auth') {
    step='default OFF: private fetch, public redirect/assets and managed popup';
    const observe = async key => {
      for (let n=0; !off[key] && n<100; n++) await delay(20);
      assert.ok(off[key] > 0, 'no '+key+' destination request');
    };
    await b.open(sid,root,home+'/off-private'); await observe('privateFetch');
    await b.open(sid,root,home+'/off-redirect'); await observe('image'); await observe('frame');
    step='managed popup'; const source={...active};
    const inspect = async expression => (await wire.call('cdp',source.tab,source.epoch,{method:'Runtime.evaluate',params:{expression,returnByValue:true}})).result?.value;
    popupProof.before=await inspect(`(()=>{const r=document.querySelector('a').getBoundingClientRect();return {rect:[r.x,r.y,r.width,r.height],viewport:[innerWidth,innerHeight],dpr:devicePixelRatio,visibility:document.visibilityState};})()`);
    await click('Positive popup');
    const point=popupProof.dispatch.at(-1);
    popupProof.after=await inspect(`({clicked:window.fixtureClick || null,under:document.elementFromPoint(${point?.x ?? -1},${point?.y ?? -1})?.tagName})`);
    popupProof.appliedSeq=appliedSeq; summary.popupProof=popupProof; await observe('popup');
    assert.equal(prompts,0); assert.ok(off.privatePage && off.publicPage);
    await assert.rejects(b.open(sid,root,`http://localhost:${process.env.PORT}/protected`,{user:true}));
    assert.equal(total,0); summary.off = { ...off, prompts, protected:total };
    await closeTabs();
  }
  await b.setAskBeforeNewDomain(true);
  if (process.env.PRIME_STUDIO_TEST_MATRIX !== 'auth') {
    step='project cookies and session consent';
    const cookie = async expression => (await wire.call('cdp',active.tab,active.epoch,{method:'Runtime.evaluate',params:{expression,returnByValue:true}})).result.value;
    const opens = [], previous = prompts; choice='once';
    await b.tabNew(sid,root,home); opens.push(active.proxyPort);
    await cookie("document.cookie='fixture_project=shared; Path=/; Max-Age=120'");
    choice='deny'; await b.tabNew(sid,root,home); opens.push(active.proxyPort);
    assert.equal(prompts-previous,1,'once prompted again in same project browser');
    assert.equal(opens[0],opens[1]);
    assert.equal(await cookie("document.cookie.includes('fixture_project=shared')"),true); summary.sameProjectCookie=1;
    await b.tabNew(sid,join(root,'other-project'),home,{user:true}); assert.notEqual(active.proxyPort,opens[0]);
    assert.equal(await cookie("document.cookie.includes('fixture_project=shared')"),false); summary.otherProjectCookie=0;
    await closeTabs();
    await assert.rejects(b.open(sid,root,home)); assert.equal(prompts-previous,2,'once did not expire after close');
    summary.oncePrompts=prompts-previous;
    await check('top',()=>assert.rejects(b.open(sid,root,bad)));
    await check('redirect',()=>assert.rejects(b.open(sid,root,home+'/redirect')));
    for (const name of ['Anchor','Fetch','Frame','Popup','Worker']) await check(name,()=>click(name));
    const evaluate = async code => {
      const result = await wire.call('cdp',active.tab,active.epoch,{method:'Runtime.evaluate',params:{expression:`(()=>{${code};return true})()`,returnByValue:true}});
      assert.equal(result.result?.value,true,code);
    };
    for (const [name, code] of Object.entries({
      xhr:`const x=new XMLHttpRequest();x.open('GET','${bad}/xhr');x.send()`,
      image:`new Image().src='${bad}/image'`, script:`const s=document.createElement('script');s.src='${bad}/script';document.head.append(s)`,
      shared:`new SharedWorker('/shared.js')`,service:`navigator.serviceWorker.register('/sw.js').catch(()=>{})`,
      websocket:`new WebSocket('${bad.replace('http:','ws:')}/socket')`,
      form:`const f=document.createElement('form');f.method='POST';f.action='${bad}/form';document.body.append(f);f.submit()`,
      prefetch:`const l=document.createElement('link');l.rel='prefetch';l.href='${bad}/hint';document.head.append(l)`,
      preconnect:`const l=document.createElement('link');l.rel='preconnect';l.href='${bad}';document.head.append(l)`,
    })) await check(name,()=>evaluate(code));
    await check('close',async()=>{await evaluate(`fetch('${bad}/close',{keepalive:true}).catch(()=>{});addEventListener('pagehide',()=>navigator.sendBeacon('${bad}/unload','bye'))`);await closeTabs();});
    await check('OOPIF',async()=>{
      await evaluate(`const f=document.createElement('iframe');f.src='/frame-start';document.body.append(f)`);
      await delay(450);
    });
    assert.ok(children.includes('worker'),'worker was not attached');
  }
  await check('protected',()=>assert.rejects(b.open(sid,root,`http://localhost:${process.env.PORT}/protected`,{user:true})));
  await check('delayed',async()=>{ choice='wait'; const nav=b.open(sid,root,bad); for(let n=0;!resolveDecision && n<100;n++) await delay(10); assert.ok(resolveDecision); await delay(120); assert.equal(total,0); resolveDecision('deny'); await assert.rejects(nav); });
  await check('peer-loss',async()=>{resolveDecision=null;const nav=b.open(sid,root,bad);for(let n=0;!resolveDecision&&n<100;n++)await delay(10);assert.ok(resolveDecision);wire.close(); resolveDecision('once');await assert.rejects(nav);assert.equal(b.state(sid).binding,null);});
  if(process.env.PRIME_STUDIO_TEST_MATRIX !== 'auth') { assert.ok(children.includes('iframe'),'OOPIF was not attached'); assert.ok(childVisits>0,'OOPIF did not load'); } assert.ok(visits>0); summary.approved=visits; summary.deniedTCP=tcp; assert.equal(total,0); summary.childVisits=childVisits; summary.iframeAttachments=children.filter(x=>x==='iframe').length; summary.workerAttachments=children.filter(x=>x==='worker').length; summary.prompts=prompts; summary.childResumes=childResumes; mark(true);
}
async function client(){
  const invoke=window.__TAURI__.core.invoke, paneId='policy-pane'; let ticket;
  for(let n=0;!ticket && n<100;n++) try{ticket=await invoke('native_pane_mount',{sessionId:'policy',paneId});}catch{await new Promise(r=>setTimeout(r,50));}
  if(!ticket) return;
  const res=await fetch('/start',{method:'POST',body:ticket});
  const reader=res.body.pipeThrough(new TextDecoderStream()).getReader(); let buf='';
  for(;;){ const {value,done}=await reader.read(); if(done) return; buf+=value;
    for(let i;(i=buf.indexOf('\n'))>=0;){const args=JSON.parse(buf.slice(0,i)); buf=buf.slice(i+1);
      const applied=await invoke('native_pane_layout',{...args,paneId,ticket,rect:[0,0,innerWidth,innerHeight],visible:true});
      await fetch('/applied',{method:'POST',headers:{'X-Fixture-Ticket':ticket},body:String(applied)});
    }
  }
}
createServer(async(q,r)=>{
  if(q.url==='/api/health')return r.end(JSON.stringify({service:'prime-agent-gui',status:'ok',pid:process.pid,instanceId:process.env.PRIME_AGENT_GUI_INSTANCE}));
  if(q.url==='/'){r.setHeader('content-type','text/html');return r.end(`<title>Local policy test</title><script>(${client.toString()})()</script>`);}
  if(q.url==='/protected') {total++;return r.end('unexpected');}
  if(q.url==='/applied' && q.method==='POST' && mountTicket && q.headers['x-fixture-ticket']===mountTicket && q.headers.origin===`http://127.0.0.1:${process.env.PORT}`){
    let value='';for await(const chunk of q)value+=chunk; if(value===String(expectedSeq)) appliedSeq=expectedSeq; return r.end();
  }
  if(!start && q.method==='POST' && q.url==='/start' && q.headers.origin===`http://127.0.0.1:${process.env.PORT}`){start=true;let ticket='';for await(const chunk of q)ticket+=chunk;
    layouts=r; mountTicket=ticket; r.writeHead(200,{'content-type':'application/x-ndjson'}); r.flushHeaders();
    try{await suite(ticket);}catch(e){mark(false,step+': '+e.message+' '+failures.slice(-3).join(',')+' '+JSON.stringify({...summary,children,childVisits,frameTrace:frameTrace.slice(-20)}));}finally{await b.shutdown();}return r.end();}
  r.statusCode=404;r.end();
}).listen(Number(process.env.PORT),'127.0.0.1');
