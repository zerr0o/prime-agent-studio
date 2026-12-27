import test from 'node:test';
import assert from 'node:assert/strict';
import { Duplex } from 'node:stream';
import { createServer, get } from 'node:http';
import { randomBytes } from 'node:crypto';
import { setImmediate } from 'node:timers/promises';
import { createBrowserManager } from '../lib/browser.mjs';
import { nativeBrowserPipe } from '../lib/browser-native-pipe.mjs';
import { fakeBrowserPipe } from './helpers.mjs';
const hex = () => randomBytes(32).toString('hex');

function sockets() {
  const b = { v: 1, instance: hex(), launchNonce: hex(), shellNonce: hex(), requests: hex(), replies: hex() };
  const streams = [], writes = [], events = [];
  const pipe = nativeBrowserPipe(e => events.push(e), b, () => {
    const s = new Duplex({ read() {}, write(data, _, cb) { writes.push(JSON.parse(data)); cb(); } });
    streams.push(s); queueMicrotask(() => s.emit('connect')); return s;
  });
  const hello = { v: 1, instance: b.instance, shellNonce: b.shellNonce };
  const read = m => streams.at(-1).push(JSON.stringify(m) + '\n');
  return { pipe, streams, hello, read, writes, events };
}
test('native v1: no ops before proof; malformed ack, either-direction EOF or duplicate reply tears down the pair', async () => {
  for (const action of ['proof','input','output','duplicate','size']) {
    const { pipe, streams, hello, read, writes, events } = sockets();
    await setImmediate(); assert.equal(writes.length,1); await assert.rejects(pipe.call('open','t',1));
    if (action === 'proof') read(writes[0]); // Reflection of our private client proof is not a shell proof.
    else {
      read(hello); await setImmediate(); assert.ok(pipe.connected);
      if (action === 'duplicate') { const first=pipe.call('sub','t',1); read({ id: 1, result:null }); await first; }
      const denied = assert.rejects(pipe.call('open','t',1));
      if(action === 'size') streams[1].push(Buffer.alloc(1024*1024));
      else if(action === 'duplicate') read({id:1,result:null});
      else streams[action==='input'?1:0].destroy();
      await denied;
    }
    await setImmediate(); assert.equal(pipe.connected,false); assert.ok(streams.every(s=>s.destroyed)); assert.deepEqual(events,[{event:'disconnected',reason:action==='proof'?'auth-failed':['input','output'].includes(action)?'eof':'protocol'}]); pipe.close();
  }
});

