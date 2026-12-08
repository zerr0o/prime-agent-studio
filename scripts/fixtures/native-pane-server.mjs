// TEST backend for --pane only. Drive the real Studio UI in the trusted main view.
// No page-side bridge, CDP TCP listener, OS sendkeys or machine-wide input.
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {existsSync} from 'node:fs';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createApp} from './production-server.mjs';
const base=process.env.PRIME_STUDIO_DESKTOP_DATA_ROOT, port=Number(process.env.PORT), sid='validation';
assert.ok(base?.includes('prime-native-shell-') && port && port!==3088);
const root=fileURLToPath(new URL('.',import.meta.url)),cwd=join(base,'MonApp'), sessionDir=join(base,'sessions'),agentHome=join(base,'agent');
for(const p of [cwd,sessionDir,agentHome]) await mkdir(p,{recursive:true});
const stamp=new Date().toISOString();await writeFile(join(sessionDir,sid+'.jsonl'),[{type:'session',id:sid,cwd,timestamp:stamp},{type:'message',id:'msg-1',parentId:null,timestamp:stamp,message:{role:'user',content:'Vérifie le formulaire d’inscription et les pages de suivi.',timestamp:Date.now()}}].map(e=>JSON.stringify(e)).join('\n')+'\n');
const html=await readFile(join(root,'scripts/fixtures/browser-signup.html'),'utf8');
const pages=['Inscription','Commandes','Activité'];
const site=createServer((q,r)=>{r.setHeader('content-type','text/html;charset=utf-8');const i=Number(q.url.slice(1));r.end(i===0?html:`<title>${pages[i]||'MonApp'}</title><h1>${pages[i]||'MonApp'}</h1><button style="position:fixed;left:40px;top:80px;width:80px;height:40px">Pick target</button><button style="position:fixed;left:40px;top:140px;width:150px;height:40px;background:white">Keyboard target</button>`);});
await new Promise(ok=>site.listen(0,'127.0.0.1',ok));const origin=`http://127.0.0.1:${site.address().port}`;
const app=createApp({initialCwd:cwd,dataDir:join(base,'data'),agentHome,sessionDir,runtime:{getStatus:async()=>({available:true,version:'fixture'}),getModels:async()=>({models:[],default:null}),start:async()=>{throw Error('disabled')},close:async()=>{}}});
await app.store.project({cwd,color:'#429681',pinned:true},true);await app.store.patchSession({id:sid,title:'Validation du formulaire'});
const driver=await readFile(join(root,'scripts/fixtures/native-pane-client.js'));
await writeFile(join(root,'public/pane-fixture.js'),driver);
const indexFile=join(root,'index.html');const index=await readFile(indexFile,'utf8');await writeFile(indexFile,index.replace('<script type="module" src="/public/app.js"','<script type="module" src="/public/pane-fixture.js"></script><script type="module" src="/public/app.js"'));
const [prod]=app.server.listeners('request');app.server.removeListener('request',prod);let mounted=false;const actions=[];
app.server.on('request',async(q,r)=>{
 if(q.method==='POST' && q.url.startsWith('/api/browser/'))r.once('finish',()=>actions.push(q.url.split('/').pop()+':'+r.statusCode));
 if(q.url==='/api/browser/mount')r.once('finish',()=>mounted=r.statusCode===200);
 if(q.url==='/fixture-info'){r.setHeader('content-type','application/json');return r.end(JSON.stringify({origin,mounted}));}
 if(q.url==='/fixture-done' && q.method==='POST' && q.headers.origin===`http://127.0.0.1:${port}`){let body='';for await(const c of q)body+=c;
   const {ok,step,dpr,width}=JSON.parse(body),s=app.browserManager.state(sid);const pass=ok===true && s.transport==='native' && s.tabs.length===3 && s.url===origin+'/0';
   await writeFile(join(base,'result.json'),JSON.stringify({ok:pass,step:pass?step:step+' '+actions.slice(-8).join(','),summary:{dpr,width,transport:s.transport,tabs:s.tabs.map(t=>t.title),activeUrl:s.url}}));return r.end();}
 return prod.call(app.server,q,r);
});
setTimeout(()=>process.exit(1),45000).unref();setInterval(()=>{if(!existsSync(base)||existsSync(join(base,'stop')))process.exit()},100).unref();
app.server.listen(port,'127.0.0.1');
