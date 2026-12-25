import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { setImmediate } from 'node:timers/promises';
import { createStudioBrowser } from '../lib/browser-studio.mjs';
import { fakeBrowserPipe } from './helpers.mjs';

// Neither native navigation nor the directory needs a mounted display to work.
function fixture() {
  const pipe = fakeBrowserPipe(), runs = new Map(); let receive;
  const browser = createStudioBrowser({store:{history:async id => ({id,cwd:'.'})},runs,connectNative:fn => { receive = fn; return pipe.connectNative(fn); }});
  const post = (action,body) => browser.http({path:`/api/browser/${action}`,method:'POST',readBody:() => body,json:(_,status,data) => data});
  async function stream() {
    const frames = [], res = new EventEmitter();
    Object.assign(res,{writeHead(){},write(text){
      if (text.startsWith('retry: ')) return true;
      const [,type,data] = /^event: (.+)\ndata: (.+)\n\n$/.exec(text);
      frames.push({type,...JSON.parse(data)});
    },end(){ this.writableEnded = true; this.emit('close'); }});
    await browser.http({path:'/api/browser/live-stream',method:'GET',url:new URL('http://localhost'),res});
    return {frames,id:frames[0].streamId,close:() => res.end(),rows:() => frames.at(-1).sessions};
  }
  function offer(ticket = randomBytes(32).toString('hex')) {
    receive({tab:'',epoch:0,event:'directoryTicket',params:{ticket}}); return ticket;
  }
  const event = (page,event,params,epoch=page.epoch) => receive({tab:page.tab,epoch,event,params});
  return {api:browser.manager,tool:browser.tool,close:browser.close,pipe,runs,post,stream,offer,event};
}

test('directory promotion requires a private fresh grant; reset, stream close and pair loss revoke it',async () => {
  const f = fixture();
  try {
    await f.api.tabNew('hidden','.');
    const a = await f.stream(); assert.deepEqual(a.frames.map(x => x.type),['live-ready']);
    await assert.rejects(f.post('live-watch',{streamId:a.id}),{status:403});
    const b = await f.stream(), ticket = f.offer(), watch = (s,t) => f.post('live-watch',{streamId:s.id,ticket:t});
    const mute = t => f.post('live-mute',{ticket:t,targetSessionId:'hidden',muted:true});
    await assert.rejects(mute(ticket),{status:403}); // Not promoted.
    await watch(b,ticket); assert.equal(b.rows()[0].sessionId,'hidden');
    assert.ok(!JSON.stringify(b.frames).includes(ticket));
    assert.ok(!Object.hasOwn(f.api.state('hidden'),'sessions'));
    await assert.rejects(watch(b,ticket),{status:409});
    const other = await f.stream(); await assert.rejects(watch(other,ticket),{status:403});
    const c = await f.stream(), next = f.offer(); assert.deepEqual(b.rows(),[]);
    await assert.rejects(mute(ticket),{status:403}); await watch(c,next);
    c.close(); await assert.rejects(mute(next),{status:403});
    const d = await f.stream(), last = f.offer(); await watch(d,last);
    f.offer(''); assert.deepEqual(d.rows(),[]); await assert.rejects(mute(last),{status:403});
    const e = await f.stream(), final = f.offer(); await watch(e,final);
    f.pipe.disconnect(); assert.deepEqual(e.rows(),[]); await assert.rejects(mute(final),{status:403});
  } finally { await f.close(); }
});

