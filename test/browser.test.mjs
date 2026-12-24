import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import { fakeBrowserPipe } from './helpers.mjs';
import { inspectPage, clickHidden } from '../lib/browser-page.mjs';
import { browserUrl, createBrowserManager } from '../lib/browser.mjs';

test('agent URL boundary accepts only web URLs without embedded credentials', () => {
  for (const raw of ['file:///C:/test', 'javascript:1', 'http://user:password@localhost', 'data:text/plain,x', 'about:config', '']) assert.throws(() => browserUrl(raw));
  for (const raw of ['http://localhost/', 'https://example.com/', 'about:blank']) assert.equal(browserUrl(raw).href, raw);
});

test('a refused direct navigation or redirect never receives a native origin grant', async () => {
  const pipe = fakeBrowserPipe(), prompts = [];
  const manager = createBrowserManager({ askBeforeNewDomain:true, connectNative: pipe.connectNative, ask: ({ host }) => { prompts.push(host); return 'deny'; } });
  const home = 'https://home.test/', dest = 'https://other.test/';
  try {
    await manager.mount('s', pipe.offerMount('s'));
    await manager.open('s', '.', home, { user: true });
    await assert.rejects(manager.open('s', '.', dest), /Navigation blocked/);
    pipe.event('Fetch.requestPaused', { requestId: 'redirect', frameId: 'main', resourceType: 'Document',
      request: { url: home }, responseStatusCode: 302, responseHeaders: [{ name: 'Location', value: dest }] });
    await setImmediate();
    assert.deepEqual(prompts, ['other.test', 'other.test']);
    assert.ok(pipe.calls.some(c => c.method === 'Fetch.failRequest' && c.params.requestId === 'redirect'));
    assert.ok(!pipe.calls.some(c => c.method === 'Fetch.continueRequest' || c.params?.url === dest || c.origin === new URL(dest).origin));
  } finally { await manager.shutdown(); }
});

test('oversize page uses bounded AX reads and boxes without exposing field values or publishing stale refs',async()=>{
  const limit=Object.assign(new Error('over limit'),{nativeCode:'limit'}), methods=[];
  const nodes=[{nodeId:'root',role:{value:'RootWebArea'},childIds:[]}];
  for (let i=1;i<=35;i++) {
    nodes[0].childIds.push(String(i)); nodes.push({nodeId:String(i),backendDOMNodeId:i,role:{value:'textbox'},name:{value:`Field ${i}`},value:{value:'private-value'}});
  }
  let staleDuringBox=false, seq=0;
  const t={generation:1,ids:new Map(),byRef:new Map(),nextRef:()=>`e${++seq}`,async send(method,params){
    methods.push(method);
    if(method==='Accessibility.getFullAXTree' && params?.depth && params.depth<=6) return {nodes};
    if(method==='DOM.getBoxModel') { if (staleDuringBox) t.generation++; return {model:{border:[10,4,50,4,50,25,10,25]}}; }
    throw limit;
  }};
  const result=await inspectPage(t);
  assert.equal(result.refs.length,30); assert.equal(methods.filter(m=>m==='DOM.getBoxModel').length,30);
  assert.equal(t.byRef.get('e1'),1); assert.deepEqual(result.refs[0].box,{x:10,y:4,w:40,h:21});
  assert.match(result.text,/Large page/); assert.doesNotMatch(JSON.stringify(result),/private-value/);
  const last=t.refs; staleDuringBox=true; await assert.rejects(inspectPage(t),/stale/); assert.equal(t.refs,last);
  assert.equal(methods.filter(m=>m==='DOMSnapshot.captureSnapshot').length,1);
  const host=Object.assign(new Error('host'),{nativeCode:'host'});
  await assert.rejects(inspectPage({...t,send:()=>Promise.reject(host)}),e=>e===host);
});

