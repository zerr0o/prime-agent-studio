// The menu of a link to a site, and its page in the browser of Studio: on the PC, on a phone, on the
// canvas of a tablet, and for who only reads. Only Windows is played.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { appendFile, mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { CODE, createAfarSandbox } from './browser-afar-sandbox.mjs';

const captures = resolve('.local/device-ui');
await mkdir(captures, { recursive: true });
const root = await mkdtemp(join(tmpdir(), 'prime-links-'));
const sandbox = await createAfarSandbox({ root });
const { native, pc, site } = sandbox;
const sid = 'demo-1-0';
const { cwd } = sandbox.projects[1];
const ALL = ['Ouvrir le lien', 'Ouvrir dans le navigateur intégré', 'Copier l’adresse du lien'];
const errors = [];
let checks = 0;
const ok = (message) => console.log(`ok ${++checks} - ${message}`);
const wait = (ms) => new Promise((done) => setTimeout(done, ms));
const until = async (read, wanted, what = String(read)) => {
  let last;
  for (const end = Date.now() + 15000; Date.now() < end; await wait(60)) {
    last = await read();
    if (JSON.stringify(last) === JSON.stringify(wanted)) return;
  }
  assert.deepEqual(last, wanted, what);
};
// The last answer of the conversation, with its links.
const file = join(root, 'agent', 'sessions', `${sid}.jsonl`);
const parentId = JSON.parse((await readFile(file, 'utf8')).trim().split('\n').at(-1)).id;
const text = `La page est prête : [voir l’essai](${site}/), puis [celle qui bouge](${site}/anime). [Écrire](mailto:a@b.test)`;
const message = { role: 'assistant', provider: 'simulation', model: 'demo', stopReason: 'stop', content: [{ type: 'text', text }], timestamp: Date.now() };
await appendFile(file, `${JSON.stringify({ type: 'message', id: randomUUID(), parentId, timestamp: new Date().toISOString(), message })}\n`);

const state = () => sandbox.app.browserManager.state(sid);
const page = () => native.page(sid)?.url();
/** What a Studio shows of the conversation, and of the menu of its links. */
function seen(where) {
  const menu = where.locator('.file-link-menu');
  return {
    menu,
    link: (name) => where.locator('.message.assistant:visible').last().getByRole('link', { name }),
    entries: () => menu.locator('button').allInnerTexts(),
    entry: (name) => menu.getByRole('menuitem', { name }),
  };
}
async function device({ width, height, address = sandbox.device, state = {} }) {
  const context = await sandbox.browser.newContext({
    ...{ viewport: { width, height }, deviceScaleFactor: 2, hasTouch: true, isMobile: true, locale: 'fr-FR' },
  });
  const phone = await context.newPage();
  phone.on('pageerror', (error) => errors.push(String(error.stack || error)));
  await phone.addInitScript((entries) => {
    for (const [key, value] of Object.entries(entries)) localStorage.setItem(`prime-studio.${key}`, JSON.stringify(value));
  }, state);
  await phone.goto(address);
  await phone.locator('#code').fill(CODE);
  await phone.locator('button[type=submit]').click();
  await phone.locator('.session-row').first().waitFor({ state: 'attached' });
  await phone.evaluate(() => [...document.querySelectorAll('button')].find((node) => node.textContent.trim() === 'Plus tard')?.click());
  const cdp = await context.newCDPSession(phone);
  const touch = (type, points) =>
    cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points.map(([x, y], id) => ({ x, y, id })) });
  return {
    ...{ context, page: phone },
    /** A finger that stays: Android then asks the page for its menu, which this Chromium does not. */
    async hold(locator) {
      const box = await locator.boundingBox();
      const [clientX, clientY] = [box.x + box.width / 2, box.y + box.height / 2];
      await touch('touchStart', [[clientX, clientY]]);
      await wait(700);
      await locator.evaluate(
        (node, at) => node.dispatchEvent(new PointerEvent('contextmenu', { ...at, pointerType: 'touch', bubbles: true, cancelable: true })),
        { clientX, clientY },
      );
      await touch('touchCancel', []);
      await wait(200);
    },
    shown: (panel) => panel.evaluate((node) => node.querySelector('.browser-device-veil').hidden && !!node.querySelector('video.browser-device')?.checkVisibility()),
  };
}