test('the page follows its window, except while the agent of the current message has used it',async () => {
  const f = fixture(), run = {id:'run',sessionId:'s',cwd:'.',status:'running',browser:true}, caller = {ownerId:'run',rootSessionId:'s'};
  const control = (owner,borrow) => f.post('control',{sessionId:'s',control:owner,borrow}), now = () => f.api.state('s').control;
  try {
    await f.api.mount('s',f.pipe.offerMount('s')); await f.api.tabNew('s','.');
    await control('user',true); assert.equal(now(),'user');
    // At work without the browser, the agent does not hold it; it takes it back when it needs it.
    f.runs.set('run',run); await control('agent'); await control('user',true); assert.equal(now(),'user');
    await f.tool('browser_snapshot',caller,{}); assert.equal(now(),'agent');
    await assert.rejects(control('user',true),{status:409}); assert.equal(now(),'agent');
    // Taken with the button, it stays with the user.
    await control('user'); await assert.rejects(f.tool('browser_snapshot',caller,{}),/Return browser control/); assert.equal(now(),'user');
    await control('agent'); f.runs.clear(); await control('user',true); assert.equal(now(),'user');
  } finally { await f.close(); }
});

test('one connection carries every panel, survives the directory, and frees them all with itself',async () => {
  const f = fixture();
  try {
    const s = await f.stream(), seen = () => s.frames.filter(x => x.type === 'state').map(x => x.sessionId);
    const watch = (action,sessionId,extra) => f.post(action,{streamId:s.id,sessionId,...extra});
    await assert.rejects(f.post('watch',{streamId:'other',sessionId:'a'}),{status:409}); await assert.rejects(watch('watch','../a'),{status:400});
    await watch('watch','a'); await watch('watch','b'); assert.deepEqual(seen(),['a','b']);
    assert.equal(s.frames.at(-1).nativeOnly,true);
    // Losing the directory asks for another promotion on the same connection.
    const ticket = f.offer(); await f.post('live-watch',{streamId:s.id,ticket});
    f.offer(''); assert.deepEqual(s.frames.slice(-2).map(x => [x.type,x.streamId || x.sessions]),[['live-sessions',[]],['live-ready',s.id]]);
    const next = f.offer(); await f.post('live-watch',{streamId:s.id,ticket:next});
    const free = '_free-'+'1'.repeat(32); await assert.rejects(watch('watch',free),{status:403});
    await f.post('mount',{sessionId:free,ticket:f.pipe.offerMount(free)});
    assert.ok(!seen().includes(free),'not without asking');
    const before = seen().length; await watch('unwatch','a'); f.api.emit('a'); assert.equal(seen().length,before);
    f.api.emit('b'); assert.equal(seen().length,before+1);
    s.close(); f.api.emit('b'); assert.equal(seen().length,before+1);
    await assert.rejects(watch('watch','b'),{status:409}); await assert.rejects(f.post('live-mute',{ticket:next,targetSessionId:'a',muted:true}),{status:403});
  } finally { await f.close(); }
});