test('an application that takes the call and never answers is silent, not closed', async t => {
  t.mock.timers.enable({ apis:['setTimeout'] });
  const { pipe, streams, read, hello } = sockets();
  try {
    await setImmediate(); read(hello); await setImmediate(); assert.deepEqual([pipe.connected,pipe.silent],[true,false]);
    pipe.reset(); t.mock.timers.tick(250); await setImmediate(); assert.deepEqual([pipe.connected,pipe.silent],[false,true]);
    t.mock.timers.tick(30000); assert.equal(pipe.silent,true,'still so between two calls');
    t.mock.timers.tick(4000); await setImmediate(); streams.at(-1).destroy(); await setImmediate(); assert.equal(pipe.silent,false,'nobody there any more');
  } finally { pipe.close(); }
});
test('automatic re-pair with backoff; Retry shares one immediate fresh handshake and never replays a command', async t => {
  t.mock.timers.enable({ apis:['setTimeout'] });
  const { pipe, streams, read, writes, hello } = sockets();
  try {
    await setImmediate(); read(hello); await setImmediate();
    const pending = [1,2].map(() => assert.rejects(pipe.call('capture','t',1)));
    streams[1].destroy(); await Promise.all(pending);
    t.mock.timers.tick(249); assert.equal(streams.length,2);
    t.mock.timers.tick(1); await setImmediate(); assert.equal(streams.length,4);
    read(writes.at(-1)); await setImmediate(); assert.equal(pipe.connected,false); // Reflected proof rejected.
    t.mock.timers.tick(499); assert.equal(streams.length,4);
    const attempts = [pipe.retry(), pipe.retry()]; await setImmediate(); assert.equal(streams.length,6);
    streams[1].emit('end'); read(hello); assert.deepEqual(await Promise.all(attempts),[true,true]);
    t.mock.timers.tick(4000); assert.equal(streams.length,6); assert.equal(writes.filter(m=>m.op).length,1);
    const cmd=pipe.call('sub','t',2); read({ id:writes.at(-1).id, result:null }); await cmd;
  } finally { pipe.close(); }
  t.mock.timers.tick(30000); assert.equal(await pipe.retry(),false); assert.equal(streams.length,6);
});
test('one expired capture: accept exactly its single bounded late reply, without losing other work', async t => {
  t.mock.timers.enable({ apis:['setTimeout'] });
  for (const late of ['valid','malformed','oversized-control']) {
    const { pipe, read, writes, hello }=sockets();
    try {
      await setImmediate(); read(hello); await setImmediate();
      const timed=assert.rejects(pipe.call(late==='oversized-control'?'sub':'capture','t',1),{nativeCode:'timeout'});
      const id=writes.at(-1).id; t.mock.timers.tick(19999);
      const cmd=pipe.call('sub','t',1), next=writes.at(-1).id; t.mock.timers.tick(1); await timed;
      if (late==='valid') {
        read({ id, result:{data:'a'.repeat(1024*1024)} }); read({ id:next, result:'ok' }); assert.equal(await cmd,'ok');
        assert.ok(pipe.connected); read({id,result:null}); // Now a duplicate, not a late reply.
      } else {
        const rejected=assert.rejects(cmd);
        read(late==='malformed'?{id,error:{code:'unknown'}}:{id,result:'a'.repeat(1024*1024)}); await rejected;
      }
      await setImmediate(); assert.equal(pipe.connected,false);
    } finally { pipe.close(); }
  }
});
async function pairedSockets(t) {
  const pair = sockets();
  t.after(() => pair.pipe.close());
  await setImmediate(); pair.read(pair.hello); await setImmediate();
  return pair;
}
test('a capture size rejection keeps the pipe and capture slot usable', async t => {
  const { pipe, read, writes } = await pairedSockets(t);
  const first = assert.rejects(pipe.call('capture','t',1),{nativeCode:'capture_size'});
  read({id:writes.at(-1).id,error:{code:'capture_size'}}); await first;
  const next = pipe.call('capture','t',1); read({id:writes.at(-1).id,result:{data:'small'}});
  assert.deepEqual(await next,{data:'small'}); assert.ok(pipe.connected);
});
test('Stop cancels one pending command, not the pair or the next capture', async t => {
  const { pipe, read, writes } = await pairedSockets(t);
  const stop = new AbortController();
  const reason = new Error('test Stop');
  const stopped = assert.rejects(pipe.call('capture','t',1,{},stop.signal), err => err === reason);
  const first = writes.at(-1).id;
  const waiting = new AbortController();
  const skipped = assert.rejects(pipe.call('capture','skipped',1,{},waiting.signal), err => err === reason);
  const other = pipe.call('capture','next',1);
  waiting.abort(reason); await skipped; assert.equal(writes.at(-1).id,first);
  stop.abort(reason); await stopped;
  assert.deepEqual(writes.at(-2),{v:1,cancel:first}); assert.equal(writes.at(-1).tab,'next');
  const length = writes.length;
  await assert.rejects(pipe.call('cdp','t',1,{},stop.signal), err => err === reason);
  assert.equal(writes.length,length); // an already-aborted input is never dispatched
  const id = writes.at(-1).id;
  read({id:first,error:{code:'stale'}}); read({id,result:{data:'new'}});
  assert.deepEqual(await other,{data:'new'}); assert.ok(pipe.connected);
  read({id:first,result:null}); await setImmediate(); assert.equal(pipe.connected,false);
});
test('ten parallel raw captures use one wire slot in FIFO order; control calls bypass the queue', async t => {
  const { pipe, read, writes } = await pairedSockets(t);
  const tabs = Array.from({length:10}, (_,i) => `tab${i}`);
  const all = Promise.all(tabs.map(tab => pipe.call('capture',tab,1)));
  const control = pipe.call('sub','t',1);
  assert.deepEqual(writes.slice(1).map(m => m.op),['capture','sub']);
  read({id:writes.at(-1).id,result:'ok'}); assert.equal(await control,'ok');
  for (const [i,tab] of tabs.entries()) {
    const captures = writes.filter(m => m.op === 'capture');
    assert.equal(captures.length,i+1); assert.equal(captures[i].tab,tab);
    read({id:captures[i].id,result:tab}); await setImmediate();
  }
  assert.deepEqual(await all,tabs); assert.ok(pipe.connected);
  assert.deepEqual(writes.slice(1).map(m => m.id),Array.from({length:11}, (_,i) => i+1));
});
test('parallel capture deadlines include queue wait; expired entries never reach the wire', async t => {
  t.mock.timers.enable({ apis:['setTimeout','Date'] });
  const { pipe, writes } = await pairedSockets(t);
  const timed = () => assert.rejects(pipe.call('capture','t',1),{nativeCode:'timeout'});
  const first = timed(), skipped = timed(); t.mock.timers.tick(1000);
  const next = timed(); t.mock.timers.tick(19000); await Promise.all([first,skipped]);
  assert.deepEqual(writes.slice(1).map(m => m.op ?? m.cancel),['capture',1,'capture']);
  t.mock.timers.tick(1000); await next; assert.equal(writes.at(-1).cancel,2);
  assert.ok(pipe.connected);
});
test('overload counts queued captures and creates no reply allowance for a refused call', async t => {
  const { pipe, read, writes } = await pairedSockets(t);
  const pending=[pipe.call('capture','t',1), pipe.call('capture','t',1)];
  for (let i=0;i<30;i++) pending.push(pipe.call('sub','t',1));
  await assert.rejects(pipe.call('capture','t',1),{nativeCode:'capture_busy'});
  assert.equal(writes.length,32); for (const {id} of writes.slice(1)) read({id,result:null});
  await setImmediate(); assert.equal(writes.length,33); read({id:writes.at(-1).id,result:null}); await Promise.all(pending);
  assert.ok(pipe.connected); read({id:33,result:null}); await setImmediate(); assert.equal(pipe.connected,false);
});

