// Browser UI contracts.
import { checkDirectory } from './fixtures/browser-directory-ui.mjs';
import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {expect} from '@playwright/test';
import {createDefaultLayout} from '../public/docking-layout.js';
import {launchStudioBrowser} from './fixtures/browser.mjs';
import {createIsolatedApp} from './fixtures/isolated-app.mjs';
const sid='validation', fixture=await createIsolatedApp({prefix:'prime-browser-ui-',extraDirs:['Radio'],runtime:{
  getStatus:async()=>({available:true,version:'fixture'}),getModels:async()=>({models:[],default:null}),close:async()=>{} }});
let browser;
try {
  const {app,cwd,sessionDir}=fixture;assert.notEqual(new URL(fixture.url).port,'3088');
  const second='soundtrack', secondDir=join(fixture.temp,'Radio');
  for (const [id,project,title] of [[sid,cwd,'Native page'],[second,secondDir,'Soundtrack']]) {
    await writeFile(join(sessionDir,id+'.jsonl'),JSON.stringify({type:'session',id,cwd:project,timestamp:new Date().toISOString()})+'\n');
    await app.store.project({cwd:project,pinned:true},true); await app.store.patchSession({id,title});
  }
  browser=await launchStudioBrowser();
  for(const [width,locale,message] of [[1440,'fr-FR','Le navigateur s’affiche sur l’ordinateur'],[390,'en-US','The browser is shown on the computer']]) {
    const ctx=await browser.newContext({locale,deviceScaleFactor:1.25,hasTouch:true,viewport:{width:1440,height:900}});
    const layout=structuredClone(createDefaultLayout());layout.enabled=true;
    await ctx.addInitScript(layout=>localStorage.setItem('prime-studio.docking.layout',JSON.stringify(layout)),layout);
    // Full control of the PC shows its pages; consultation does not. See test-browser-device-ui.mjs.
    await ctx.route('**/api/bootstrap*',async route=>{ const response=await route.fetch(), data=await response.json(); await route.fulfill({response,json:{...data,preferences:{...data.preferences,remote:true,readOnly:true}}}); });
    const page=await ctx.newPage(),errors=[],writes=[];page.on('pageerror',e=>errors.push(e.message));
    page.on('request',req=>{if(req.method()==='POST' && new URL(req.url()).pathname.startsWith('/api/browser/'))writes.push(req.url());});
    await page.goto(fixture.url);const session=page.locator(`#session-list [data-session-id="${sid}"] .session-select`);
    await session.click();await page.setViewportSize({width,height:900});
    if(width>1080) await page.locator('button[data-dock-tab="browser"]').click();
    else {
      if(!await page.locator('#inspector-tab-browser').isVisible()) await page.locator('#toggle-details').click();
      await page.locator('#inspector-tab-browser').click();
    }
    await expect(page.locator('.cvw-shell .browser-panel, .browser-open')).toHaveCount(0);
    const panel=page.locator('.browser-panel:visible');await expect(panel).toContainText(message);await expect(panel.locator('input,textarea,img,canvas,iframe,button')).toHaveCount(0);
    if(width>1080) {
      const tab=page.locator('button[data-dock-tab="browser"]'), menu=page.locator('#docking-context-menu');
      await tab.focus();await page.keyboard.press('ContextMenu');
      await menu.locator('[data-dock-menu-lock="browser"]').click();
      await expect(tab).toHaveClass(/is-locked/);
      // A real held touch opens the same commands; lifting must not select or close the tab.
      const cdp=await ctx.newCDPSession(page), box=await tab.boundingBox();
      await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:box.x+box.width/2,y:box.y+box.height/2}]});
      try { await expect(menu.locator('[data-dock-close="browser"]')).toBeVisible(); }
      finally { await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});await cdp.detach(); }
      await page.keyboard.press('Escape');
      await tab.click({button:'middle'});await expect(tab).toHaveCount(0);
      // Touch-sized lock controls can cover the center of the active tab.
      await page.locator('[data-dock-group="tools-group"] [data-dock-tab][aria-selected="true"] .dock-tab-label').click({button:'right'});
      await menu.locator('[aria-controls="docking-add-menu"]').click();
      await page.locator('#docking-add-menu [data-dock-add="browser"]').click();
      await expect(tab).toHaveAttribute('aria-selected','true');await expect(panel).toContainText(message);
    }
    assert.deepEqual(errors,[]);assert.deepEqual(writes,[]);await ctx.close();
  }
  console.log('PASS: web and mobile browser panes show a localized notice, without page input, images or browser mutations.');
  await checkDirectory(browser,fixture,sid,second,secondDir);
} finally {await browser?.close();await fixture.close();}
