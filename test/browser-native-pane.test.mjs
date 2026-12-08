import test from 'node:test';
import assert from 'node:assert/strict';
import {nativeCore} from '../public/browser-native.js';
import {updateNativeOverlay} from '../lib/browser-native-overlay.mjs';

test('native eligibility requires the loopback desktop main bridge, not just a local URL',()=>{
  const core={invoke(){}}, w={location:{hostname:'127.0.0.1',protocol:'http:'},__TAURI__:{core}};
  assert.equal(nativeCore(w),null); w.__PRIME_STUDIO_DESKTOP__=true; assert.equal(nativeCore(w),core);
  delete w.__TAURI__; assert.equal(nativeCore(w),null); // A desktop may exist before its bridge is ready.
  w.__TAURI__={core}; w.location.hostname='studio.example'; assert.equal(nativeCore(w),null);
});
test('overlay uses isolated-world node handles for current refs, ignores stale updates and coalesces',async()=>{
  const calls=[], t={frame:'main',generation:1,control:'agent',refs:[{ref:'e1'}],byRef:new Map([['e1',17]]),
    async send(method,p){calls.push([method,p]); if(method==='Page.createIsolatedWorld')return {executionContextId:9};
      if(method==='DOM.resolveNode')return {object:{objectId:'node-in-isolated-world'}};return {};}};
  await updateNativeOverlay(t,{generation:0,refs:true,hit:null}); assert.equal(calls.length,0);
  await updateNativeOverlay(t,{generation:1,refs:true,hit:null});
  assert.equal(calls[0][0],'Page.createIsolatedWorld'); assert.equal(calls[1][1].executionContextId,9);
  const args=calls.at(-1)[1].arguments; assert.deepEqual(args[0].value,['e1']); assert.equal(args[4].objectId,'node-in-isolated-world');
  t.lastAction={ref:'e1'};
  await updateNativeOverlay(t,{generation:1,refs:true,hit:'e1'}); assert.equal(calls.length,4);
  assert.deepEqual(calls.at(-1)[1].arguments.slice(0,4),[{value:null},{value:'e1'},{value:'e1'},{value:true}]);
  const first=updateNativeOverlay(t,{generation:1,refs:true,hit:null});
  updateNativeOverlay(t,{generation:1,refs:true,hit:'e1'}); updateNativeOverlay(t,{generation:1,refs:false,hit:null}); await first;
  assert.equal(calls.at(-1)[1].arguments[3].value,false);
});
test('a navigation during node resolution cannot paint the old generation',async()=>{
  let painted=false; const t={frame:'main',generation:1,refs:[{ref:'e1'}],byRef:new Map([['e1',3]]),
    async send(method){if(method==='Page.createIsolatedWorld')return {executionContextId:4}; if(method==='DOM.resolveNode'){t.generation++;return {object:{objectId:'old'}};}painted=true;}};
  await updateNativeOverlay(t,{generation:1,refs:true,hit:null}); assert.equal(painted,false);
});