function manager(failMethod, ask=()=> 'once', connected=true) {
  const pipe = fakeBrowserPipe({ connected, failMethod });
  const api = createBrowserManager({ ask, askBeforeNewDomain:true, protectedPorts: () => [3333], connectNative: pipe.connectNative });
  const mount = () => api.mount('s', pipe.offerMount('s'));
  return { api, mount, ...pipe };
}
test('history and page shortcuts are scoped to a binding, epoch, visibility and owner',async()=>{
  const pipe=fakeBrowserPipe(); let receive;
  const api=createBrowserManager({connectNative:fn=>{receive=fn; return pipe.connectNative(fn);}});
  try {
    await api.mount('s',pipe.offerMount('s')); await api.tabNew('s','.');
    const one=api.state('s'); await api.tabNew('s','.'); const two=api.state('s');
    const send=(s,event,params)=>receive({tab:s.binding,epoch:s.epoch,event,params});
    const history=(s,back,forward)=>send(s,'historyChanged',{canGoBack:back,canGoForward:forward});
    history(one,true,false); history(two,false,true); history({...one,epoch:one.epoch+1},false,true); history(two,1,1);
    assert.deepEqual(api.state('s').tabs.map(t=>[t.id,t.canGoBack,t.canGoForward]),[[one.activeTab,true,false],[two.activeTab,false,true]]);
    const shortcuts=[]; api.subscribe('s',e=>{if(e.type==='shortcut') shortcuts.push(e.action);});
    const key=(s,action)=>send(s,'shortcut',{action}); key(two,'back');
    await api.setControl('s','user'); send(two,'paneVisibility',{visible:true}); key(one,'back');
    for (const action of ['back','forward','nextTab','prevTab','unknown']) key(two,action);
    send(two,'paneVisibility',{visible:false}); key(two,'prevTab');
    assert.deepEqual(shortcuts,['back','forward','nextTab','prevTab']);
  } finally {await api.shutdown();}
});
test('page history checks the selected tab, human control, protected ports and domain approval before dispatch',async()=>{
  const prompts=[]; let url='http://127.0.0.1:3333/';
  const pipe=fakeBrowserPipe({intercept:({payload})=>{
    if (payload.method==='Page.getNavigationHistory') return {currentIndex:1,entries:[{id:99,url},{id:100,url:'about:blank'}]};
  }});
  const api=createBrowserManager({protectedPorts:()=>[3333],askBeforeNewDomain:true,ask:({host})=>{prompts.push(host);return 'deny';},connectNative:pipe.connectNative});
  try {
    await api.mount('s',pipe.offerMount('s')); await api.tabNew('s','.'); const tabId=api.state('s').activeTab;
    await assert.rejects(api.navigate('s','back',{user:true,tabId})); await api.setControl('s','user');
    await assert.rejects(api.navigate('s','back',{user:true,tabId:'wrong'}));
    await assert.rejects(api.navigate('s','back',{user:true,tabId}),/protected/); url='https://history-denied.test/';
    await assert.rejects(api.navigate('s','back',{user:true,tabId}),/blocked/); assert.deepEqual(prompts,['history-denied.test']);
    assert.ok(!pipe.calls.some(c=>c.method==='Page.navigateToHistoryEntry'));
  } finally {await api.shutdown();}
});
test('a missing bootstrap denies tools; a paired agent can open hidden pages but HTTP controls need a mount',async()=>{
  for(const connected of [false,true]) {
    const {api,calls}=manager(undefined,undefined,connected);
    try {
      assert.equal(api.state('s').nativeOnly,true); assert.equal(api.state('s').nativeReason,connected?'mount':'pairing');
      await assert.rejects(api.open('s','.','about:blank',{user:true}),/Native desktop browser unavailable/);
      if (connected) {
        await api.open('s','.','about:blank'); assert.equal(api.list('s').tabs.length,1);
        assert.equal(api.state('s').binding,null); assert.ok((await api.snapshot('s')).refs.length);
        await assert.rejects(api.screenshot('s'),/Show this conversation/);
      } else {
        assert.throws(()=>api.list('s'),/Native desktop browser unavailable/);
        await assert.rejects(api.tabNew('s','.'),/Native desktop browser unavailable/); assert.deepEqual(calls,[]);
      }
    } finally {await api.shutdown();}
  }
});
test('dock auto-open hint is scoped to the agent opening a page, even before its first pane mount', async () => {
  const {api,mount}=manager();
  try {
    assert.equal(api.state('s').agentOpenedAt,0);
    await api.open('s','.','about:blank');
    const first = api.state('s').agentOpenedAt;
    assert.ok(first > 0);
    assert.equal(api.state('s').binding,null); // hidden until the main UI exchanges its ticket
    await mount(); await api.tabNew('s','.','about:blank',{user:true});
    assert.equal(api.state('s').agentOpenedAt,first);
    await api.tabNew('s','.');
    assert.ok(api.state('s').agentOpenedAt > first);
    assert.equal(api.state('other').agentOpenedAt,0);
    await api.close('s'); assert.equal(api.state('s').agentOpenedAt,0);
  } finally { await api.shutdown(); }
});
test('an overloaded extra open leaves the mounted page and its consent session intact', async () => {
  let full=false;
  const fixture=fakeBrowserPipe({intercept:({op})=>{
    if (full && op==='open') throw Object.assign(Error('limit'),{nativeCode:'limit'});
  }});
  const api=createBrowserManager({connectNative:fixture.connectNative});
  try {
    await api.mount('s',fixture.offerMount('s')); await api.tabNew('s','.'); const active=api.list('s').activeTab;
    full=true; await assert.rejects(api.tabNew('s','.'),{nativeCode:'limit'});
    assert.equal(api.state('s').nativeReason,null); assert.equal(api.list('s').activeTab,active); assert.equal(api.list('s').tabs.length,1);
    assert.ok(!fixture.calls.some(c=>c.op==='close'));
  } finally { await api.shutdown(); }
});
test('a timed-out first open retains a deny-only proxy to real exit or disconnect', async () => {
  let port;
  const fixture=fakeBrowserPipe({intercept:({op,payload})=>{
    if (op==='open') { port=payload.proxyPort; throw Object.assign(Error('timeout'),{nativeCode:'timeout'}); }
  }});
  const api=createBrowserManager({connectNative:fixture.connectNative});
  try {
    await api.mount('s',fixture.offerMount('s')); await assert.rejects(api.tabNew('s','.'),{nativeCode:'timeout'});
    const url=`http://127.0.0.1:${port}/`; assert.equal((await fetch(url)).status,403);
    fixture.disconnect(); await assert.rejects(fetch(url));
  } finally { await api.shutdown(); }
});
test('changing the pane preserves its binding; hidden tool commands stay scoped to the owning session',async()=>{
  const {api,mount,offerMount,disconnect,calls}=manager();
  try {
    await mount(); await api.open('s','.','https://fixture.test'); const before=api.state('s');
    for (let i=0;i<5;i++) {
      await api.mount('other',offerMount('other'));
      assert.equal(api.state('s').binding,null); assert.equal(api.state('s').nativeReason,'mount');
      await assert.rejects(api.tabNew('s','.',undefined,{user:true}),/Native desktop browser unavailable/);
      assert.ok((await api.snapshot('s')).refs.length); await mount();
      assert.equal(api.state('s').binding,before.binding); assert.equal(api.state('s').generation,before.generation);
    }
    assert.equal(calls.filter(c=>c.method==='Page.navigate').length,1); assert.ok(!calls.some(c=>c.op==='close'));
    disconnect(); assert.equal(api.state('s').nativeReason,'disconnected'); assert.deepEqual(api.state('s').tabs,[]);
  } finally {await api.shutdown();}
});
test('peer loss aborts approvals and rejects queued opens even after a fresh mount', async () => {
  const prompt=Promise.withResolvers(), decision=Promise.withResolvers();
  const {api,mount,calls,disconnect,reconnect}=manager(undefined,({signal})=>{prompt.resolve(signal); return decision.promise;});
  try {
    await mount(); const first=assert.rejects(api.open('s','.','https://fixture.test/')); const signal=await prompt.promise;
    const queued=assert.rejects(api.tabNew('s','.','about:blank'));
    disconnect(); assert.ok(signal.aborted); reconnect(); await api.retryPair();
    assert.equal(api.state('s').nativeReason,'disconnected'); assert.throws(()=>api.list('s'),/unavailable/);
    await mount(); decision.resolve('always'); await Promise.all([first,queued]);
    assert.deepEqual(api.state('s').tabs,[]); assert.ok(!calls.some(c=>c.op==='policy/grant'));
    assert.equal(calls.filter(c=>c.op==='open').length,1);
  } finally { decision.resolve('deny'); await api.shutdown(); }
});
for(const type of ['iframe','worker'])test(`native ${type}: no resume or network continuation when child guard fails`,async()=>{
  const {api,calls,event,mount}=manager('Fetch.enable');
  try {await mount();await api.open('s','.','about:blank');
    event('Target.attachedToTarget',{sessionId:'owned',targetInfo:{type},waitingForDebugger:true});await setImmediate();
    assert.ok(api.state('s').binding);assert.ok(!calls.some(e=>e.op==='close'));assert.ok(calls.some(e=>e.sessionId==='owned'&&e.method==='Fetch.enable'));
    assert.ok(!calls.some(e=>e.method==='Runtime.runIfWaitingForDebugger'||e.method==='Fetch.continueRequest'));
  }finally{await api.shutdown();}
});
test('three native tabs reuse project and sid, activation is binding scoped and old input cannot race a switch',async()=>{
  const {api,calls,mount}=manager();try {
    await mount();await api.tabNew('s','.','about:blank'); const one=api.list('s').activeTab;
    const [{ref}]=(await api.snapshot('s')).refs; await api.click('s',ref);
    assert.ok(calls.some(c=>c.tab===one && c.method==='Input.dispatchMouseEvent'));
    await api.tabNew('s','.','about:blank'); const two=api.list('s').activeTab;
    await assert.rejects(api.click('s',ref),/take a new snapshot/);
    await api.tabNew('s','.'); const three=api.list('s').activeTab;
    assert.equal(new Set([one,two,three]).size,3); assert.equal(new Set(calls.filter(x=>x.op==='open').map(x=>x.projectKey)).size,1);
    await api.tabSelect('s',one);assert.equal(api.state('s').binding,one);assert.deepEqual(calls.filter(x=>x.op==='activate').map(x=>x.tab),[one,two,three,one]);
    await assert.rejects(api.click('s',ref),/take a new snapshot/);
    assert.throws(()=>api.setControl('s','user',two));await api.tabClose('s',one);assert.equal(api.state('s').binding,two);
    assert.ok(calls.some(x=>x.op==='close'&&x.tab===one)); assert.ok(!calls.some(x=>x.method==='Page.startScreencast'));
  }finally{await api.shutdown();}
});
test('inert setup precedes activation and grants; crash, ownership and protected port checks',async()=>{
  const {api,calls,mount,event}=manager();try {
    await mount();await api.open('s','.','http://example.test/');const s=api.state('s');assert.equal(s.transport,'native');assert.equal(s.activeTab,s.binding);
    assert.ok(calls.findIndex(e=>e.method==='Fetch.enable')<calls.findIndex(e=>e.op==='activate'));
    assert.ok(calls.findIndex(e=>e.op==='activate')<calls.findIndex(e=>e.op==='policy/grant'));
    assert.ok(calls.findIndex(e=>e.op==='policy/grant')<calls.findIndex(e=>e.method==='Page.navigate'));
    await api.setControl('s','user');assert.equal(api.state('s').ownership,'user');await api.setControl('s','agent');
    await assert.rejects(api.open('s','.','http://127.0.0.1:3333/',{user:true}));
    assert.ok(!calls.some(e=>e.params?.url?.includes(':3333')||e.method?.startsWith('Emulation.')||e.method?.includes('Screencast')||e.method==='Browser.close'));
    event('failed',{});
    assert.equal(api.state('s').transport,'native');assert.equal(api.state('s').nativeReason,'host');
    await assert.rejects(api.open('s','.','about:blank'),/native.*host/i);assert.ok(api.state('s').generation>s.generation);
  }finally{await api.shutdown();}
});

