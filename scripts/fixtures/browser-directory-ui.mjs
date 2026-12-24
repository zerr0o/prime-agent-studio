// Real app, sidebar, persisted tool locks and CSS. Only native IPC and browser routes are simulated.
import assert from 'node:assert/strict';
import { expect } from '@playwright/test';
import { createDefaultLayout } from '../../public/docking-layout.js';

function mockDesktop({layout,other,secondDir,b}) {
  localStorage.setItem('prime-studio.docking.layout',JSON.stringify(layout));
  localStorage.setItem('prime-studio.docking.tools',JSON.stringify({version:1,entries:[
    {id:other,locked:true,target:{projectCwd:secondDir,sessionId:b}}]}));
  window.__PRIME_STUDIO_DESKTOP__=true;
  window.directoryFixture={tickets:0,open:0};
  window.__TAURI__={core:{async invoke(op,p) {
    if (op==='native_browser_directory_ticket') { directoryFixture.tickets++; return 'directory-ticket'; }
    if (op==='native_pane_mount') return p.sessionId ? `pane-${p.paneId}-${p.sessionId}` : '';
    if (op==='native_pane_layout') return p.seq;
    throw Error('Unsupported fixture command');
  }}};
  const Original=window.EventSource;
  window.EventSource=class extends EventTarget {
    constructor(url,...options) {
      super(); const route=new URL(url,location.href);
      if (route.pathname!=='/api/browser/live-stream') return new Original(url,...options);
      // One connection, whatever the number of panels.
      directoryFixture.open++; directoryFixture.publish=sessions=>this.emit('live-sessions',{sessions});
      directoryFixture.watch=sid=>{
        const tabs=Array.from({length:8},(_,i)=>({id:`${sid}-${i}`,title:`${sid} — A deliberately long page title ${i}`}));
        this.emit('state',{sessionId:sid,transport:'native',tabs,activeTab:tabs[0].id});
      };
      queueMicrotask(()=>this.emit('live-ready',{streamId:'directory-stream'}));
    }
    close() { this.closed=true; }
    emit(type,data) { if (!this.closed) this.dispatchEvent(new MessageEvent(type,{data:JSON.stringify(data)})); }
  };
}

async function checkMinimumTab(page,tab) {
  for (const theme of ['dark','light']) {
    await page.evaluate(theme=>document.documentElement.dataset.theme=theme,theme);
    const geometry=await tab.evaluate(el=>{
      const rect=node=>node.getBoundingClientRect(), globe=el.querySelector('.browser-tab-icon svg'),
        title=el.querySelector('.browser-tab-title'), close=el.querySelector('.browser-tab-close');
      const [wrap,g,t,c]=[el,globe,title,close].map(rect);
      return {width:wrap.width,visibleIcon:g.width>=10 && g.height>=10 && g.left>=wrap.left && g.right<=t.left,
        clipped:title.scrollWidth>title.clientWidth && getComputedStyle(title).textOverflow==='ellipsis',
        room:t.width>0 && t.right<=c.left && c.right<=wrap.right && c.width>10};
    });
    assert.deepEqual(geometry,{width:86,visibleIcon:true,clipped:true,room:true},`${theme}: tab geometry ${JSON.stringify(geometry)}`);
  }
}

