// The browser of a Studio on a server, used from a computer, from a phone and by an agent. The server, its gateway, the
// interface and Chromium are real; only the container of Chromium is not.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createDefaultLayout } from '../public/docking-layout.js';
import { launchStudioBrowser } from './fixtures/browser.mjs';
import { CODE, createServerBrowser } from './fixtures/server-browser.mjs';

const SID = 'demo-1-0';
const captures = resolve('.local/server-browser');
await mkdir(captures, { recursive: true });
const style = `<style>*{box-sizing:border-box}body{margin:0;font:16px/1.5 system-ui;padding:20px}input,textarea,select,button{font:inherit;padding:6px;margin:4px 0;display:block;width:260px;height:40px}</style>`;
const paragraphs = Array.from({ length: 60 }, (_, i) => `<p>Paragraphe ${i + 1}. La lampe éclaire une table entière sans éblouir.</p>`).join('');
const pages = {
  '/': `<title>Compte</title>${style}<h1>Compte</h1><input id="name" placeholder="Nom"><input id="secret" type="password">
<select id="size"><option>Petit<option>Moyen<option>Grand</select><button id="go" onclick="window.open('/connexion','x','width=400,height=300')">Se connecter</button>
<p id="state">déconnecté</p><p><a id="report" href="/rapport">Rapport</a> <a id="other" href="/connexion">Autre</a></p><input id="file" type="file" onchange="state.textContent=file.files[0].name+' '+file.files[0].size">${paragraphs}
<script>onmessage=e=>{state.textContent='connecté : '+e.data;document.cookie='compte=1;max-age=99999'};const said=[];for(const t of ['keydown','contextmenu','wheel'])addEventListener(t,e=>said.push(t+(e.key?' '+e.key:'')))</script>`,
  '/connexion': `<title>Connexion</title>${style}<button id="ok" onclick="opener.postMessage('Ada','*');window.close()">Autoriser</button>`,
  '/rapport': (_, response) => {
    response.writeHead(200, { 'content-type': 'application/octet-stream', 'content-disposition': `attachment; filename*=UTF-8''rapport%20%C3%A9t%C3%A9.txt` });
    response.end('Un rapport.');
  },
};
const root = await mkdtemp(join(tmpdir(), 'prime-server-browser-'));
const studio = await createServerBrowser({ root, pages });
const browser = await launchStudioBrowser();
const manager = studio.app.browserManager;
const { cwd } = studio.projects[1];
const state = () => manager.state(SID);
const errors = [];
let checks = 0;
const ok = (message) => console.log(`ok ${++checks} - ${message}`);
const until = async (what, look, wanted = true) => {
  let last;
  for (const end = Date.now() + 8000; Date.now() < end; await new Promise((r) => setTimeout(r, 40))) {
    last = await look();
    if (wanted === true ? last : last === wanted) return last;
  }
  assert.equal(last, wanted, what);
};
const inside = (expression) => studio.read(SID, expression);

async function device(options) {
  const context = await browser.newContext({ locale: 'fr-FR', permissions: ['clipboard-read', 'clipboard-write'], acceptDownloads: true, ...options });
  const layout = structuredClone(createDefaultLayout());
  layout.enabled = !options.isMobile;
  await context.addInitScript((value) => localStorage.setItem('prime-studio.docking.layout', JSON.stringify(value)), layout);
  const page = await context.newPage();
  page.on('pageerror', (error) => errors.push(String(error.stack || error)));
  await page.goto(studio.device);
  await page.fill('#code', CODE);
  await page.click('button[type=submit]');
  await page.locator('.session-row').first().waitFor({ state: 'attached' });
  await page.waitForTimeout(500);
  await page.evaluate(() => [...document.querySelectorAll('button')].find((node) => node.textContent.trim() === 'Plus tard')?.click());
  const panel = page.locator('.browser-panel:visible').first();
  const frame = panel.locator('.browser-frame');
  return {
    ...{ context, page, panel, frame },
    button: (action) => panel.locator(`[data-action="${action}"]`),
    shown: () => panel.evaluate((node) => !node.querySelector('.browser-frame').hidden && node.querySelector('.browser-device-veil').hidden && !!node.querySelector('.browser-device')?.videoWidth),
    /** Where a point of the page is on the screen. */
    async at(x, y) {
      const box = await frame.boundingBox();
      const by = await panel.locator('.browser-device').evaluate((node) => new DOMMatrix(node.style.transform).a);
      return [box.x + x * by, box.y + y * by];
    },
    async place(id, from = 30) {
      const [x, y] = await inside(`(() => { const r = document.getElementById('${id}').getBoundingClientRect(); return [r.x + ${from}, r.y + r.height / 2]; })()`);
      return this.at(x, y);
    },
    async write(message) {
      await page.locator('.composer-form:visible textarea').first().fill(message);
      await page.locator('.send-button:visible').first().click();
    },
    async go(url) {
      const field = panel.locator('.browser-url input');
      await field.fill(url);
      await field.press('Enter');
    },
  };
}