test('seventeenth page evicts only a hidden idle conversation; listing and remount never replay its URL',async()=>{
  const {api,mount,offerMount,calls}=manager();
  try {
    await mount(); await api.open('s','.','https://fixture.test/saved');
    const old=api.list('s').activeTab; await api.mount('pinned',offerMount('pinned'));
    await api.tabNew('pinned','.'); for (let i=0;i<14;i++) await api.tabNew(`c${i}`,'.');
    assert.equal(api.list('s').tabs[0].evicted,undefined); await api.tabNew('last','.');
    await mount(); const saved=api.list('s'); assert.equal(saved.activeTab,old); assert.equal(saved.tabs[0].evictionReason,'memory');
    assert.equal(saved.tabs[0].url,'https://fixture.test/saved'); assert.equal(api.state('s').binding,null);
    assert.equal(calls.filter(x=>x.method==='Page.navigate').length,1); await assert.rejects(api.snapshot('s'),/Reopen/);
    await api.tabReopen('s',old); assert.notEqual(api.list('s').activeTab,old); assert.equal(api.list('s').tabs.length,1);
    assert.equal(calls.filter(x=>x.method==='Page.navigate').length,2);
    await api.closeProject('.'); assert.deepEqual(api.list('s').tabs,[]); assert.deepEqual(api.list('pinned').tabs,[]);
  } finally {await api.shutdown();}
});