export async function checkDirectory(browser,{url,cwd},a,b,secondDir) {
  const other='tool:browser:second', layout=structuredClone(createDefaultLayout());
  layout.enabled=true;layout.root.ratio=.42;
  const first={...layout.root.second,active:'browser'};
  layout.root.second={kind:'split',id:'two-browsers',dir:'row',ratio:.5,first,
    second:{kind:'group',id:'other-browser',panels:[other],active:other}};
  for (const readOnly of [false,true]) {
    const ctx=await browser.newContext({locale:'en-US',viewport:{width:1600,height:940},deviceScaleFactor:1.25});
    try {
      await ctx.addInitScript(mockDesktop,{layout,other,secondDir,b});
      const page=await ctx.newPage(), writes=[], errors=[];
      page.on('pageerror',err=>errors.push(err.message));
      if (readOnly) await page.route('**/api/bootstrap?*',async route=>{
        const res=await route.fetch(), data=await res.json();
        await route.fulfill({response:res,json:{...data,preferences:{...data.preferences,readOnly:true}}});
      });
      await page.route('**/api/browser/**',async route=>{
        const req=route.request(), action=new URL(req.url()).pathname.split('/').pop();
        const body=req.method()==='POST' ? req.postDataJSON() : null;
        if (['watch','unwatch'].includes(action)) { if (action==='watch') await page.evaluate(sid=>directoryFixture.watch(sid),body.sessionId); }
        else if (body) writes.push({action,...body});
        await route.fulfill({json:action==='live-close' && body?.targetSessionId===b ? {needsConfirmation:true} : {}});
      });
      await page.goto(url);
      const sidebar=id=>page.locator(`#session-list [data-session-id="${id}"] .session-select`);
      const panel=page.locator('[data-dock-group="tools-group"] .browser-panel');
      const side=page.locator('[data-dock-group="other-browser"] .browser-panel');
      const trigger=panel.locator('[data-action=browserSessions]'), menu=panel.getByRole('menu');
      await expect(panel).toBeVisible(); await expect(side).toBeVisible();
      if (readOnly) {
        await expect(page.locator('html')).toHaveAttribute('data-read-only','true');
        await sidebar(a).click();await expect(panel.locator('.browser-tab')).toHaveCount(8);
        await expect(page.locator('[data-action=browserSessions]:visible')).toHaveCount(0);
        assert.deepEqual(await page.evaluate(()=>[directoryFixture.open,directoryFixture.tickets]),[1,0]);
        assert.deepEqual(writes,[]);assert.deepEqual(errors,[]);continue;
      }
      await expect.poll(()=>writes.filter(w=>w.action==='live-watch')).toEqual([
        {action:'live-watch',streamId:'directory-stream',ticket:'directory-ticket'}]);
      const publish=rows=>page.evaluate(rows=>directoryFixture.publish(rows),rows);
      await publish([]);await expect(trigger).toBeHidden();
      await page.locator('#new-session').click();await expect(panel.locator('.browser-tab')).toHaveCount(0);
      const rows=[{sessionId:a,cwd,title:'News',host:'news.example',tabCount:8},
        {sessionId:b,cwd:secondDir,title:'Local broadcast',host:'radio.example',tabCount:8,playing:true,muted:false,displayed:true}];
      await publish(rows);await expect(trigger).toHaveAttribute('aria-haspopup','menu');
      await expect(trigger.locator('.browser-session-count')).toHaveText('2');
      await expect(trigger.locator('.browser-audio-bars')).toBeVisible();
      await expect(side.locator('.browser-audio-bars')).toBeHidden();
      const item=(id,action)=>menu.locator(`[data-session-id="${id}"] [data-action="${action}"]`);
      await trigger.press('ArrowDown');await expect(item(a,'selectSession')).toBeFocused();
      await page.keyboard.press('Enter');await expect(sidebar(a)).toHaveAttribute('aria-current','page');
      await expect(trigger).toBeFocused();await expect(panel.locator('.browser-tab').first()).toHaveAttribute('data-tab-id',`${a}-0`);
      await checkMinimumTab(page,panel.locator('.browser-tab').first());
      await page.locator('[data-dock-lock="browser"]').click();
      await expect(page.locator('button[data-dock-tab="browser"]')).toHaveClass(/is-locked/);
      await trigger.press('ArrowUp');await expect(item(b,'selectSession')).toBeFocused();
      await expect(item(b,'selectSession')).toHaveAttribute('title',/Lock this panel.*Soundtrack.*Radio.*Local broadcast.*radio\.example/);
      await page.keyboard.press('ArrowRight');await expect(item(b,'muteSession')).toBeFocused();
      await page.keyboard.press('Enter');await expect.poll(()=>writes.at(-1)).toEqual({action:'live-mute',targetSessionId:b,muted:true,ticket:'directory-ticket'});
      await publish([rows[0],{...rows[1],muted:true}]);await expect(trigger.locator('.browser-audio-bars')).toBeHidden();
      await expect(item(b,'muteSession')).toBeFocused();await expect(item(b,'muteSession')).toHaveAccessibleName(/Unmute/);
      await page.keyboard.press('ArrowRight');await expect(item(b,'closeSession')).toBeFocused();await page.keyboard.press('Enter');
      const confirm=page.locator('.browser-session-confirm');await expect(confirm.locator('[data-action=cancelClose]')).toBeFocused();
      await page.keyboard.press('Escape');await expect(confirm).toHaveCount(0);await expect(trigger).toBeFocused();
      assert.deepEqual(writes.filter(w=>w.action==='live-close'),[{action:'live-close',targetSessionId:b,ticket:'directory-ticket'}]);
      await trigger.press('ArrowDown');await page.keyboard.press('End');await expect(item(b,'selectSession')).toBeFocused();
      await page.keyboard.press('Escape');await expect(trigger).toBeFocused();await expect(menu).toBeHidden();
      // Selecting B in the locked A panel must act like sidebar navigation AND take B from its other visible host.
      await trigger.press('ArrowUp');await page.keyboard.press('Enter');
      await expect(sidebar(b)).toHaveAttribute('aria-current','page');await expect(side.locator('[data-action=showHere]')).toBeVisible();
      await expect(panel.locator('.browser-tab').first()).toHaveAttribute('data-tab-id',`${b}-0`);await expect(trigger).toBeFocused();
      await sidebar(a).click();await expect(sidebar(a)).toHaveAttribute('aria-current','page');
      await expect(panel.locator('.browser-tab').first()).toHaveAttribute('data-tab-id',`${b}-0`);
      await trigger.press('ArrowDown');await item(a,'closeSession').click();
      await expect.poll(()=>writes.at(-1)).toEqual({action:'live-close',targetSessionId:a,ticket:'directory-ticket'});
      await publish([rows[1]]);await expect(menu.getByRole('menuitem')).toHaveCount(3);
      await publish([]);await expect(trigger).toBeHidden();await expect(menu).toBeHidden();
      assert.deepEqual(errors,[]);
    } finally { await ctx.close(); }
  }
  console.log('PASS: browser directory draft, keyboard, focus, locks and takeover, row actions, read-only gate and 86px page tabs in both themes.');
}
