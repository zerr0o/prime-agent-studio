import {createDefaultLayout} from '/public/docking-layout.js';
const layout=structuredClone(createDefaultLayout());layout.enabled=true;layout.root.ratio=0.45;
localStorage.setItem('prime-studio.docking.layout',JSON.stringify(layout));
const delay=ms=>new Promise(r=>setTimeout(r,ms)), $=s=>Array.from(document.querySelectorAll(s)).find(n=>n.getClientRects().length);
let step;const wait=async(label,f)=>{step=label;for(let i=0;i<100;i++){const value=await f();if(value)return value;await delay(60)}throw Error(label);};
async function run(){let result;
try {
 (await wait('open seeded conversation',()=>$('[data-session-id=validation] .session-select'))).click();
 (await wait('open browser dock tool',()=>$('[data-dock-tab=browser]'))).click();
 const info=await wait('paired mount',async()=>{const r=await(await fetch('/fixture-info')).json();return r.mounted && r;});
 const state=async()=>await(await fetch('/api/browser/state?sessionId=validation')).json();
 const panel=await wait('pane mounted',()=>$('.browser-panel')), plus=panel.querySelector('[data-action=newTab]'), field=panel.querySelector('.browser-url input');
 const tabs=()=>Array.from(panel.querySelectorAll('[role=tab]'));
 for(let i=0;i<3;i++){
   await wait('new tab enabled '+i,()=>!plus.disabled); if(i===1){field.focus();field.dispatchEvent(new KeyboardEvent('keydown',{key:'t',ctrlKey:true,bubbles:true,cancelable:true}));}else plus.click();
   await wait('blank tab '+i,()=>tabs().length===i+1 && !field.disabled);field.value=`${new URL(info.origin).host}/${i}`;field.form.requestSubmit();
   await wait('load tab '+i,async()=>{const s=await state();return s.transport==='native' && s.url===`${info.origin}/${i}` && !!s.title;});
 }
 tabs()[0].click();await wait('select first tab',async()=>(await state()).url===info.origin+'/0');
 // Close then reopen via the real strip while keeping the first form alive.
 tabs()[1].focus();tabs()[1].dispatchEvent(new KeyboardEvent('keydown',{key:'Delete',bubbles:true,cancelable:true}));
 await wait('close background tab',()=>tabs().length===2);plus.click();await wait('reopen third',()=>tabs().length===3 && !field.disabled);
 field.value=info.origin+'/1';field.form.requestSubmit();await wait('third title',()=>tabs().some(b=>b.textContent==='Commandes'));
 await wait('third page',async()=>(await state()).url===info.origin+'/1');
 const pick=panel.querySelector('[data-action=pick]'), input=panel.querySelector('.browser-picker');
 const chip=name=>[...document.querySelectorAll('.element-card-open,.composer-command[data-kind=browser]')].some(n=>n.getClientRects().length && n.textContent.includes(name));
 pick.click();const {binding,epoch,generation}=await state();
 window.dispatchEvent(new CustomEvent('studio:browser-pick',{detail:{binding,epoch,generation,x:80,y:100}}));
 await wait('native point hits known button',()=>chip('Pick target'));
 pick.click();const index=await wait('keyboard target in snapshot',async()=>(await state()).refs.findIndex(r=>r.name==='Keyboard target')+1);
 const key=key=>input.dispatchEvent(new KeyboardEvent('keydown',{key,bubbles:true,cancelable:true}));
 for(let i=0;i<index;i++)key('ArrowRight');
 // Inspect actual WebView2 pixels via the same frozen preview shown under a modal.
 await wait('green keyboard highlight painted on the white target',async()=>{
   const modal=document.createElement('dialog');document.body.append(modal);modal.showModal();
   const still=await wait('native preview',()=>panel.querySelector('.browser-still'));
   const ctx=document.createElement('canvas').getContext('2d');ctx.drawImage(still,Math.round(52*devicePixelRatio),Math.round(148*devicePixelRatio),1,1,0,0,1,1);
   const [r,g,b]=ctx.getImageData(0,0,1,1).data;modal.close();modal.remove();
   await wait('resume native page',()=>!panel.querySelector('.browser-still'));return g-r>15 && g-b>5 && b>210;
 });
 key('Enter');
 await wait('keyboard picks second button',()=>chip('Keyboard target'));
 tabs().at(-1).focus();tabs().at(-1).dispatchEvent(new KeyboardEvent('keydown',{key:'Home',bubbles:true,cancelable:true}));
 await wait('restore first tab',async()=>tabs()[0].getAttribute('aria-selected')==='true' && !!(await state()).binding);
 await delay(150); const tools=panel.querySelector('.browser-tools');const tops=[...tools.querySelectorAll('button:not([hidden])')].map(b=>b.offsetTop);
 if([...tools.querySelectorAll('button:not([hidden])')].some(b=>!b.querySelector('svg')?.getClientRects().length))throw Error('Missing toolbar icon');
 if(new Set(tops).size>1||devicePixelRatio!==1.25||document.documentElement.dataset.theme!=='dark')throw Error('layout, theme or DPI mismatch');
 result={ok:true,dpr:devicePixelRatio,width:panel.clientWidth,step:'three native tabs'};
}catch(e){const panel=$('.browser-panel'),state=await(await fetch('/api/browser/state?sessionId=validation')).json();
  const detail=[`rendered=${panel?.querySelectorAll('[role=tab]').length}`,`state=${state.tabs?.length}/${state.transport}`,`fieldDisabled=${panel?.querySelector('.browser-url input')?.disabled}`,`message=${document.querySelector('.toast')?.textContent?.slice(0,120)||''}`];
  result={ok:false,step:step+': '+e.message+' '+detail.join(', ')};}
await fetch('/fixture-done',{method:'POST',body:JSON.stringify(result)});
}
void run();