test('default mode skips network interception, accepts cross-origin commits and retires pages before strict mode',async()=>{
  const pipe=fakeBrowserPipe(), grants=[];
  const api=createBrowserManager({connectNative:pipe.connectNative,createEgress:async()=>({port:3330,set:(origins,any)=>grants.push([Array.from(origins),any]),close(){}}),ask:()=>assert.fail('unexpected approval')});
  try {
    await api.open('s','.','http://127.0.0.1:3010'); pipe.event('Page.frameNavigated',{frame:{id:'main',url:'https://other.test/'}});
    assert.equal(api.state('s').url,'https://other.test/'); assert.equal(api.list('s').tabs.length,1);
    assert.ok(!pipe.calls.some(x=>x.method==='Fetch.enable' || x.params?.waitForDebuggerOnStart || x.op==='policy/grant'));
    assert.deepEqual(grants.at(-1),[[],{unrestricted:true}]); await api.setAskBeforeNewDomain(true);
    assert.deepEqual(grants.at(-1),[[],undefined]); assert.equal(api.list('s').tabs[0].evictionReason,'policy');
    assert.equal(pipe.calls.filter(x=>x.op==='open').length,1); assert.equal(pipe.calls.filter(x=>x.op==='close').length,1);
  } finally {await api.shutdown();}
});

