// Local frontend contract fixture. This checks DOM/focus/render ordering, not
// authentication, Win32 clipping, input ownership, or actual screen scanout.
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {launchStudioBrowser} from './fixtures/browser.mjs';
const modules=new Map();
for (const file of ['browser-address.js','browser-operation-error.js','browser-native.js','browser-canvas.js','browser-device.js','browser-device-input.js','browser-session-menu.js','browser-afar.js','browser-site.js','desktop-storage.js','browser.js','i18n.js','i18n-core.js','translations.js'])
  modules.set('/'+file,await readFile(new URL('../public/'+file,import.meta.url)));
// A site that scrolls screen by screen, such as short videos, goes to the next one at the
// least change of size: whatever the canvas does, its page must notice nothing at all.
// What the application asks of WebView2 is asked here of the same engine.
async function checkScroll(page,sizes) {
  assert.equal(new Set(sizes.map(String)).size,1);
  const site=await browser.newPage(), cdp=await site.context().newCDPSession(site);
  const [width,height]=sizes[0], draw=scale=>cdp.send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:0,mobile:false,scale,dontSetVisibleSize:true});
  await draw(1);
  await site.setContent(`<style>body{margin:0}#b{height:100vh;overflow-y:scroll;scroll-snap-type:y mandatory}section{height:100vh;scroll-snap-align:start;scroll-snap-stop:always}</style>
    <div id="b">${'<section></section>'.repeat(9)}</div>`);
  await site.evaluate(async()=>{b.scrollTop=innerHeight*4;await new Promise(r=>setTimeout(r,200));window.seen=[];
    for(const type of ['resize','scroll','wheel','keydown','blur','visibilitychange'])addEventListener(type,()=>seen.push(type),true);window.now=()=>[innerWidth,innerHeight,devicePixelRatio,b.scrollTop].join();window.before=now();});
  for(const scale of [.8,.51,.3,.04,.45,1.3,2,1]){await draw(scale);await site.evaluate(async()=>{for(let i=0;i<3;i++)await new Promise(requestAnimationFrame);if(now()!==before)seen.push(now());});}
  assert.deepEqual(await site.evaluate(()=>seen),[]);
  await site.close();
}
// The canvas: the page stays out of sight and its images are drawn in the document. Only a page
// that cannot be drawn, such as a protected video, is posed over it, at rest and uncovered.
async function checkCanvas(page) {
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  await page.setContent(`<style>.canvas{position:fixed;inset:0;overflow:clip}.canvas-world{transform-origin:0 0;transform:translate(40px,30px) scale(.8)}
    .canvas-window,#stage,#frame{position:absolute;width:500px;height:400px}.browser-live{position:absolute;pointer-events:none}</style>
    <button id="away">Away</button><div class="canvas" tabindex="0"><div class="canvas-world" data-level="near"><article class="canvas-window"><div class="canvas-window-live">
    <div id="stage"><div id="frame"></div></div></div></article></div></div>`);
  await page.evaluate(async()=>{
    Object.defineProperty(window,'chrome',{configurable:true,value:{webview:Object.assign(new EventTarget(),{releaseBuffer:()=>{freed++;}})}});
    Object.assign(window,{calls:[],zooms:[],mouse:[],uses:[],freed:0,failures:0,__PRIME_STUDIO_DESKTOP__:true});
    const {createNativePane}=await import('/browser-native.js');
    Object.assign(window,await import('/browser-canvas.js'));
    window.__TAURI__={core:{async invoke(op,p){
      if(op==='native_pane_mount')return 'ticket';
      if(op==='native_pane_layout'){calls.push(p);await new Promise(r=>setTimeout(r,10));return p.seq;}
      throw Error(op);
    }}};
    window.show=(more={})=>pane.state({transport:'native',binding:'test',epoch:7,generation:1,...more});
    window.pane=createNativePane({stage,frame,mount:async()=>{},report:()=>{failures++;},refresh:()=>show(),onUse:on=>uses.push(on),
      input:async events=>{mouse.push(events);await new Promise(r=>setTimeout(r,40));return window.answer;}});pane.mount('a');
    window.host=document.querySelector('.canvas');window.last=()=>calls.at(-1);window.view=()=>frame.querySelector('.browser-live');
    // As the application does: a counter, the last image and its size, then three images.
    const head=64,room=1000*800*4;let memory,count=0;
    window.share=()=>{memory=new ArrayBuffer(head+3*room);const e=new Event('sharedbufferreceived');e.additionalData={studioPage:'test',head,room};e.getBuffer=()=>memory;chrome.webview.dispatchEvent(e);};
    window.paint=(w,h,red)=>{const slot=++count%3,pixels=new Uint8Array(memory,head+slot*room,w*h*4);for(let i=0;i<pixels.length;i+=4)pixels.set([0,0,red,255],i);new Uint32Array(memory,0,4).set([count,slot,w,h]);};
    window.seenRed=()=>view()?.getContext('2d').getImageData(5,5,1,1).data[0];
    host.addEventListener('wheel',e=>zooms.push([e.clientX,e.clientY,Math.round(e.deltaY),e.ctrlKey]));
  });
  const world=css=>page.evaluate(css=>{document.querySelector('.canvas-world').style.transform=css;},css);
  const use=on=>page.evaluate(on=>document.querySelector('.canvas-window').classList.toggle('is-used',on),on);
  const parked=()=>page.waitForFunction(()=>last()?.canvas.parked), posed=()=>page.waitForFunction(()=>last()?.canvas.parked===false);
  await parked();
  assert.deepEqual(await page.evaluate(()=>[last().rect.slice(2),last().canvas,last().visible,!!view(),pane.blocked,pane.used]),
    [[500,400],{zoom:1,draw:1,parked:true,passive:true,quiet:false},true,false,false,false]);
  // Drawn for the pixels it covers, at the size of the page in its window.
  await page.evaluate(()=>{share();paint(500,400,200);});await page.waitForFunction(()=>seenRed()===200);
  assert.deepEqual(await page.evaluate(()=>[view().width,view().height,view().style.width,view().style.height]),[400,320,'500px','400px']);
  // The page goes on during a movement, and is asked nothing.
  const moved=await page.evaluate(async()=>{
    const before=calls.length,seen=[];host.classList.add('is-moving');
    for(let i=1;i<9;i++){document.querySelector('.canvas-world').style.transform=`translate(40px,30px) scale(${1-i/10})`;paint(500,400,i*20);await new Promise(requestAnimationFrame);await new Promise(requestAnimationFrame);seen.push([seenRed()===i*20,view().width===Math.round(500*(1-i/10))]);}
    return [seen.flat().every(Boolean),calls.length-before,liftPages()];});
  assert.deepEqual(moved,[true,0,true]);
  await page.evaluate(()=>host.classList.remove('is-moving'));
  // Seen larger, it is drawn larger once nothing moves: the last image stays until then.
  await world('translate(40px,30px) scale(1.5)');await page.waitForFunction(()=>last().canvas.draw===1.5);
  assert.deepEqual(await page.evaluate(()=>[seenRed(),last().rect.slice(2)]),[160,[500,400]]);
  await page.evaluate(()=>paint(750,600,90));await page.waitForFunction(()=>seenRed()===90 && view().width===750 && view().style.width==='500px');
  // Over a field with a list, it is drawn at its own scale: the list would not stay in place.
  const field=delta=>page.evaluate(delta=>dispatchEvent(new CustomEvent('studio:browser-canvas',{detail:{binding:'test',epoch:7,kind:'field',delta}})),delta);
  await field(1);await page.waitForFunction(()=>last().canvas.draw===1);assert.equal(await page.evaluate(()=>seenRed()),90);
  await field(0);await page.waitForFunction(()=>last().canvas.draw===1.5);
  await world('translate(-2000px,30px)');await page.waitForFunction(()=>last().canvas.quiet);
  await world('translate(75px,30px)');await page.waitForFunction(()=>!last().canvas.quiet && last().canvas.draw===1);
  // Only the window in use gives its mouse to the page: in order, one message at a time.
  await page.mouse.click(200,120);assert.deepEqual(await page.evaluate(()=>[mouse,uses]),[[],[]]);
  await use(true);await page.waitForFunction(()=>!last().canvas.passive);
  await page.mouse.move(275,130);await page.mouse.down();await page.mouse.move(300,150);await page.mouse.move(700,160);await page.mouse.up();
  await page.mouse.move(275,130);await page.mouse.wheel(0,100);await page.mouse.wheel(0,50);await page.keyboard.down('Control');await page.mouse.wheel(0,100);await page.keyboard.up('Control');await page.waitForTimeout(400);
  const given=await page.evaluate(()=>mouse), flat=given.flat();
  assert.deepEqual(flat.filter(e=>[0x201,0x202].includes(e.kind)).map(e=>[e.kind,e.keys,...e.at,...e.corner,e.zoom]),[[0x201,1,200,100,275,130,1],[0x202,0,625,130,700,160,1]]);
  assert.ok(flat.some(e=>e.kind===0x200 && e.keys===1 && e.at[0]===625));
  assert.equal(flat.filter(e=>e.kind===0x20a).reduce((sum,e)=>sum+e.data,0),-180);
  assert.ok(given.length<flat.length);assert.deepEqual(await page.evaluate(()=>[uses,pane.used,zooms.splice(0).filter(([,,,ctrl])=>ctrl).length]),[[true],true,1]);
  // The middle button moves the canvas: nothing of it reaches the page.
  await page.mouse.move(275,130);await page.waitForTimeout(120);await page.evaluate(()=>{mouse.length=0;});
  await page.mouse.down({button:'middle'});await page.mouse.move(300,150);await page.mouse.move(340,170);await page.mouse.up({button:'middle'});await page.waitForTimeout(150);
  assert.deepEqual(await page.evaluate(()=>mouse.flat()),[]);
  // A page that cannot be drawn is posed there, at rest, until something moves or covers it.
  const tell=detail=>page.evaluate(detail=>dispatchEvent(new CustomEvent('studio:browser-canvas',{detail:{binding:'test',epoch:7,...detail}})),detail);
  const drive=(kind,x,y,delta=0)=>tell({kind,x,y,delta});
  await tell({binding:'other',kind:'native'});await page.waitForTimeout(60);assert.equal(await page.evaluate(()=>last().canvas.parked),true);
  await tell({kind:'native'});await posed();
  assert.deepEqual(await page.evaluate(()=>[last().rect.map(Math.round),last().canvas.zoom]),[[75,30,500,400],1]);
  await world('translate(40px,30px) scale(.3)');await page.waitForFunction(()=>last().canvas.zoom===.3);await world('translate(75px,30px)');await posed();
  assert.deepEqual(await page.evaluate(async()=>{let turns=0;while(!liftPages()){turns++;await new Promise(requestAnimationFrame);}host.classList.add('is-moving');return [turns>0,last().canvas.parked,last().visible];}),[true,true,true]);
  await page.evaluate(()=>host.classList.remove('is-moving'));await posed();
  await page.evaluate(()=>{const n=document.createElement('article');n.className='canvas-window';n.id='other';n.style.left='450px';document.querySelector('.canvas-world').append(n);});
  await parked();await page.evaluate(()=>document.querySelector('#other').remove());await posed();
  await page.evaluate(()=>{const n=document.createElement('div');n.className='dock-menu';n.style='position:fixed;left:90px;top:90px;width:50px;height:50px';document.body.append(n);});
  await parked();await page.evaluate(()=>document.querySelector('.dock-menu').remove());await posed();
  await world('translate(-20px,30px)');await parked();await world('translate(75px,30px)');await posed();
  // Control and the middle button over it reach the canvas as if they were made there.
  await drive('wheel',210,120,120);assert.deepEqual(await page.evaluate(()=>zooms),[[210,120,-100,true]]);
  await page.evaluate(()=>{window.seen=[];mouse.length=0;for(const type of ['pointerdown','pointermove','pointerup','keydown','keyup'])host.addEventListener(type,e=>seen.push([type,e.key??e.buttons,e.ctrlKey,e.clientX]));});
  for(const [kind,x] of [['hold',200],['travel',230],['release',230],['cancel',230],['down',200],['move',260],['up',260],['down',200],['up',201]])await drive(kind,x,130);
  assert.deepEqual(await page.evaluate(()=>seen.map(e=>e.slice(0,2).join(' '))),['pointermove 0','keydown Control','pointermove 0','keyup Control','keydown Unidentified','pointerdown 4','pointermove 4','pointerup 0','pointerdown 4','pointerup 0']);
  assert.deepEqual(await page.evaluate(()=>[seen[0][2],seen[2][2],seen[2][3]]),[false,true,230]);
  // A plain click of the middle button is for the page: a link opens in a tab.
  await page.waitForFunction(()=>mouse.flat().length>1);
  assert.deepEqual(await page.evaluate(()=>mouse.flat().map(e=>[e.kind,e.keys,...e.at])),[[0x207,16,126,100],[0x208,0,126,100]]);
  await drive('cursor',0,0,32649);assert.equal(await page.evaluate(()=>frame.style.cursor),'pointer');
  // The next document can be drawn again.
  await page.evaluate(()=>show({generation:2}));await parked();
  // What the page drags comes back over its image. Only where it is goes to the page, never what
  // it is, and only while the page is the one dragging.
  await page.waitForTimeout(100);await page.evaluate(()=>{mouse.length=0;});
  const over=(type,x=175,y=130)=>page.evaluate(([type,x,y])=>{
    // What it holds must not even be read here.
    const dataTransfer={dropEffect:'unset',types:[],get items(){throw Error('read');},get files(){throw Error('read');},getData(){throw Error('read');}};
    const event=new DragEvent(type,{bubbles:true,cancelable:true,clientX:x,clientY:y});
    Object.defineProperty(event,'dataTransfer',{value:dataTransfer});frame.dispatchEvent(event);
    return [event.defaultPrevented,dataTransfer.dropEffect];},[type,x,y]);
  const steps=async()=>{await page.waitForTimeout(150);return page.evaluate(()=>mouse.splice(0).flat().map(e=>[e.kind,e.keys,...e.at].join()));};
  for(const type of ['dragenter','dragover','drop'])assert.equal((await over(type))[0],false);
  assert.deepEqual(await steps(),[]);
  // An answer is about two steps before: told again until it is about this place, then no more.
  // Posed there while it drags, for Windows to ask it at once, unless something covers a part of it.
  await page.evaluate(()=>{window.answer=2;});await tell({kind:'drag',delta:1});await posed();
  await page.evaluate(()=>{const n=document.createElement('div');n.className='dock-menu';n.style='position:fixed;left:560px;top:415px;width:12px;height:12px';document.body.append(n);});await parked();
  assert.deepEqual(await over('dragenter'),[true,'none']);await page.waitForTimeout(250);
  const told=await steps();assert.deepEqual([...new Set(told)],['1,1,100,100']);assert.ok(told.length>2 && told.length<5);
  assert.deepEqual(await over('dragover',176),[true,'move']);await steps();
  // Not believed further away, as where the page refuses, until it is asked there.
  assert.deepEqual(await over('dragover',275,230),[true,'none']);await steps();await steps();
  assert.deepEqual(await over('dragover',276,230),[true,'move']);await steps();await steps();
  assert.deepEqual(await over('drop',276,230),[true,'move']);assert.deepEqual(await steps(),['3,0,201,200']);
  // A page that still has to answer has not accepted.
  await tell({kind:'drag',delta:1});await page.evaluate(()=>{window.answer=8;});await over('dragenter');await steps();await steps();
  assert.deepEqual(await over('dragover'),[true,'none']);await page.evaluate(()=>{window.answer=2;});await over('dragleave');await steps();await steps();
  // It leaves and comes back: asked anew. Once left, it is asked nothing more.
  await over('dragenter');await steps();assert.deepEqual(await over('dragleave'),[true,'none']);assert.deepEqual(await steps(),['2,0,100,100']);
  assert.deepEqual(await over('dragenter'),[true,'none']);await steps();
  // It cannot enter twice: something from elsewhere ends it, and is not dropped in its stead.
  assert.equal((await over('dragenter'))[0],false);assert.deepEqual(await steps(),['2,0,100,100']);
  assert.equal((await over('drop'))[0],false);assert.deepEqual(await steps(),[]);
  await tell({kind:'drag',delta:1});await over('dragenter');await steps();await tell({kind:'drag',delta:0});
  assert.equal((await over('drop'))[0],false);assert.deepEqual(await steps(),[]);
  await page.evaluate(()=>document.querySelector('.dock-menu').remove());await tell({kind:'drag',delta:1});await posed();await tell({kind:'drag',delta:0});await parked();
  await checkScroll(page,await page.evaluate(()=>calls.map(c=>c.rect.slice(2))));
  // Back in the other mode, its last image stays; closed, nothing does.
  await page.evaluate(()=>pane.release(true));assert.deepEqual(await page.evaluate(()=>[last().visible,!!view(),freed]),[false,true,1]);
  await page.evaluate(()=>pane.mount('a'));await page.waitForFunction(()=>last().visible);await page.evaluate(()=>{share();paint(500,400,30);});await page.waitForFunction(()=>seenRed()===30);
  await page.evaluate(()=>pane.release());
  assert.deepEqual(await page.evaluate(()=>[last().visible,!!view(),liftPages(),failures,freed]),[false,false,true,0,2]);
  await page.close();
}
const server=createServer((req,res)=>{
  if(modules.has(req.url)){res.writeHead(200,{'content-type':'application/javascript'});res.end(modules.get(req.url));}
  else {res.writeHead(200,{'content-type':'text/html'});res.end('<style>#test-surface,#second,.broken{position:fixed;inset:40px auto auto 50px;margin:0;width:50px;height:20px}</style><button draggable="true" title="fixture" id="opener">Open</button><main style="overflow:hidden"><section id="stage" style="width:220px;height:135px"><div id="frame"></div></section></main>');}
});
await new Promise(ok=>server.listen(0,'127.0.0.1',ok)); let browser;
try {
  assert.notEqual(server.address().port,3088); browser=await launchStudioBrowser();
  const page=await browser.newPage();await page.goto(`http://127.0.0.1:${server.address().port}/`);
  await page.evaluate(async()=>{
    const {createNativePane}=await import('/browser-native.js'); Object.assign(window,{calls:[],mounts:[],captures:0,failures:0,retries:0,__PRIME_STUDIO_DESKTOP__:true});
    const canvas=document.createElement('canvas'),data=canvas.toDataURL('image/png').split(',')[1];
    window.__TAURI__={core:{async invoke(op,p){
      if(op==='native_pane_mount'){mounts.push(p);if(p.sessionId && window.rejectMount)throw Error('host');return p.sessionId?`${p.paneId}-${mounts.length}`:'';}
      if(op==='native_pane_freeze'){captures++;await new Promise(r=>setTimeout(r,25));return {data:window.broken?'invalid':data};}
      if(op==='native_pane_layout'){calls.push({...p,inert:frame.inert,still:!!frame.querySelector('img')});return p.seq;}
      throw Error('unexpected command');}}};
    window.pane=createNativePane({stage,frame,retryPair:async()=>{retries++;},mount:async()=>{},report:()=>{failures++;},refresh:()=>{
      pane.state({transport:'native',binding:'test',epoch:7,generation:1});
    }});pane.mount('a');
  });
  const live=()=>page.waitForFunction(()=>calls.at(-1)?.visible===true && !frame.inert);
  const frozen=()=>page.waitForFunction(()=>calls.at(-1)?.visible===false && frame.inert && !document.documentElement.hasAttribute('data-native-cover'));
  await live();
  // The trusted layout disables physical page input without changing the owner.
  await page.evaluate(()=>pane.picker(true));
  await page.waitForFunction(()=>calls.at(-1)?.pickGeneration===1 && calls.at(-1).visible);
  await page.evaluate(()=>pane.picker(false));
  await page.waitForFunction(()=>calls.at(-1)?.pickGeneration===null && calls.at(-1).visible);
  await page.hover('#opener');await page.locator('#opener').dispatchEvent('pointerdown');
  await page.evaluate(()=>{const n=document.createElement('div');n.className='toast';n.textContent='outside';n.style='position:fixed;right:0;bottom:0';document.body.append(n);});
  await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));assert.equal(await page.evaluate(()=>captures),0);
  for(const [tag,cls,attrs] of [['div','dock-menu',{}],['div','popover-menu',{role:'menu'}],['div','',{popover:'manual'}],['dialog','',{}],['div','toast',{}],['div','dock-drop-preview',{}],['div','',{role:'tooltip'}]]) {
    await page.evaluate(([tag,cls,attrs])=>{document.querySelector('#opener').focus();const n=document.createElement(tag);n.id='test-surface';n.className=cls;
      for(const [k,v] of Object.entries(attrs))n.setAttribute(k,v);n.textContent='surface';document.body.append(n);if(tag==='dialog')n.showModal();if(n.hasAttribute('popover'))n.showPopover();},[tag,cls,attrs]);
    await frozen();assert.deepEqual(await page.evaluate(()=>[calls.at(-1).still,calls.at(-1).inert]),[true,true]);
    const count=await page.evaluate(()=>captures);
    await page.evaluate(()=>{const n=document.createElement('div');n.className='toast';n.id='second';n.textContent='second';document.body.append(n);document.querySelector('#test-surface').remove();});
    await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
    assert.deepEqual(await page.evaluate(()=>[captures,calls.at(-1).visible]),[count,false]);
    await page.evaluate(()=>document.querySelector('#second').remove());await live();
    assert.equal(await page.evaluate(()=>!!frame.querySelector('img')),false);
  }
  await page.evaluate(()=>{stage.style.transform='translateX(-150px)';pane.schedule();});await page.waitForFunction(()=>!calls.at(-1).visible);
  await page.evaluate(()=>{stage.style.transform='';pane.schedule();});await live();
  const seq=await page.evaluate(()=>calls.map(c=>c.seq));assert.deepEqual(seq,[...new Set(seq)].sort((a,b)=>a-b));
  await page.evaluate(()=>{window.broken=true;const el=document.createElement('div');el.className='dock-menu broken';document.body.append(el);});
  await page.waitForFunction(()=>captures===8 && !document.documentElement.hasAttribute('data-native-cover'));
  assert.deepEqual(await page.evaluate(()=>[document.documentElement.hasAttribute('data-native-cover'),pane.local]),[false,true]);assert.equal(await page.evaluate(()=>failures),0);
  assert.equal(await page.evaluate(()=>pane.errorKey),'browser.previewUnavailable');
  await page.evaluate(()=>{pane.mount(null);window.rejectMount=true;pane.mount('a');});await page.waitForFunction(()=>failures===1);
  await page.evaluate(()=>{pane.mount(null);pane.mount('a');pane.mount('a');});
  await page.evaluate(()=>new Promise(r=>requestAnimationFrame(r)));assert.equal(await page.evaluate(()=>failures),1);
  await page.evaluate(()=>{pane.retry('a');pane.retry('a');});await page.waitForFunction(()=>failures===2);
  await page.evaluate(()=>{window.rejectMount=false;pane.retry('a');});await page.waitForFunction(()=>pane.local);assert.equal(await page.evaluate(()=>retries),2);

  await page.evaluate(async()=>{
    document.querySelector('.broken').remove(); window.broken=false;
    const stageB=document.createElement('section'), frameB=document.createElement('div'); stageB.append(frameB);
    stageB.style='position:fixed;left:300px;top:10px;width:220px;height:135px'; document.body.append(stageB);
    const {createNativePane}=await import('/browser-native.js');
    window.paneB=createNativePane({stage:stageB,frame:frameB,mount:async()=>{},refresh:()=>paneB.state({transport:'native',binding:'second',epoch:9,generation:1})});
    paneB.mount('b'); window.lastFor=id=>calls.findLast(c=>c.binding===id);
  });
  await page.waitForFunction(()=>pane.local && paneB.local && lastFor('test')?.visible && lastFor('second')?.visible);
  assert.equal(await page.evaluate(()=>lastFor('test').ticket!==lastFor('second').ticket && lastFor('test').paneId!==lastFor('second').paneId),true);
  await page.evaluate(()=>{const n=document.createElement('dialog');n.style='position:fixed;inset:auto 0 0 auto';document.body.append(n);n.showModal();});
  await page.waitForFunction(()=>!lastFor('test').visible && !lastFor('second').visible && !document.documentElement.hasAttribute('data-native-cover'));
  await page.evaluate(()=>{document.querySelector('dialog').remove();paneB.release();});
  await page.waitForFunction(()=>lastFor('test').visible && !lastFor('second').visible);
  assert.equal(await page.evaluate(()=>pane.local && !paneB.local && mounts.at(-1).sessionId==='' && mounts.at(-1).ticket===lastFor('second').ticket),true);

  // Real viewer DOM, fake IPC and state events: a missing bridge must stay recoverable.
  await page.evaluate(async()=>{
    pane.release();document.body.replaceChildren();window.__TAURI__=undefined;
    await import('/i18n.js').then(m=>m.setLanguage('en',{persist:false}));
    const {createBrowserViewer}=await import('/browser.js');
    window.sources=[];window.posts=[];window.bodies=[];
    window.EventSource=class extends EventTarget {
      constructor(url){super();this.url=url;this.types=[];sources.push(this);}
      addEventListener(type,fn){this.types.push(type);super.addEventListener(type,fn);} close(){}
    };
    window.viewer=createBrowserViewer({api:async (route,options)=>{posts.push(route);bodies.push(options?.body);},getContext:()=>({online:true,sessionId:'fixture'}),
      icon:()=>document.createElement('i'),toast:()=>{}});
    document.body.append(viewer.root);viewer.sync(true);
    window.emitState=state=>sources.at(-1).dispatchEvent(new MessageEvent('state',{data:JSON.stringify({...state,sessionId:'fixture'})}));
    emitState({transport:'native',nativeReason:'bridge'});
  });
  const retry=page.getByRole('button',{name:'Retry'});
  assert.equal(await retry.isVisible(),true);assert.match(await page.locator('.browser-empty p').innerText(),/bridge unavailable/);
  assert.equal(await page.locator('.browser-stage img').count(),0);
  assert.equal(await page.locator('[data-action=newTab]').isDisabled(),true);
  await page.evaluate(()=>{window.__TAURI__={core:{async invoke(op,p){if(op==='native_pane_mount')return p.sessionId?'local-fixture':'';
    if(op==='native_pane_layout')return p.seq;if(op==='native_pane_freeze')throw 'capture_size';throw Error(op);}}};});
  await retry.click();await page.waitForFunction(()=>sources.length===2);
  await page.evaluate(()=>emitState({nativeOnly:true,transport:'native',nativeReason:null}));
  assert.equal(await retry.isVisible(),false);assert.equal(await page.locator('[data-action=newTab]').isDisabled(),false);
  const address=page.locator('.browser-url input');
  await address.fill('not a host');await address.press('Enter');
  await page.getByText('Invalid address',{exact:true}).waitFor();
  assert.equal(await page.evaluate(()=>bodies.some(body=>body?.url)),false);
  await address.fill(' google.com ');await address.press('Enter');
  assert.equal(await page.evaluate(()=>bodies.at(-1)?.url),'https://google.com/');
  await address.fill(' "C:\\dossier\\ma page.html" ');await address.press('Enter');
  assert.equal(await page.evaluate(()=>bodies.at(-1)?.url),'file:///C:/dossier/ma%20page.html');
  // A missing file: its address stays, with the reason instead of a blank page.
  await address.blur();
  await page.evaluate(()=>emitState({transport:'native',url:'about:blank',missing:'file:///C:/absent.html',pendingApproval:{id:'files',host:'file://'}}));
  assert.match(await page.locator('.browser-empty p').innerText(),/^File not found/);assert.equal(await address.inputValue(),'file:///C:/absent.html');
  assert.equal(await page.locator('.browser-approval strong').innerText(),'Open a new domain: files on this PC?');
  // Closing an inactive page must target that page, without selecting it or closing the panel.
  await page.evaluate(()=>emitState({transport:'native',tabs:[{id:'one'},{id:'two'}],activeTab:'one'}));
  const second=page.locator('.browser-tab[data-tab-id="two"]');
  await second.getByRole('tab').click({button:'middle'});await second.locator('.browser-tab-close').click();
  assert.deepEqual(await page.evaluate(()=>posts.slice(-2)),Array(2).fill('/api/browser/tab-close'));
  assert.deepEqual(await page.evaluate(()=>bodies.slice(-2).map(body=>body.id)),['two','two']);
  await page.evaluate(()=>emitState({transport:'native',activeTab:'retained',tabs:[{id:'retained',url:'https://example.org/',evicted:true,evictionReason:'memory'}]}));
  assert.match(await page.locator('.browser-empty p').innerText(),/closed to free memory/);
  assert.equal(await page.locator('.browser-url input').isDisabled(),true);
  assert.equal(await page.evaluate(()=>posts.some(route=>route.endsWith('tab-reopen'))),false);
  await page.getByRole('button',{name:'Reopen'}).click();
  await page.evaluate(()=>{
    document.querySelector('.browser-stage').style='position:fixed;left:40px;top:40px;width:220px;height:135px';
    const cover=document.createElement('div');cover.className='dock-menu broken';document.body.append(cover);
    emitState({transport:'native',binding:'test',epoch:7,generation:1,url:'https://example.org/',activeTab:'retained'});
  });
  const warning=page.locator('.browser-empty p');
  await warning.filter({hasText:'The capture exceeds the size limit'}).waitFor();
  await page.evaluate(async()=>{(await import('/i18n.js')).setLanguage('fr',{persist:false});});
  assert.match(await warning.innerText(),/La capture dépasse la taille maximale/);
  await page.evaluate(async()=>{(await import('/i18n.js')).setLanguage('en',{persist:false});document.querySelector('.broken').remove();});
  await page.waitForFunction(()=>!document.querySelector('.browser-frame').hidden);
  await page.evaluate(()=>emitState({nativeOnly:true,transport:'native',nativeReason:'proxy'}));
  assert.equal(await retry.isVisible(),true);assert.match(await page.locator('.browser-empty p').innerText(),/proxy unavailable/);
  assert.deepEqual(await page.evaluate(()=>posts),['/api/browser/native-report','/api/browser/native-retry','/api/browser/mount','/api/browser/navigate','/api/browser/navigate','/api/browser/tab-close','/api/browser/tab-close','/api/browser/tab-reopen','/api/browser/overlay']);
  assert.deepEqual(await page.evaluate(()=>sources.map(s=>s.types)),Array(2).fill(['live-ready','live-sessions','state','shortcut']));
  // Sample the real CSS animation, not nominal token values: text must remain readable between peaks.
  const pulse=await browser.newPage();
  await pulse.setContent('<section class="browser-panel"><div class="browser-tools"><button data-owner="agent">Agent</button></div></section>');
  for (const file of ['styles.css','browser.css']) await pulse.addStyleTag({content:await readFile(new URL('../public/'+file,import.meta.url),'utf8')});
  for (const theme of ['dark','light']) for (const reducedMotion of ['no-preference','reduce']) {
    await pulse.emulateMedia({reducedMotion});
    const result=await pulse.evaluate(theme=>{
      document.documentElement.dataset.theme=theme;
      const button=document.querySelector('button'), brush=document.createElement('canvas').getContext('2d',{willReadFrequently:true});
      const lum=css=>{brush.fillStyle=css;brush.fillRect(0,0,1,1);const c=[...brush.getImageData(0,0,1,1).data].slice(0,3).map(v=>v/255).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4);return c[0]*.2126+c[1]*.7152+c[2]*.0722;};
      button.classList.remove('browser-control-hint'); const base=lum(getComputedStyle(button).backgroundColor);
      button.classList.add('browser-control-hint'); const anim=button.getAnimations().find(a=>a.animationName==='browser-control-hint');anim?.pause();
      const timing=anim?.effect.getTiming(), contrasts=[], changes=[];
      for(let ms=0;ms<=400;ms+=10){if(anim) anim.currentTime=ms;const css=getComputedStyle(button),a=lum(css.color),b=lum(css.backgroundColor);contrasts.push((Math.max(a,b)+.05)/(Math.min(a,b)+.05));changes.push(Math.abs(b-base));}
      return {duration:timing?.duration,iterations:timing?.iterations,contrast:Math.min(...contrasts),change:Math.max(...changes)};
    },theme);
    assert.ok(result.contrast>=4.5 && result.change>.035,`${theme} / ${reducedMotion}: ${JSON.stringify(result)}`);
    if(reducedMotion==='reduce') assert.equal(result.duration,undefined);
    else assert.deepEqual([result.duration,result.iterations],[400,3]);
    console.log(`${theme} / ${reducedMotion}: minimum sampled pulse contrast ${result.contrast.toFixed(2)}:1`);
  }
  await pulse.close();
  // NAV-PAGE-SHORTCUTS: live flags, single side-button dispatch and page-only keyboard cycling.
  await retry.click();await page.waitForFunction(()=>sources.length>=3);
  await page.evaluate(()=>{
    window.navState={transport:'native',binding:'test',epoch:7,generation:2,control:'user',url:'https://example.org/',activeTab:'two',
      tabs:[{id:'one',canGoForward:true},{id:'two',canGoBack:true},{id:'three'}]}; emitState(navState);
  });
  const back=page.locator('[data-action=back]'), forward=page.locator('[data-action=forward]');
  assert.ok(await back.isEnabled());assert.ok(await forward.isDisabled());
  const sendKeys=async (key,mod={})=>address.dispatchEvent('keydown',{key,...mod});
  const navRequests=()=>page.evaluate(()=>bodies.filter(b=>b?.action==='back' || b?.action==='forward').map(b=>[b.action,b.tabId]));
  await sendKeys('ArrowLeft',{altKey:true});await sendKeys('BrowserBack');await sendKeys('ArrowRight',{altKey:true});
  for(const type of ['mousedown','mouseup','auxclick']) await address.dispatchEvent(type,{button:3});
  assert.deepEqual(await navRequests(),Array(3).fill(['back','two']));
  await page.evaluate(()=>emitState({...navState,activeTab:'one'}));assert.ok(await back.isDisabled());assert.ok(await forward.isEnabled());
  await sendKeys('BrowserForward');assert.deepEqual((await navRequests()).at(-1),['forward','one']);
  const keys=[['Tab',false,'two'],['Tab',true,'three'],['PageDown',false,'two'],['PageUp',false,'three']];
  for(const [key,shiftKey,id] of keys){await sendKeys(key,{ctrlKey:true,shiftKey});assert.deepEqual(await page.evaluate(()=>[posts.at(-1),bodies.at(-1)?.id]),['/api/browser/tab-select',id]);}
  await page.evaluate(()=>emitState({...navState,control:'agent'}));await sendKeys('BrowserBack');
  assert.equal((await navRequests()).length,4);assert.ok(await back.isDisabled());
  await checkCanvas(await browser.newPage());
  console.log('PASS: independent pane tickets, modal backdrop, scoped release, clipping, nonfatal decode, explicit retry/reopen and state-only SSE.');
} finally {await browser?.close();server.closeAllConnections();await new Promise(ok=>server.close(ok));}