try {
  pc.on('pageerror', (error) => errors.push(String(error.stack || error)));
  await pc.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await pc.locator(`.session-row[data-session-id="${sid}"] .session-select`).click();
  const here = seen(pc);
  await here.link('voir l’essai').click({ button: 'right' });
  await until(here.entries, ALL);
  await pc.screenshot({ path: join(captures, 'links-pc.png') });
  await here.entry(ALL[2]).click();
  assert.equal(await pc.evaluate(() => navigator.clipboard.readText()), `${site}/`);
  const opened = pc.context().waitForEvent('page');
  await here.link('celle qui bouge').click({ button: 'right' });
  await here.entry(ALL[0]).click();
  assert.equal((await opened).url(), `${site}/anime`);
  await (await opened).close();
  assert.equal(page(), undefined, 'nothing was opened in the browser of Studio');
  // From the keyboard, and never instead of the copy of what is selected.
  await here.link('voir l’essai').focus();
  await pc.keyboard.press('ContextMenu');
  await until(here.entries, ALL);
  await pc.keyboard.press('Escape');
  assert.equal(await here.menu.isVisible(), false);
  assert.equal(await pc.evaluate(() => document.activeElement.textContent), 'voir l’essai');
  await here.link('voir l’essai').evaluate((node) => getSelection().selectAllChildren(node.closest('p')));
  await here.link('voir l’essai').click({ button: 'right' });
  assert.equal(await here.menu.isVisible(), false);
  await pc.keyboard.press('Escape');
  await pc.evaluate(() => getSelection().removeAllRanges());
  await here.link('Écrire').click({ button: 'right' });
  assert.equal(await here.menu.isVisible(), false, 'not a site');
  await pc.keyboard.press('Escape');
  ok('The menu of a link, its address and its page outside.');

  // The user has the page, until the agent needs it.
  await here.link('voir l’essai').click({ button: 'right' });
  await here.entry(ALL[1]).click();
  await until(page, `${site}/`);
  await until(() => state().control, 'user');
  assert.equal(await pc.locator('.browser-panel:visible .browser-url input').inputValue(), `${site}/`);
  assert.ok(await here.link('voir l’essai').isVisible(), 'beside the conversation');
  assert.ok(sandbox.app.browserManager.lent(sid));
  await here.link('celle qui bouge').click({ button: 'right' });
  await here.entry(ALL[1]).click();
  await until(page, `${site}/anime`);
  assert.deepEqual(state().tabs.map(({ url }) => url), [`${site}/`, `${site}/anime`]);
  await pc.screenshot({ path: join(captures, 'links-pc-browser.png') });
  ok('In the browser of the conversation, each link in its tab.');

  // The phone takes the page from the PC: it is where it was asked for.
  const phone = await device({ width: 390, height: 844 });
  await phone.page.locator('#toggle-sidebar').tap();
  await phone.page.locator(`.session-row[data-session-id="${sid}"] .session-select`).tap();
  const small = seen(phone.page);
  await small.link('voir l’essai').waitFor();
  await wait(600);
  await phone.hold(small.link('voir l’essai'));
  await until(small.entries, ALL);
  await phone.page.screenshot({ path: join(captures, 'links-phone.png') });
  // The keyboard that closes under the menu gives its room back.
  for (const height of [560, 844]) {
    await phone.page.setViewportSize({ width: 390, height });
    await until(async () => {
      const box = await small.menu.boundingBox();
      return !!box && box.y >= 0 && box.y + box.height <= height;
    }, true, `the menu in ${height} pixels`);
  }
  await small.entry(ALL[1]).tap();
  const tool = phone.page.locator('#inspector-browser .browser-panel.is-device');
  await until(() => phone.shown(tool), true);
  await until(page, `${site}/`);
  await until(() => state().tabs.length, 3);
  await until(() => state().control, 'user');
  await phone.page.screenshot({ path: join(captures, 'links-phone-browser.png') });
  // Taken back on the PC, a link asks for it again.
  await pc.locator('.browser-panel:visible [data-action="showHere"]').click();
  await until(() => tool.locator('.browser-empty p').innerText(), 'La page a été reprise sur le PC.');
  await phone.page.locator('#close-inspector').tap();
  await phone.hold(small.link('celle qui bouge'));
  await small.entry(ALL[1]).tap();
  await until(() => phone.shown(tool), true);
  await until(page, `${site}/anime`);
  await phone.context.close();
  // And the PC does the same.
  await here.link('voir l’essai').click({ button: 'right' });
  await here.entry(ALL[1]).click();
  await until(() => state().tabs.length, 5);
  await until(() => pc.locator('.browser-panel:visible .browser-frame').isVisible(), true);
  ok('A finger that stays on a link of a phone, whichever screen has the browser.');

  // On the canvas, the browser of the conversation comes beside it, in use.
  const items = [{ id: 'talk', type: 'conversation', cwd, sessionId: sid, x: 0, y: 0, w: 864, h: 700 }];
  const tablet = await device({ width: 1440, height: 800, state: { canvas: { version: 1, open: true, projects: [{ cwd, x: 0, y: 0 }], items } } });
  const talk = tablet.page.locator('.canvas-window[data-item="talk"]');
  await talk.waitFor();
  await wait(1200);
  await talk.tap();
  const large = seen(tablet.page);
  await large.link('voir l’essai').waitFor();
  await wait(800);
  await tablet.hold(large.link('voir l’essai'));
  await until(large.entries, ALL);
  assert.equal(await tablet.page.locator('.canvas-menu').isVisible(), false, 'one menu at a time');
  await tablet.page.screenshot({ path: join(captures, 'links-canvas.png') });
  await large.entry(ALL[1]).tap();
  const nav = tablet.page.locator('.canvas-window.is-tool');
  await until(() => nav.count(), 1);
  await until(() => tablet.shown(nav.locator('.browser-panel')), true);
  await until(page, `${site}/`);
  await until(() => state().control, 'user');
  assert.ok(await nav.evaluate((node) => node.classList.contains('is-used')));
  await wait(600);
  await tablet.page.screenshot({ path: join(captures, 'links-canvas-browser.png') });
  await tablet.context.close();
  ok('On the canvas of a tablet, in a window beside the conversation.');

  const reader = await device({ width: 390, height: 844, address: sandbox.reader });
  await reader.page.locator('#toggle-sidebar').tap();
  await reader.page.locator(`.session-row[data-session-id="${sid}"] .session-select`).tap();
  const only = seen(reader.page);
  await only.link('voir l’essai').waitFor();
  await wait(600);
  await reader.hold(only.link('voir l’essai'));
  await until(only.entries, [ALL[0], ALL[2]]);
  await reader.context.close();
  ok('Without the browser of the PC for who only reads.');
  assert.deepEqual(errors, []);
  console.log(`${checks} checks passed.`);
} finally {
  await sandbox.close();
  await rm(root, { recursive: true, force: true, maxRetries: 5 }).catch(() => {});
}
process.exit(0);