test('hidden activation uses the exact resolved object once, with no retry on blocked or uncertain input',async()=>{
  const calls=[]; let takeover=false, outcome=true;
  const t={frame:'main',generation:9,control:'agent',async send(method,params){
    calls.push({method,params});
    if(method==='Page.createIsolatedWorld') return {executionContextId:2};
    if(method==='DOM.resolveNode') { assert.equal(params.backendNodeId,17); assert.equal(params.executionContextId,2); if(takeover) t.control='user'; return {object:{objectId:'bound'}}; }
    if(method==='Runtime.callFunctionOn') { assert.equal(params.objectId,'bound'); if(outcome==='timeout') throw Error('timeout'); return {result:{value:outcome}}; }
    if(method!=='Runtime.releaseObjectGroup') assert.fail(method);
  }};
  await clickHidden(t,17,9,null,()=>true);
  outcome=false; await assert.rejects(clickHidden(t,17,9,null,()=>true),/covered, disabled/);
  outcome='timeout'; await assert.rejects(clickHidden(t,17,9,null,()=>true),/timeout/);
  await assert.rejects(clickHidden(t,17,9,null,()=>false),/stale/);
  takeover=true; await assert.rejects(clickHidden(t,17,9,null,()=>true),/stale/);
  assert.equal(calls.filter(c=>c.method==='Runtime.callFunctionOn').length,3);
  assert.equal(calls.filter(c=>c.method==='Runtime.releaseObjectGroup').length,5);
});

// Handlers here can ignore their AbortSignal, like a renderer which never sends
// the CDP completion. No real network, proxy listener, or desktop is needed.
function controlledManager(intercept) {
  const pipe = fakeBrowserPipe({intercept});
  const api = createBrowserManager({createEgress:async()=>({port:39001,set(){},close(){}}),connectNative:pipe.connectNative});
  return {api,pipe};
}

test('hard deadlines start in queue; hidden and human-owned calls never wait for the renderer',async t=>{
  const blocked=Promise.withResolvers(), signals=[], messages=[];
  let hang=true;
  const {api,pipe}=controlledManager(({payload,signal})=>{
    if (hang && payload.method==='DOMSnapshot.captureSnapshot') { signals.push(signal); return blocked.promise; }
  });
  t.mock.method(console,'warn',message=>messages.push(message));
  t.mock.timers.enable({apis:['setTimeout','Date']});
  try {
    await api.mount('s',pipe.offerMount('s')); await api.tabNew('s','.');
    const first=assert.rejects(api.snapshot('s'),{name:'TimeoutError'}); await setImmediate();
    const waiting=assert.rejects(api.press('s','Enter'),{code:'browser.paneRequired'});
    const queued=assert.rejects(api.type('s','e1','never sent'),{name:'TimeoutError'});
    pipe.event('paneVisibility',{visible:false});
    await assert.rejects(api.screenshot('s'),{code:'browser.paneRequired'});
    assert.ok(api.state('s').hiddenAction); await waiting;
    t.mock.timers.tick(9800); await queued;
    assert.ok(messages.includes('[native-browser] tool-timeout browser_type 9800 queue'));
    t.mock.timers.tick(5000); await first;
    assert.ok(signals[0].aborted); hang=false;
    pipe.event('paneVisibility',{visible:true}); await api.screenshot('s');
    assert.equal(pipe.calls.filter(c=>c.op==='capture').length,1);
    assert.ok(!pipe.calls.some(c=>c.method==='Page.getLayoutMetrics'));
    assert.ok(!api.state('s').hiddenAction);
    assert.ok(messages.includes('[native-browser] tool-timeout browser_snapshot 14800 DOMSnapshot.captureSnapshot'));
    await api.setControl('s','user'); await assert.rejects(api.open('s','.','about:blank'),{code:'browser.userHasControl'});
    await api.setControl('s','agent'); assert.ok((await api.snapshot('s')).refs.length);
  } finally { blocked.resolve({documents:[]}); await api.shutdown(); }
});