try {
  const pc = await device({ viewport: { width: 1440, height: 900 } });
  await pc.page.locator(`.session-row[data-session-id="${SID}"] .session-select`).click();
  await pc.write('Fais une analyse longue.');
  // The device has said who its user is.
  await until('the habits are known', () => readFile(join(root, 'habits.json'), 'utf8').then((text) => /fr-FR/.test(text), () => false));
  await manager.show(SID, cwd, `${studio.site}/connexion`, {});
  await until('the panel opens by itself', pc.shown);
  await until('its page is the user’s', () => state().control, 'user');
  assert.equal(state().title, 'Connexion');
  ok('What a command opens appears next to its conversation, for the user.');

  await pc.go(studio.site);
  await until('the page is shown', pc.shown);
  await until('its title', () => state().title, 'Compte');
  assert.equal(await inside('navigator.userAgent.includes("Headless") || navigator.webdriver'), false);
  assert.equal(await inside('navigator.language'), 'fr-FR');
  ok('A computer shows a page of the server, in its language.');

  await manager.setControl(SID, 'agent');
  await pc.page.mouse.click(...(await pc.place('name')));
  await pc.page.waitForTimeout(200);
  assert.equal(await inside('document.activeElement.id'), '', 'nothing happens in the page of an agent');
  await pc.button('take').click();
  await pc.panel.locator('[data-action="take"][data-owner="user"]').waitFor();
  await pc.page.mouse.click(...(await pc.place('name')));
  await until('the field is in use', () => inside('document.activeElement.id'), 'name');
  await pc.page.keyboard.type('Ada Lovelace');
  await pc.page.keyboard.press('Backspace');
  await until('the keys arrive', () => inside('document.getElementById("name").value'), 'Ada Lovelac');
  await pc.page.keyboard.press('Control+a');
  await pc.page.keyboard.press('Control+c');
  await until('what is copied there is copied here', () => pc.page.evaluate(() => navigator.clipboard.readText()), 'Ada Lovelac');
  await pc.page.evaluate(() => navigator.clipboard.writeText('collé'));
  await pc.page.keyboard.press('Control+v');
  await until('and pasted', () => inside('document.getElementById("name").value'), 'collé');
  await pc.page.mouse.click(...(await pc.place('secret')));
  await pc.page.keyboard.type('é1');
  await until('a password', () => inside('document.getElementById("secret").value'), 'é1');
  ok('With its mouse and its keyboard, once the page is the user’s: accents, copy and paste.');

  await pc.page.mouse.move(...(await pc.place('go')));
  await until('the cursor follows', () => pc.frame.evaluate((node) => node.style.cursor), 'default');
  await pc.page.mouse.move(...(await pc.at(100, 700)));
  await pc.page.mouse.wheel(0, 300);
  await until('the wheel moves the page', () => inside('scrollY > 200'));
  await pc.page.mouse.wheel(0, -900);
  await until('back to its top', () => inside('scrollY'), 0);
  await pc.page.mouse.click(...(await pc.at(100, 700)), { button: 'right' });
  await until('the other button too', () => inside('said.includes("contextmenu")'));
  await pc.page.mouse.click(...(await pc.place('size')));
  const list = pc.panel.locator('select.browser-device-field');
  await list.waitFor();
  await list.selectOption({ label: 'Grand' });
  await until('a list is chosen here', () => inside('document.getElementById("size").value'), 'Grand');
  ok('Wheel, right click and lists.');

  // With the keyboard still in the page, as when the user drags the edge of the panel.
  await pc.page.mouse.click(...(await pc.place('name')));
  await until('the keyboard is in the page', () => inside('document.activeElement.id'), 'name');
  const same = (one, other) => Math.abs(one / other - 1) < 0.02;
  for (const viewport of [{ width: 2560, height: 800 }, { width: 1440, height: 900 }]) {
    await pc.page.setViewportSize(viewport);
    await until('the page takes the shape of its panel', async () => {
      const { width, height } = await pc.frame.boundingBox();
      return same(await inside('innerWidth / innerHeight'), width / height);
    });
    await until('its image is not stretched', () =>
      pc.panel.locator('.browser-device').evaluate((node) => Math.abs(node.offsetWidth / node.offsetHeight / (node.videoWidth / node.videoHeight) - 1) < 0.02),
    );
    // Where the user sees it, whatever the panel believes.
    for (const id of ['secret', 'name']) {
      const box = await pc.frame.boundingBox();
      const by = box.width / (await inside('innerWidth'));
      const [x, y] = await inside(`(() => { const r = document.getElementById('${id}').getBoundingClientRect(); return [r.x + 60, r.y + r.height / 2]; })()`);
      await pc.page.mouse.click(box.x + x * by, box.y + y * by);
      await until('a click lands where it is made', () => inside('document.activeElement.id'), id);
    }
  }
  ok('A page follows the size of its panel.');

  await pc.page.mouse.click(...(await pc.place('go')));
  await until('the window of the connection is a tab', () => state().title, 'Connexion');
  assert.equal(state().tabs.length, 2);
  await until('it is shown', pc.shown);
  await pc.page.waitForTimeout(300);
  await pc.page.mouse.click(...(await pc.place('ok')));
  await until('it closes itself', () => state().tabs.length, 1);
  await until('and its page is connected', () => inside('state.textContent'), 'connecté : Ada');
  await until('which is shown again', () => pc.panel.locator('.browser-tab').count(), 1);
  await pc.panel.locator('[data-action="take"][data-owner="user"]').waitFor();
  assert.equal(state().control, 'user');
  await pc.page.screenshot({ path: join(captures, 'pc.png') });
  ok('A window opened to connect to an account gives its answer to the page, then closes.');

  await pc.page.mouse.click(...(await pc.place('other', 5)), { button: 'middle' });
  await until('the middle button opens a link in a new tab', () => state().title, 'Connexion');
  await manager.tabClose(SID, state().activeTab, { user: true });
  await until('which leaves its place', () => pc.panel.locator('.browser-tab').count(), 1);
  await pc.panel.locator('[data-action="take"][data-owner="user"]').waitFor();

  await pc.page.mouse.click(...(await pc.place('report')));
  const row = pc.panel.locator('.browser-download, [class*=download]').filter({ hasText: 'rapport été.txt' }).first();
  await row.waitFor();
  await until('the file is on the server', () => state().downloads[0]?.state, 'done');
  assert.equal(await readFile(join(root, 'downloads', 'rapport été.txt'), 'utf8'), 'Un rapport.');
  const given = join(root, 'photo.txt');
  await writeFile(given, 'une photo');
  const place = await pc.place('file');
  const [picker] = await Promise.all([pc.page.waitForEvent('filechooser'), pc.page.mouse.click(...place)]);
  await picker.setFiles(given);
  await until('it is given', () => inside('state.textContent'), 'photo.txt 9');
  ok('Files in both directions.');

  // ------------------------------------------------------------------ a phone
  const phone = await device({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
  await phone.page.locator('#toggle-sidebar').tap();
  await phone.page.locator(`.session-row[data-session-id="${SID}"] .session-select`).tap();
  await phone.page.waitForTimeout(500);
  await phone.page.locator('#toggle-details').tap();
  await phone.page.locator('#inspector-tab-browser').tap();
  const showHere = phone.button('retry');
  if (await showHere.isVisible()) await showHere.tap();
  await until('the phone takes the page', phone.shown);
  await until('which the computer says', () => pc.panel.innerText().then((text) => /autre appareil/.test(text)));
  await until('at rest, it has the pixels of the phone', () => phone.panel.locator('.browser-device').evaluate((node) => node.videoWidth / node.offsetWidth > 1.2));
  await phone.page.touchscreen.tap(...(await phone.place('name')));
  await until('its keyboard writes', () => phone.page.evaluate(() => document.activeElement.className), 'browser-device-field');
  await phone.page.keyboard.type('!');
  await until('in the field', () => inside('document.getElementById("name").value.includes("!")'));
  await phone.page.screenshot({ path: join(captures, 'phone.png') });
  ok('A phone takes the page of the computer, with its fingers and its keyboard.');

  // There, a page takes the place of the conversation.
  const [other, folder] = ['demo-2-0', studio.projects[2].cwd];
  await phone.page.reload();
  await phone.page.locator('#toggle-sidebar').tap();
  await phone.page.locator(`.session-row[data-session-id="${other}"] .session-select`).tap();
  await phone.write('Fais une analyse longue.');
  await manager.open(other, folder, studio.site);
  await phone.page.waitForTimeout(3500);
  assert.equal(await phone.panel.count(), 0, 'the page of an agent does not');
  await manager.show(other, folder, `${studio.site}/connexion`, {});
  await until('the one that waits for the user does', phone.shown);
  await phone.context.close();
  ok('A phone only opens by itself the page that waits for its user.');

  // ------------------------------------------------------------------ an agent
  await pc.context.close();
  await until('nobody looks at it', () => state().afar, null);
  await manager.setControl(SID, 'agent');
  const { refs } = await manager.snapshot(SID);
  await manager.type(SID, refs.find(({ name }) => name === 'Nom').ref, 'par un agent', {});
  assert.match(await inside('document.getElementById("name").value'), /par un agent/);
  await manager.click(SID, refs.find(({ name }) => name === 'Se connecter').ref);
  await until('an agent opens the window too', () => state().title, 'Connexion');
  assert.ok((await manager.screenshot(SID)).data.length > 1000);
  ok('An agent uses the page that nobody looks at.');

  await manager.close(SID);
  await manager.open(SID, cwd, studio.site);
  assert.equal(await inside('document.cookie'), 'compte=1');
  ok('Another time, the account is still connected.');
  assert.deepEqual(errors, []);
  console.log(`${checks} checks passed.`);
} finally {
  await browser.close();
  await studio.close();
  await rm(root, { recursive: true, force: true, maxRetries: 5 }).catch(() => {});
}
process.exit(0);
