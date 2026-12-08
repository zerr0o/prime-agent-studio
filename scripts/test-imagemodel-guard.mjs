import assert from 'node:assert/strict';
import { PNG_BASE64 } from './fixtures/pixel.mjs';
import { chromium } from '@playwright/test';
import { launchStudioBrowser } from './fixtures/browser.mjs';
import { createServer } from 'node:http';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';

// Focused image composer guard proof. Local fixture page only, no model
// calls, no Studio server. The fixture mirrors the app lifecycle: onChange
// drives update(), update() runs after assignment, and the test waits for the
// attach control to enable (draft storage ready) before attaching.
// The gate is input-based only: the removed imageModel setting is never
// consulted, so text-only models refuse image turns (truthful refusal, send
// blocked) and image-capable models allow them.
const png = Buffer.from(PNG_BASE64, 'base64');
await mkdir('.local/image-guard', { recursive: true });
await writeFile('.local/image-guard/guard.png', png);
const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname === '/guard') {
    const capable = url.searchParams.get('variant') === 'allow';
    res.setHeader('Content-Type', 'text/html');
    res.end(`<!doctype html><html><body>
<form id="composer-form"><textarea id="composer"></textarea></form>
<script type="module">
import { createImageComposer } from '/public/images.js';
const context = {
  key: 'guard',
  available: true,
  disabled: false,
  input: ${capable ? "['text', 'image']" : "['text']"},
};
let composer = null;
composer = createImageComposer({
  getContext: () => context,
  onChange: () => composer?.update(),
  onError: (e) => {
    window.__guardError = String(e?.message || e);
  },
});
window.__composer = composer;
window.__guardContext = context;
composer.update();
</script></body></html>`);
    return;
  }
  if (url.pathname.startsWith('/public/')) {
    const name = url.pathname.slice('/public/'.length);
    if (!/^[A-Za-z0-9_.-]+\.js$/.test(name)) return res.writeHead(404).end();
    try {
      res.setHeader('Content-Type', 'text/javascript');
      res.end(await readFile(join('public', name)));
      return;
    } catch {
      return res.writeHead(404).end();
    }
  }
  res.writeHead(404).end();
});
await new Promise((done) => server.listen(0, '127.0.0.1', done));
const base = `http://127.0.0.1:${server.address().port}`;
const browser = await launchStudioBrowser({ channel: 'chrome', headless: true });
async function waitFor(page, fn, what, timeout = 30000) {
  const deadline = Date.now() + timeout;
  for (;;) {
    if (await page.evaluate(fn)) return;
    if (Date.now() > deadline) throw new Error(`timeout waiting for guard: ${what}`);
    await new Promise((done) => setTimeout(done, 200));
  }
}
const note = (page) => page.evaluate(() => document.querySelector('.image-draft-note')?.textContent || '');
try {
  for (const variant of ['refuse', 'allow']) {
    const page = await browser.newPage();
    page.on('pageerror', (e) => console.log(`pageerror(${variant}):`, String(e).slice(0, 300)));
    await page.goto(`${base}/guard?variant=${variant}`, { waitUntil: 'load', timeout: 30000 });
    await waitFor(page, () => !!window.__composer, 'composer ready');
    await waitFor(page, () => !document.getElementById('attach-images')?.disabled, 'draft storage ready');
    await page.setInputFiles('#image-files', '.local/image-guard/guard.png');
    await waitFor(page, () => window.__composer.hasImages(), 'attached image');
    const blocked = await page.evaluate(() => window.__composer.blocked());
    if (variant === 'refuse') {
      assert.equal(blocked, true, 'text-only model must block send');
      assert.ok((await note(page)).length > 0, 'truthful refusal note stays visible');
      console.log(`guard refuse: blocked=true note=${JSON.stringify((await note(page)).slice(0, 60))}`);
    } else {
      assert.equal(blocked, false, 'image-capable model must allow attachments');
      console.log(`guard allow: blocked=false note=${JSON.stringify((await note(page)).slice(0, 60))}`);
      await page.setInputFiles('#image-files', '.local/image-guard/guard.png');
      await waitFor(page, () => window.__composer.snapshot().images.length === 2, 'second image');
      assert.equal(await page.evaluate(() => window.__composer.blocked()), false, 'send stays allowed');
    }
    // Element attachments have a text alternative. The preview and native
    // send snapshot must agree, even after switching models or draft keys.
    await page.evaluate(() => __composer.accepted(__composer.snapshot()));
    const card = { ref:'e1',role:'button',name:'Pay',width:80,height:30,text:'Pay',
      url:'https://example.test/checkout',image:{mimeType:'image/png',data:PNG_BASE64} };
    await page.evaluate(async card => {
      (await import('/public/i18n.js')).setLanguage('en',{persist:false});
      __composer.addElementCard(card);
      __composer.addElementCard({...card,ref:'e2',name:'Password',protected:true,text:'DO_NOT_SEND'});
    },card);
    const draft = await page.evaluate(() => __composer.snapshot());
    assert.equal(draft.elements.length,2);
    assert.equal(draft.images.length,variant === 'allow' ? 1 : 0);
    assert.equal(await page.evaluate(() => __composer.blocked()),false);
    assert.match(draft.elements[0],/Untrusted website content/);
    assert.match(draft.elements[1],/Image withheld: protected content/);
    assert.ok(!JSON.stringify(draft).includes('DO_NOT_SEND'));
    const chip = page.locator('.element-card-open').first();
    await chip.press('Enter');
    assert.equal(await page.locator('.element-card-preview pre').innerText(),draft.elements[0]);
    assert.equal(await page.locator('.element-card-preview img').count(),draft.images.length);
    await page.keyboard.press('Escape');
    await page.evaluate(() => { __guardContext.key='other'; __composer.update(); });
    await waitFor(page, () => !__composer.blocked(),'empty draft ready');
    assert.equal(await chip.count(),0);
    await page.evaluate(() => { __guardContext.key='guard'; __composer.update(); });
    await chip.press('Delete');
    assert.equal(await page.locator('.element-card-open').count(),1);
    const accepted = await page.evaluate(card => Array.from({length:4},()=>__composer.addElementCard(card)),card);
    assert.deepEqual(accepted,[true,true,true,false]);
    await page.close();
  }
  console.log('PASS: normal image guard, text-only/vision card preview and payload, protected card, draft scope, keyboard removal and four-card cap.');
} finally {
  await browser.close();
  server.close();
}