test('archiving a conversation or tearing down its project cancels a first open waiting on settings',async()=>{
  const pipe=fakeBrowserPipe(), pref=Promise.withResolvers(); let archived=false;
  const api=createBrowserManager({connectNative:pipe.connectNative,askBeforeNewDomain:()=>pref.promise,isArchived:()=>archived});
  try {
    const open=api.open('s','.','about:blank'); await setImmediate();
    await api.closeProject('.'); pref.resolve(false); await assert.rejects(open);
    archived=true; await assert.rejects(api.open('s','.','about:blank'),/Unarchive/);
    assert.ok(!pipe.calls.some(x=>x.op==='open'));
  } finally {await api.shutdown();}
});

test('two pane tickets are independent; losing a pane does not transfer or revoke human ownership',async()=>{
  const pipe=fakeBrowserPipe(); let receive;
  const api=createBrowserManager({connectNative:fn=>{receive=fn; return pipe.connectNative(fn);}});
  function offer(paneId,sid) {
    const ticket=sid ? hex() : '';
    receive({tab:'',epoch:0,event:'mount',params:{paneId,sid,ticket}}); return ticket;
  }
  try {
    await api.mount('a',offer('left','a')); await api.tabNew('a','.');
    await api.mount('b',offer('right','b')); await api.tabNew('b','.');
    const a=api.state('a').binding, b=api.state('b').binding;
    await api.setControl('a','user'); offer('left','');
    assert.equal(api.state('a').binding,null); assert.equal(api.state('a').ownership,'user');
    assert.equal(api.state('b').binding,b); assert.ok((await api.snapshot('b')).refs.length);
    await api.mount('a',offer('left','a')); assert.equal(api.state('a').binding,a); assert.equal(api.state('a').ownership,'user');
    await api.setControl('a','agent'); assert.ok((await api.snapshot('a')).refs.length);
    pipe.event('deniedNavigation',{url:'file:///invalid',frame:true});
    assert.equal(api.state('b').binding,b); assert.ok(!pipe.calls.some(x=>x.op==='close'));
    await api.mount('a',offer('right','a')); // Afficher ici replaces b, not either page.
    offer('left',''); // A late release from the old panel cannot unmount the new one.
    assert.equal(api.state('a').binding,a); assert.equal(api.state('b').binding,null);
    assert.ok((await api.snapshot('b')).refs.length); assert.equal(api.list('b').activeTab,b);
  } finally {await api.shutdown();}
});