test('Stop aborts a hung guard and queued input, without late activation or input',async()=>{
  const blocked=Promise.withResolvers(), started=Promise.withResolvers(), stop=new AbortController(); let stall=false;
  const {api,pipe}=controlledManager(({op,signal})=>{
    if (stall && op==='sub') { started.resolve(signal); return blocked.promise; }
  });
  try {
    await api.mount('s',pipe.offerMount('s')); await api.tabNew('s','.'); const active=api.list('s').activeTab;
    stall=true;
    const opening=assert.rejects(api.tabNew('s','.','https://not-replayed.test/',{signal:stop.signal}),{name:'AbortError'});
    const guardSignal=await started.promise;
    const input=assert.rejects(api.press('s','Enter',{signal:stop.signal}),{name:'AbortError'});
    stop.abort(); await Promise.all([opening,input]); assert.ok(guardSignal.aborted);
    await api.screenshot('s'); blocked.resolve(); await setImmediate();
    assert.equal(api.list('s').activeTab,active); assert.equal(api.list('s').tabs.length,1);
    assert.equal(pipe.calls.filter(c=>c.op==='activate').length,1);
    assert.ok(!pipe.calls.some(c=>c.method==='Page.navigate' || c.method?.startsWith('Input.')));
  } finally { blocked.resolve(); await api.shutdown(); }
});

test('matching root commit finishes open without waiting for a stuck reply or load; old refs expire',async()=>{
  const started=Promise.withResolvers(), stuck=Promise.withResolvers();
  const {api,pipe}=controlledManager(({payload,signal})=>{
    if (payload.method==='Page.navigate') { started.resolve(signal); return stuck.promise; }
  });
  try {
    await api.tabNew('s','.'); const [{ref}]=(await api.snapshot('s')).refs;
    let done=false; const url='https://commit.test/', open=api.open('s','.',url).then(r=>{done=true;return r;});
    const signal=await started.promise;
    pipe.event('Page.frameNavigated',{frame:{id:'child',parentId:'main',url}});
    pipe.event('Page.frameNavigated',{frame:{id:'main',url:'about:blank',loaderId:'other'}});
    await setImmediate(); assert.equal(done,false);
    pipe.event('Page.frameNavigated',{frame:{id:'main',url,loaderId:'new'}});
    const result=await open; assert.equal(result.url,url); assert.equal(result.loading,true); assert.ok(signal.aborted);
    pipe.event('Page.frameStoppedLoading',{frameId:'main'}); assert.equal(api.list('s').tabs[0].loading,false);
    await assert.rejects(api.click('s',ref),/stale/); assert.ok(!pipe.calls.some(c=>c.method?.startsWith('Input.')));
    const same=api.open('s','.',url+'#here'); await setImmediate();
    pipe.event('Page.navigatedWithinDocument',{frameId:'main',url:url+'#here'}); assert.equal((await same).url,url+'#here');
  } finally { stuck.resolve({}); await api.shutdown(); }
});

test('reload replaces a known stuck controller without replaying input or losing the project',async t=>{
  const blocked=Promise.withResolvers(); let stall=false, recovery=false, count=0;
  const {api,pipe}=controlledManager(({op,tab,epoch,payload,receive})=>{
    if(stall && payload.method==='DOMSnapshot.captureSnapshot') return blocked.promise;
    if(recovery && payload.method==='Page.navigate') {
      count++;
      receive({event:'Page.frameNavigated',tab,epoch,params:{frame:{id:'main',url:payload.params.url,loaderId:'replacement'}}});
      return Promise.resolve({loaderId:'replacement'});
    }
  });
  t.mock.timers.enable({apis:['setTimeout']});
  try {
    await api.mount('s',pipe.offerMount('s')); const page='https://recover.test/'; await api.open('s','.',page);
    const old=api.list('s').activeTab; stall=true;
    const snapshot=assert.rejects(api.snapshot('s'),{name:'TimeoutError'}); await setImmediate();
    t.mock.timers.tick(14800); await snapshot; stall=false; recovery=true;
    const result=await api.navigate('s','reload');
    assert.equal(result.recreated,true); assert.equal(result.url,page); assert.equal(count,1);
    assert.equal(api.list('s').tabs.length,1); assert.notEqual(api.list('s').activeTab,old);
    assert.equal(new Set(pipe.calls.filter(c=>c.op==='open').map(c=>c.projectKey)).size,1);
    assert.ok(pipe.calls.some(c=>c.op==='close' && c.tab===old));
  } finally { blocked.resolve({documents:[]}); await api.shutdown(); }
});