test('directory pushes only live summaries, actual audio across background tabs, bounded title and host without path',async () => {
  const f = fixture(), {api,pipe} = f;
  try {
    const s = await f.stream(), ticket = f.offer(); await f.post('live-watch',{ticket,streamId:s.id}); assert.deepEqual(s.rows(),[]);
    await api.open('a','.','https://fixture.test/private?name=private'); const a = pipe.calls.findLast(c=>c.op==='open');
    await api.tabNew('a','.','https://second.test/secret?value=private'); const b = pipe.calls.findLast(c=>c.op==='open');
    await api.tabNew('b','./b'); const before = s.frames.length;
    f.event(a,'audioChanged',{playing:'yes'}); f.event(b,'titleChanged',{title:'old'},b.epoch+3);
    await setImmediate(); assert.equal(s.frames.length,before);
    f.event(a,'audioChanged',{playing:true}); f.event(b,'titleChanged',{title:'T'.repeat(800)});
    await setImmediate(); assert.deepEqual(s.rows()[0],{sessionId:'a',cwd:'.',tabCount:2,title:'T'.repeat(512),host:'second.test',playing:true,muted:false,displayed:false});
    assert.ok(!JSON.stringify(s.rows()).includes('private')); assert.ok(!JSON.stringify(s.rows()).includes(b.tab));
    const unchanged = s.frames.length; f.event(a,'audioChanged',{playing:true}); api.emit('a');
    await setImmediate(); assert.equal(s.frames.length,unchanged);
    const mute = muted => f.post('live-mute',{ticket,targetSessionId:'a',muted});
    await assert.rejects(mute('yes'),{status:400}); await mute(true);
    assert.deepEqual(pipe.calls.filter(c=>c.op==='mute').map(c=>c.tab),[a.tab,b.tab]);
    assert.equal(s.rows()[0].muted,true); assert.equal(s.rows()[0].playing,true);
    await api.tabNew('a','.'); const c = pipe.calls.findLast(c=>c.op==='open');
    const ops = pipe.calls.filter(x=>x.tab===c.tab).map(x=>x.op);
    assert.ok(ops.includes('mute') && ops.indexOf('mute') < ops.indexOf('activate'));
    await mute(false); assert.equal(pipe.calls.filter(c=>c.op==='mute' && !c.muted).length,3);
    await api.tabClose('a',a.tab); assert.equal(s.rows()[0].playing,false);
    const mount = pipe.offerMount('a'); await api.mount('a',mount); assert.equal(s.rows()[0].displayed,true);
    f.runs.set('r',{id:'r',sessionId:'a',status:'running',browser:true});
    const close = confirm => f.post('live-close',{ticket,targetSessionId:'a',confirm});
    assert.deepEqual(await close(false),{needsConfirmation:true}); assert.equal(api.list('a').tabs.length,2);
    await close(true); assert.deepEqual(s.rows().map(r=>r.sessionId),['b']);
    assert.equal(api.state('a').nativeReason,null); // Empty pane still has its original display ticket.
    f.event(a,'audioChanged',{playing:true}); await setImmediate(); assert.equal(s.rows()[0].playing,false);
  } finally { await f.close(); }
});

test('memory eviction, reopening, policy reset and project teardown never list retained placeholders',async () => {
  const f = fixture();
  try {
    const s = await f.stream(), ticket = f.offer(); await f.post('live-watch',{ticket,streamId:s.id});
    await f.api.tabNew('first','.'); const saved = f.api.list('first').activeTab;
    await f.post('live-mute',{ticket,targetSessionId:'first',muted:true});
    for (let i=0;i<16;i++) await f.api.tabNew(`s${i}`,'.');
    assert.equal(s.rows().length,16); assert.equal(s.rows().some(r=>r.sessionId==='first'),false);
    assert.equal(f.api.list('first').tabs[0].evicted,true);
    await f.api.mount('first',f.pipe.offerMount('first')); await f.api.tabReopen('first',saved);
    assert.equal(s.rows().find(r=>r.sessionId==='first').muted,false);
    await f.api.setAskBeforeNewDomain(true); assert.deepEqual(s.rows(),[]);
    await f.api.tabNew('unrelated','./another'); await f.api.closeProject('./another'); assert.deepEqual(s.rows(),[]);
  } finally { await f.close(); }
});

test('at the limit, a panel in sight keeps its page and one that waits in a hidden tab gives it up',async () => {
  const f = fixture();
  try {
    for (let i=0;i<16;i++) await f.api.tabNew(`t${i}`,'.');
    const page = f.pipe.calls.find(c=>c.op==='open' && c.sid==='t0'), evicted = id => !!f.api.list(id).tabs[0].evicted;
    await f.api.mount('t0',f.pipe.offerMount('t0')); f.event(page,'paneVisibility',{visible:true});
    await f.api.tabNew('one','.'); assert.deepEqual([evicted('t0'),evicted('t1')],[false,true]);
    f.event(page,'paneVisibility',{visible:false});
    for (let i=2;i<16;i++) await f.api.tabNew(`u${i}`,'.');
    assert.equal(evicted('t0'),false,'the last one used'); await f.api.tabNew('two','.'); assert.equal(evicted('t0'),true);
  } finally { await f.close(); }
});