for (const strict of [false,true]) test(`stale or unsupported children do not retire their parent (questions ${strict})`,async()=>{
  const pipe=fakeBrowserPipe(), api=createBrowserManager({connectNative:pipe.connectNative,askBeforeNewDomain:strict});
  try {
    await api.open('s','.','about:blank'); const tab=api.list('s').activeTab;
    for (const waitingForDebugger of [false,true]) pipe.event('Target.attachedToTarget',{sessionId:'unsupported',targetInfo:{type:'shared_worker'},waitingForDebugger});
    pipe.event('Target.detachedFromTarget',{sessionId:'already-gone'});
    pipe.event('Inspector.detached',{},'unknown'); await setImmediate();
    assert.equal(api.list('s').activeTab,tab); assert.ok((await api.snapshot('s')).refs.length);
    assert.ok(!pipe.calls.some(x=>x.op==='close' || x.method==='Runtime.runIfWaitingForDebugger'));
  } finally {await api.shutdown();}
});

test('a frame gone before the answer does not retire its page, nor lets anything through',async()=>{
  const gone=()=>Promise.reject(Object.assign(new Error('gone'),{nativeCode:'host'}));
  const pipe=fakeBrowserPipe({intercept:({op,payload})=>op==='cdp' && payload.params?.requestId==='gone' ? gone() : undefined});
  const api=createBrowserManager({connectNative:pipe.connectNative,askBeforeNewDomain:true,ask:async()=>'once'});
  const settle=async()=>{for (let i=0;i<20;i++) await setImmediate();};
  const ask=async(requestId,url,sessionId)=>{pipe.event('Fetch.requestPaused',{requestId,frameId:'frame',resourceType:'Document',request:{url}},sessionId); await settle();};
  const answered=id=>pipe.calls.some(x=>x.params?.requestId===id);
  try {
    await api.open('s','.','https://site.test/'); const tab=api.list('s').activeTab;
    pipe.event('Target.attachedToTarget',{sessionId:'child',targetInfo:{type:'iframe'},waitingForDebugger:true}); await settle();
    assert.ok(pipe.calls.some(x=>x.method==='Runtime.runIfWaitingForDebugger' && x.sessionId==='child'));
    await ask('gone','https://site.test/a'); await ask('gone','file:///C:/a.html');
    await ask('near','https://other.test/'); assert.ok(answered('near'));
    pipe.event('Target.detachedFromTarget',{sessionId:'child'});
    await ask('late','https://site.test/b','child'); assert.ok(!answered('late')); // Forgotten: held for good.
    assert.equal(api.list('s').activeTab,tab); assert.ok(!pipe.calls.some(x=>x.op==='close'));
  } finally {await api.shutdown();}
});

test('a held navigation only waits for the user and the host: Chromium answers nothing else until its end',async()=>{
  const pipe=fakeBrowserPipe(), asked=[];
  const api=createBrowserManager({connectNative:pipe.connectNative,askBeforeNewDomain:true,ask:async({host})=>{asked.push(host); return 'once';}});
  const held=async(requestId,url,more)=>{
    const from=pipe.calls.length;
    pipe.event('Fetch.requestPaused',{requestId,frameId:'main',resourceType:'Document',request:{url},...more});
    for (let i=0;i<20;i++) await setImmediate();
    return pipe.calls.slice(from).map(x=>x.method || `${x.op} ${x.origin} ${x.scope}`);
  };
  try {
    await api.mount('s',pipe.offerMount('s')); await api.open('s','.','https://site.test/',{user:true}); await api.setControl('s','user');
    const redirect={responseStatusCode:302,responseHeaders:[{name:'location',value:'https://cdn.test/file'}]};
    assert.deepEqual(await held('redirect','https://site.test/file',redirect),
      ['policy/revoke https://site.test top','policy/grant https://cdn.test top','policy/revoke https://site.test frame','policy/grant https://cdn.test frame','Fetch.continueRequest']);
    pipe.event('Page.frameNavigated',{frame:{id:'main',url:'https://cdn.test/'}});
    // A click there: the host refused it already, and the page keeps what it was given.
    assert.deepEqual(await held('click','https://site.test/'),['Fetch.failRequest']);
    // What a page is made of never asks: a refused image is no reason to stop an agent either.
    await api.setControl('s','agent'); const [{ref}]=(await api.snapshot('s')).refs, click=api.click('s',ref);
    const image=async url=>(await held(url,url,{resourceType:'Image'})).filter(name=>/^Fetch/.test(name));
    assert.deepEqual([await image('https://ads.test/i.png'),await image('https://cdn.test/i.png')],[['Fetch.failRequest'],['Fetch.continueRequest']]);
    assert.equal((await click).ref,ref); assert.deepEqual(asked,['cdn.test']);
  } finally {await api.shutdown();}
});