test('root stops settle loading; native title changes can arrive before open or after load',async()=>{
  const {api,pipe}=controlledManager();
  try {
    await api.mount('s',pipe.offerMount('s')); await api.open('s','.','https://title.test/');
    const state=()=>api.list('s').tabs[0]; assert.equal(state().title,'Fixture');
    pipe.event('Page.frameStoppedLoading',{frameId:'child'}); assert.equal(state().loading,true);
    pipe.event('Page.frameStoppedLoading',{frameId:'main'}); assert.equal(state().loading,false);
    await api.screenshot('s'); pipe.event('titleChanged',{title:'Late title'}); assert.equal(state().title,'Late title');
    pipe.event('Page.frameNavigated',{frame:{id:'main',url:'https://next.test/'}});
    pipe.event('titleChanged',{title:'New page'}); pipe.event('Page.frameStoppedLoading',{frameId:'main'});
    assert.equal((await api.snapshot('s')).title,'New page');
    assert.ok(!pipe.calls.some(c=>c.method==='Target.getTargetInfo'));
  } finally { await api.shutdown(); }
});

test('the mouse made on the picture of a page needs the pane, the user in control and the same document',async()=>{
  const {api,pipe}=controlledManager(({payload})=>payload.method==='Page.getLayoutMetrics' ? {cssVisualViewport:{zoom:2}} : undefined);
  try {
    const ticket=pipe.offerMount('s'); await api.mount('s',ticket); await api.open('s','.','https://fixture.test/');
    const press={x:40,y:60,button:'left',buttons:1,clickCount:1}, events=[{...press,type:'mousePressed',deltaY:9},{...press,type:'mouseReleased'},{type:'mouseWheel',x:1,y:2,deltaX:0,deltaY:120}];
    const {activeTab:tabId,generation}=api.state('s'), body={events,tabId,generation,ticket};
    const sent=()=>pipe.calls.filter(c=>c.method==='Input.dispatchMouseEvent').map(({params:p})=>[p.type,p.x,p.y,p.deltaY]);
    await assert.rejects(api.mouse('s',body),/stale/); // The agent has the page.
    await api.setControl('s','user');
    for (const bad of [{ticket:undefined},{ticket:'other'},{generation:generation-1},{tabId:'other'},{events:'x'},{events:Array(65).fill(events[0])}])
      await assert.rejects(api.mouse('s',{...body,...bad}));
    assert.deepEqual(sent(),[]);
    await api.mouse('s',body); assert.deepEqual(sent(),[['mousePressed',20,30,undefined],['mouseReleased',20,30,undefined],['mouseWheel',.5,1,120]]);
  } finally { await api.shutdown(); }
});

test('a page lent by the use of its window can be given back without it, not one taken with the button',async()=>{
  const {api,pipe}=controlledManager();
  try {
    const ticket=pipe.offerMount('s'); await api.mount('s',ticket); await api.open('s','.','https://fixture.test/');
    assert.equal(api.lent('s'),false);
    await api.setControl('s','user',undefined,true); assert.equal(api.lent('s'),true);
    await api.setControl('s','user'); assert.equal(api.lent('s'),false);
    await api.setControl('s','user',undefined,true); pipe.offerMount('s');
    await api.setControl('s','agent'); assert.deepEqual([api.lent('s'),api.state('s').control],[false,'agent']);
  } finally { await api.shutdown(); }
});

test('UI describes only a current picked ref, without field values, raw URL or full-frame fallback',async()=>{
  const crop={x:11,y:24,width:50,height:35,viewportWidth:320,viewportHeight:240}, captured=[];
  let cropSupported=false, staleOnCapture=false, printedQuery=false;
  const {api,pipe}=controlledManager(({op,payload})=>{
    const {method,params}=payload;
    if (method==='DOM.describeNode' && params.objectId==='point') return {node:{backendNodeId:7}};
    if (method==='Runtime.callFunctionOn' && params.objectGroup==='studio-pick-point') {
      assert.deepEqual(params.arguments,[{value:20},{value:30}]); assert.match(params.functionDeclaration,/document\.elementFromPoint/);
      return {result:{objectId:'point'}};
    }
    if (method==='Accessibility.getFullAXTree') return {nodes:[{nodeId:'1',backendDOMNodeId:7,role:{value:'button'},name:{value:'AX_PRIVATE'},value:{value:'VALUE_PRIVATE'}}]};
    if (method==='DOMSnapshot.captureSnapshot') return {strings:['BUTTON','#text','?VISIBLE_PRIVATE'],documents:[{nodes:{nodeName:[0,1],backendNodeId:[7,8],parentIndex:[-1,0],attributes:[[],[]]},
      layout:{nodeIndex:[0,1],bounds:[[17.5,283.75,55,36.25],[19,285,45,20]],text:[-1,printedQuery ? 2 : -1]}}]};
    if (method==='Page.createIsolatedWorld') { assert.equal(params.worldName,'studio-overlay'); return {executionContextId:2}; }
    if (method==='DOM.resolveNode') { assert.equal(params.backendNodeId,7); return {object:{objectId:'selected'}}; }
    if (method==='Runtime.callFunctionOn') return {result:{value:params.functionDeclaration.startsWith('function examine(') ?
      {name:'Safe',text:'Safe',title:'Fixture',width:44,height:29,protected:false,crop,rect:[14,27,44,29],clip:[11,24,61,59]} : true}};
    if (op==='capture') {
      captured.push(payload); if (staleOnCapture) pipe.event('Page.frameNavigated',{frame:{id:'main',url:'https://next.test/'}});
      return {data:cropSupported?'CROPPED':'FULL_FRAME_PRIVATE',...(cropSupported && {cropped:true})};
    }
  });
  try {
    const ticket=pipe.offerMount('s'); await api.mount('s',ticket); await api.open('s','.','https://fixture.test/item?URL_PRIVATE#FRAGMENT_PRIVATE');
    await api.setControl('s','user'); const {activeTab:tabId,generation}=api.state('s');
    const hit=await api.pickAt('s',20,30,tabId), body={tabId,generation,ref:hit.ref,ticket};
    assert.doesNotMatch(JSON.stringify(hit),/PRIVATE/); assert.equal(hit.url,'https://fixture.test/item');
    for (const bad of [{tabId:''},{generation:generation-1},{ref:'e999'},{ref:[hit.ref]}])
      await assert.rejects(api.describePicked('s',{...body,...bad}),/stale/);
    assert.equal(captured.length,0);
    const remote=await api.describePicked('s',{...body,ticket:undefined}); assert.equal(captured.length,0); assert.equal(remote.card,undefined);
    const fallback=await api.describePicked('s',body); assert.deepEqual(fallback,{ref:hit.ref,role:'button',name:'',url:hit.url});
    cropSupported=true; const result=await api.describePicked('s',{...body,crop:{width:320,height:240}});
    assert.equal(result.card.image.data,'CROPPED'); assert.doesNotMatch(JSON.stringify(result),/PRIVATE/);
    assert.deepEqual(captured,[{crop},{crop}]); assert.equal(api.state('s').control,'user');
    // The sensitive text is inside the crop in scaled document pixels, not viewport CSS pixels.
    printedQuery=true; assert.equal((await api.describePicked('s',body)).card,undefined); assert.equal(captured.length,2);
    printedQuery=false; staleOnCapture=true; await assert.rejects(api.describePicked('s',body),/stale/);
  } finally { await api.shutdown(); }
});