test('strict admission overflow refuses just the extra request',async()=>{
  const pipe=fakeBrowserPipe(), decision=Promise.withResolvers();
  const api=createBrowserManager({connectNative:pipe.connectNative,askBeforeNewDomain:true,ask:()=>decision.promise});
  try {
    await api.open('s','.','about:blank'); const tab=api.list('s').activeTab;
    for (let i=0;i<65;i++) pipe.event('Fetch.requestPaused',{requestId:`req-${i}`,resourceType:'Image',request:{url:'https://fixture.test/image'}});
    await setImmediate(); assert.ok(pipe.calls.some(x=>x.method==='Fetch.failRequest' && x.params.requestId==='req-64'));
    decision.resolve('deny'); await setImmediate(); assert.equal(api.list('s').activeTab,tab);
    assert.ok(!pipe.calls.some(x=>x.op==='close' || x.method==='Fetch.continueRequest'));
  } finally {decision.resolve('deny'); await api.shutdown();}
});

test('an ordinary open enables the real proxy for a local HTTP destination, then a mode switch immediately denies it',async()=>{
  const website=createServer((_req,res)=>res.end('fixture'));
  await new Promise(ok=>website.listen(0,'127.0.0.1',ok));
  const url=`http://127.0.0.1:${website.address().port}/`;
  const pipe=fakeBrowserPipe(), api=createBrowserManager({connectNative:pipe.connectNative});
  try {
    await api.open('s','.',url); const {proxyPort}=pipe.calls.find(x=>x.op==='open');
    const request=()=>new Promise((resolve,reject)=>{
      get({hostname:'127.0.0.1',port:proxyPort,path:url,agent:false},res=>{res.resume();resolve(res.statusCode);}).on('error',reject);
    });
    assert.equal(await request(),200);
    await api.setAskBeforeNewDomain(true); assert.equal(await request(),403);
  } finally {await api.shutdown(); await new Promise(ok=>website.close(ok));}
});

for(const human of [false,true]) test(`strict popup permission is checked before allocation, human=${human}`,async()=>{
  const pipe=fakeBrowserPipe(), prompts=[]; let choice='deny';
  const api=createBrowserManager({connectNative:pipe.connectNative,askBeforeNewDomain:true,
    ask:async({host})=>{prompts.push(host); return choice;}});
  try {
    await api.mount('s',pipe.offerMount('s')); await api.tabNew('s','.','https://fixture.test/',{user:true});
    if(human) await api.setControl('s','user'); const first=api.list('s').activeTab;
    pipe.event('popupRequested',{url:'https://other.test/refused'}); await setImmediate();
    assert.deepEqual(prompts,['other.test']); assert.equal(api.list('s').activeTab,first);
    assert.equal(pipe.calls.filter(x=>x.op==='open').length,1);
    choice='once'; pipe.event('popupRequested',{url:'https://other.test/accepted'});
    await setImmediate(); await setImmediate();
    const tabs=api.list('s'); assert.equal(tabs.tabs.length,2); assert.notEqual(tabs.activeTab,first);
    assert.deepEqual(prompts,['other.test','other.test']); assert.equal(api.state('s').url,'https://other.test/accepted');
    assert.ok(!pipe.calls.some(x=>x.op==='close'));
  } finally {await api.shutdown();}
});

test('hidden key input and submit explain the visibility requirement before inserting text',async()=>{
  const {api,calls}=manager();
  try {
    await api.open('s','.','about:blank'); const [{ref}]=(await api.snapshot('s')).refs;
    await assert.rejects(api.press('s','Enter'),/Show this conversation/);
    await assert.rejects(api.type('s',ref,'draft',{submit:true,language:'fr'}),/Affichez le navigateur/);
    assert.ok(!calls.some(c=>c.method==='DOM.focus' || c.method?.startsWith('Input.')));
    await api.type('s',ref,'draft'); assert.equal(calls.filter(c=>c.method==='Input.insertText').length,1);
  } finally {await api.shutdown();}
});
