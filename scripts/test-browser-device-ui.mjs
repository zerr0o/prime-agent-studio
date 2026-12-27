// The browser of the computer on a phone and on a tablet: seen, touched and written in. The server,
// the interface and WebRTC are real; the Windows application and the page are simulated.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { launchStudioBrowser } from './fixtures/browser.mjs';
import { createAfarSender } from './fixtures/browser-device.mjs';
import { createCanvasSandbox } from './canvas-sandbox.mjs';
import { fakeBrowserPipe } from '../test/helpers.mjs';

const captures = resolve('.local/device-ui');
await mkdir(captures, { recursive: true });
const root = await mkdtemp(join(tmpdir(), 'prime-afar-'));
const pipe = fakeBrowserPipe();
const sandbox = await createCanvasSandbox({ root, connectNative: pipe.connectNative });
const browser = await launchStudioBrowser();
const afar = await createAfarSender({ app: sandbox.app, pipe, browser, sound: true });
const manager = sandbox.app.browserManager;
const sid = 'demo-1-0';
const free = `_free-${'a'.repeat(32)}`;
const { cwd } = sandbox.projects[1];
const errors = [];
let checks = 0;
const ok = (message) => console.log(`ok - ${message}`, ++checks ? '' : '');
const until = async (read, wanted, what) => {
  let last;
  for (let i = 0; i < 160; i++) {
    last = await read();
    try {
      assert.deepEqual(last, wanted);
      return;
    } catch {}
    await new Promise((done) => setTimeout(done, 50));
  }
  assert.deepEqual(last, wanted, what);
};
const calls = (action) => afar.asked.filter(([name]) => name === action).length;
const see = (run, arg, id = sid) => afar.on(id, run, arg);
const texts = () => see((it) => it.texts);

/** A device; `state` is its local storage. */
async function device({ width, height, state = {}, readOnly = false }) {
  const context = await browser.newContext({
    ...{ viewport: { width, height }, deviceScaleFactor: 2, hasTouch: true, isMobile: true, locale: 'fr-FR' },
  });
  const page = await context.newPage();
  page.on('pageerror', (error) => errors.push(String(error.stack || error)));
  // As the gateway says it.
  await page.route('**/api/bootstrap*', async (route) => {
    const response = await route.fetch();
    const data = await response.json();
    await route.fulfill({ response, json: { ...data, preferences: { ...data.preferences, remote: true, readOnly } } });
  });
  await page.addInitScript((entries) => {
    // As on a real device, which comes by http.
    delete Crypto.prototype.randomUUID;
    for (const [key, value] of Object.entries(entries)) localStorage.setItem(`prime-studio.${key}`, JSON.stringify(value));
    // Out of sight for long enough, without waiting for it.
    const real = window.setTimeout;
    window.setTimeout = (run, ms, ...more) => real(run, [10000, 20000].includes(ms) ? 400 : ms, ...more);
  }, state);
  await page.goto(sandbox.url);
  await page.locator('.session-row').first().waitFor({ state: 'attached' });
  const cdp = await context.newCDPSession(page);
  const touch = (type, points) =>
    cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points.map(([x, y], id) => ({ x, y, id })) });
  const panel = page.locator('.browser-panel.is-device:visible').first();
  const frame = panel.locator('.browser-frame');
  /** How much the page is reduced, and how far it is moved up. */
  const drawn = (where = panel) =>
    where.locator('video.browser-device').evaluate((node) => {
      const { a, f } = new DOMMatrix(node.style.transform);
      return [a, -f];
    });
  /** Touches the page at `x`, `y`, in its own pixels. */
  const tap = async (x, y, where = panel) => {
    const [box, width] = [await where.locator('.browser-frame').boundingBox(), await where.locator('.browser-frame').evaluate((node) => node.offsetWidth)];
    const zoom = box.width / width;
    const [by, up] = await drawn(where);
    await touch('touchStart', [[box.x + x * by * zoom, box.y + (y * by - up) * zoom]]);
    await page.waitForTimeout(30);
    await touch('touchEnd', []);
  };
  return {
    ...{ context, page, cdp, touch, panel, frame, drawn, tap },
    button: (action) => panel.locator(`[data-action="${action}"]`),
    note: () => panel.locator('.browser-empty p').innerText(),
    veil: () => panel.locator('.browser-device-veil').evaluate((node) => (node.hidden ? '' : node.textContent)),
    shown: () => panel.evaluate((node) => !node.querySelector('.browser-frame').hidden && node.querySelector('.browser-device-veil').hidden && !!node.querySelector('video.browser-device')),
    active: () => page.evaluate(() => document.activeElement.className),
    async openTool() {
      await page.evaluate(() => [...document.querySelectorAll('button')].find((node) => node.textContent.trim() === 'Plus tard')?.click());
      if (await page.locator('#toggle-sidebar').isVisible()) await page.locator('#toggle-sidebar').tap();
      await page.locator(`.session-row[data-session-id="${sid}"] .session-select`).tap();
      await page.waitForTimeout(500);
      await page.locator('#toggle-details').tap();
      await page.locator('#inspector-tab-browser').tap();
    },
  };
}

try {
  // ------------------------------------------------------------- in its panel
  const phone = await device({ width: 390, height: 844 });
  await phone.page.waitForTimeout(600);
  assert.deepEqual(afar.asked, [], 'nothing runs for a browser that nobody looks at');
  await phone.openTool();
  await until(() => calls('answer'), 1);
  const field = phone.panel.locator('.browser-url input');
  await field.fill('lampe.test');
  await field.press('Enter');
  await until(phone.shown, true, 'the page is shown');
  const stage = () => phone.panel.locator('.browser-stage').evaluate((node) => [node.offsetWidth, node.offsetHeight]);
  const [across, down] = await stage();
  assert.ok(across < 400);
  assert.deepEqual(await see((it) => it.size), [560, Math.round((down * 560) / across)], 'as wide as a new browser on the canvas');
  assert.ok(Math.abs((await see((it) => it.dpr)) - (2 * across) / 560) < 0.01, 'with the pixels of this screen, no more');
  assert.equal(await phone.button('refs').isVisible(), false);
  await phone.page.screenshot({ path: join(captures, 'phone-page.png') });
  ok('Opened by hand, the tool shows the page, reduced to the width of a phone. Nothing before.');

  await phone.tap(100, 300);
  await phone.page.waitForTimeout(150);
  assert.deepEqual(await see((it) => it.seen.filter((event) => event.k)), []);
  assert.ok(await phone.button('take').evaluate((node) => node.classList.contains('browser-control-hint')));
  await phone.button('take').tap();
  await until(() => manager.state(sid).control, 'user');
  const whole = await see((it) => it.size);
  await field.focus();
  await phone.page.setViewportSize({ width: 390, height: 500 });
  await phone.page.waitForTimeout(700);
  assert.deepEqual(await see((it) => it.size), whole, 'writing an address changes nothing for the page');
  await field.blur();
  await phone.page.setViewportSize({ width: 390, height: 844 });
  await phone.page.waitForTimeout(700);
  assert.deepEqual(await see((it) => [it.size, it.seen]), [whole, []]);
  await phone.tap(100, 300);
  const touched = () => see((it) => it.taps.map(({ x, y }) => [Math.round(x), Math.round(y)]));
  await until(touched, [[100, 300]]);
  ok('A touch waits for the hand to be taken, then lands on its exact point.');

  const box = await phone.frame.boundingBox();
  const [x, y] = [box.x + 200, box.y + 450];
  await phone.touch('touchStart', [[x, y]]);
  for (let step = 1; step <= 10; step++) {
    await phone.touch('touchMove', [[x, y - step * 20]]);
    await phone.page.waitForTimeout(16);
  }
  await phone.touch('touchEnd', []);
  await until(() => see((it) => Math.round(it.scroll)), Math.round((200 * 560) / across));
  await see((it) => (it.scroll = 0));
  assert.equal(await phone.page.evaluate(() => scrollY), 0);
  ok('A finger scrolls the page, not the interface.');

  // Writing, as the keyboard of a phone does it: a word is composed, then corrected.
  const compose = (text) => phone.cdp.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length });
  const commit = (text) => phone.cdp.send('Input.insertText', { text });
  await phone.tap(100, 110);
  await until(phone.active, 'browser-device-field');
  for (const word of ['b', 'bo', 'bon', 'bonj', 'bonjoi', 'bonjoir']) await compose(word);
  await commit('Bonjour');
  await commit(' ça');
  await until(async () => (await texts())[1], 'Bonjour ça');
  await phone.page.keyboard.press('Backspace');
  await commit('e 👍🏽');
  await until(async () => (await texts())[1], 'Bonjour çe 👍🏽');
  await phone.page.keyboard.press('Backspace');
  await until(async () => (await texts())[1].startsWith('Bonjour çe '), true);
  ok('Words, their correction, accents and emoji arrive as written.');

  await see((it) => {
    it.texts[1] = 'déjà là';
  });
  await phone.tap(100, 110);
  await until(() => phone.page.evaluate(() => document.activeElement.value), 'déjà là');
  await phone.page.keyboard.press('Backspace');
  await until(async () => (await texts())[1], 'déjà l');
  for (let i = 0; i < 2; i++) await phone.page.keyboard.press('ArrowLeft');
  await commit('!');
  await until(async () => (await texts())[1], 'déjà! l');
  ok('What the field already held can be deleted, and the cursor moved in it.');

  await phone.tap(100, 165);
  await until(() => phone.page.evaluate(() => document.activeElement.type), 'password');
  await commit('secret');
  await until(async () => (await texts())[2], 'secret');
  // Nothing is lost while the network is.
  await see((it) => {
    it.deaf = true;
    setTimeout(() => (it.deaf = false), 400);
  });
  for (const letter of 'abcdefgh') {
    await commit(letter);
    await phone.page.waitForTimeout(20);
  }
  await until(async () => (await texts())[2], 'secretabcdefgh');
  ok('A password stays one, and a cut of 400 ms loses no letter.');

  // The keyboard takes the lower half of the screen.
  const size = await see((it) => it.size);
  await phone.tap(100, size[1] - 50);
  await until(() => phone.page.evaluate(() => document.activeElement.enterKeyHint), 'enter');
  await phone.page.setViewportSize({ width: 390, height: 500 });
  await phone.page.waitForTimeout(700);
  assert.deepEqual(await see((it) => it.size), size, 'the page keeps its size');
  const [, room] = await stage();
  const [by, up] = await phone.drawn();
  assert.ok((size[1] - 20) * by - up <= room && (size[1] - 80) * by - up >= 0, `the field is above the keyboard: ${[size, room, up]}`);
  await phone.page.screenshot({ path: join(captures, 'phone-keyboard.png') });
  await commit('un');
  await phone.page.keyboard.press('Enter');
  await commit('deux');
  await until(async () => (await texts())[3], 'un\ndeux');
  // Closed with the Back gesture: the field keeps the focus, only the room comes back.
  await phone.page.setViewportSize({ width: 390, height: 844 });
  await until(phone.active, '');
  await phone.page.waitForTimeout(700);
  assert.deepEqual(await see((it) => it.size), size);
  await phone.button('keyboard').tap();
  await until(phone.active, 'browser-device-field');
  await phone.button('keyboard').tap();
  await until(phone.active, '');
  await phone.tap(100, size[1] - 50);
  await until(phone.active, 'browser-device-field');
  await phone.tap(100, 40);
  await until(phone.active, '');
  ok('Above a keyboard, the page moves up to its field without changing size.');

  const choice = phone.panel.locator('.is-choice');
  await phone.tap(80, 220);
  await until(() => choice.evaluateAll((nodes) => nodes.map((node) => [node.tagName, node.length, node.value])), [['SELECT', 3, '0']]);
  await choice.selectOption('2');
  await until(() => see((it) => it.list), 3);
  await phone.tap(260, 220);
  await until(() => choice.evaluateAll((nodes) => nodes.map((node) => [node.type, node.value])), [['date', '2026-12-25']]);
  await phone.tap(100, 40);
  await until(() => choice.count(), 0);
  await until(() => see((it) => [it.date, it.seen.filter((event) => 'value' in event)]), ['2026-12-25', [{ value: 2 }, { value: null }]]);
  ok('A list and a date open with the ones of the device; left, they change nothing.');

  await phone.page.setViewportSize({ width: 844, height: 390 });
  const width = () => phone.panel.locator('video').evaluate((node) => node.style.width);
  await until(width, '843px', 'turned');
  await phone.tap(600, 60);
  await until(async () => (await touched()).at(-1), [600, 60]);
  await phone.button('fullscreen').tap();
  const under = () => phone.panel.locator('.browser-stage').evaluate((node) => [innerWidth, innerHeight - Math.round(node.getBoundingClientRect().top)]);
  await until(async () => (await under())[1] < 330 && (await under())[1] > 270, true, 'its tabs and its address stay');
  await until(() => see((it) => it.size), await under());
  await until(width, '844px');
  assert.ok(await phone.button('back').isVisible() && (await phone.button('reload').isVisible()));
  await phone.page.screenshot({ path: join(captures, 'phone-fullscreen.png') });
  await phone.button('fullscreen').tap();
  assert.equal(await phone.page.evaluate(() => document.fullscreenElement), null);
  await phone.page.setViewportSize({ width: 390, height: 844 });
  await until(() => see((it) => it.size), size);
  await until(width, `${size[0]}px`);
  ok('Turned, or on the whole screen, the page takes the new size, then its own again.');

  // ---------------------------------------------------- cut, taken, app closed
  await phone.button('mute').tap();
  await until(() => phone.panel.locator('video').evaluate((node) => node.muted), true);
  const opened = calls('open');
  await see((it) => it.pc.close());
  await until(phone.veil, 'Reconnexion au PC…');
  const [red, green] = await phone.panel.locator('canvas.browser-device').evaluate((node) => node.getContext('2d').getImageData(4, 4, 1, 1).data);
  assert.ok(green > red + 20, 'its last image stays, the green of its header');
  await phone.page.screenshot({ path: join(captures, 'phone-lost.png') });
  await until(async () => [calls('open') > opened, await phone.veil()], [true, '']);
  assert.equal(await phone.panel.locator('video').evaluate((node) => node.muted), true, 'still without sound');
  assert.equal(new Set(afar.asked.filter(([name]) => name === 'open').map(([, body]) => body.viewer)).size, 1);
  ok('Cut, it comes back by itself; its last image stays meanwhile.');

  const tablet = await device({ width: 820, height: 1180 });
  await tablet.openTool();
  await until(tablet.shown, true);
  await until(phone.note, 'La page est affichée sur un autre appareil.');
  const quiet = calls('open');
  await phone.page.waitForTimeout(1200);
  assert.equal(calls('open'), quiet, 'it does not take it back by itself');
  await phone.button('retry').tap();
  await until(phone.shown, true);
  await until(tablet.note, 'La page est affichée sur un autre appareil.');
  await tablet.context.close();
  ok('One device at a time: the other one says so, and can take it back.');

  afar.control.running = false;
  await afar.drop(sid, 'app');
  await until(async () => (await phone.note()).startsWith('Ouvrez Prime Agent Studio'), true);
  afar.control.running = true;
  await until(phone.shown, true);
  ok('The application of the computer closed, then open again.');

  const hide = (hidden) =>
    phone.page.evaluate((value) => {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => value });
      document.dispatchEvent(new Event('visibilitychange'));
    }, hidden);
  await hide(true);
  await until(() => afar.ticketOf(sid), undefined, 'out of sight, the page goes back to the computer');
  await hide(false);
  await until(async () => [await phone.shown(), await phone.veil()], [true, '']);
  await phone.page.locator('#close-inspector').tap();
  await until(() => afar.ticketOf(sid), undefined);
  await phone.page.locator('#toggle-details').tap();
  await until(phone.shown, true);
  await phone.context.close();
  ok('In the background, or once its tool is closed, nothing runs anymore.');

  const reader = await device({ width: 390, height: 844, readOnly: true });
  const before = afar.asked.length;
  await reader.openTool();
  await until(() => reader.page.locator('.browser-panel:visible').innerText(), 'Le navigateur s’affiche sur l’ordinateur');
  assert.equal(afar.asked.length, before);
  await reader.context.close();
  ok('Consultation keeps the notice, and asks for nothing.');

  // --------------------------------------------------------------- on the canvas
  const target = { projectCwd: cwd, execCwd: cwd, sessionId: sid, viewRunId: null, viewId: null, nonce: null };
  const linked = { id: 'tool:browser:m0', locked: true, target };
  const alone = { id: `tool:browser:free-${'a'.repeat(32)}`, locked: false, target: null };
  const tool = (id, name, left) => ({ id, type: 'tool', tool: name, cwd: name === linked.id ? cwd : '', x: left, y: 0, w: 620, h: 740 });
  const talk = { id: 'talk', type: 'conversation', cwd, sessionId: sid, x: 0, y: 0, w: 864, h: 1050 };
  const items = [talk, tool('nav', linked.id, 900), tool('alone', alone.id, 1700)];
  const state = { canvas: { version: 1, open: true, projects: [{ cwd, x: 0, y: 0 }], items }, 'docking.tools': { version: 1, entries: [linked, alone] } };
  await manager.setControl(sid, 'agent').catch(() => {});
  const wide = await device({ width: 1180, height: 820, state });
  const { page } = wide;
  const win = (id) => page.locator(`.canvas-window[data-item="${id}"]`);
  const camera = () => page.evaluate(() => document.querySelector('.canvas-world').style.transform);
  const take = async (id) => {
    const at = await win(id).boundingBox();
    await page.touchscreen.tap(at.x + at.width / 2, at.y + at.height / 2);
    await page.waitForTimeout(700);
  };
  await page.waitForTimeout(1200);
  await page.evaluate(() => document.querySelector('#canvas-fit').click());
  await page.waitForTimeout(700);
  assert.equal(afar.asked.length, before);
  assert.match(await win('nav').locator('.browser-empty p').innerText(), /^Touchez la fenêtre/);
  await take('nav');
  const seen = { panel: win('nav').locator('.browser-panel'), frame: win('nav').locator('.browser-frame') };
  await until(() => seen.frame.evaluate((node) => !node.hidden && !!node.querySelector('video')), true);
  assert.deepEqual(await see((it) => it.seen), [], 'the first touch only takes the window');
  await until(() => manager.state(sid).control, 'user');
  const at = await seen.frame.boundingBox();
  await page.touchscreen.tap(at.x + 100, at.y + 110);
  await until(() => see((it) => [it.taps, it.field]), [[{ x: 100, y: 110 }], 1]);
  await page.setViewportSize({ width: 1180, height: 480 });
  await page.waitForTimeout(700);
  const written = await page.evaluate(() => document.activeElement.getBoundingClientRect().toJSON());
  assert.ok(written.top >= 50 && written.bottom < 480, `the field stays in view: ${JSON.stringify(written)}`);
  await page.screenshot({ path: join(captures, 'canvas-keyboard.png') });
  await page.setViewportSize({ width: 1180, height: 820 });
  await page.waitForTimeout(600);
  ok('On the canvas, a window shows its page from the first touch, which stays with the canvas.');

  const zoomed = await camera();
  const middle = await seen.frame.boundingBox();
  const [cx, cy] = [middle.x + middle.width / 2, middle.y + middle.height / 2];
  await wide.touch('touchStart', [[cx, cy]]);
  await wide.touch('touchStart', [[cx, cy], [cx - 200, cy]]);
  for (let step = 1; step <= 8; step++) {
    await wide.touch('touchMove', [[cx - step * 8, cy], [cx - 200 + step * 8, cy]]);
    await page.waitForTimeout(16);
  }
  await wide.touch('touchEnd', []);
  await page.waitForTimeout(600);
  assert.notEqual(await camera(), zoomed);
  await until(() => see((it) => [it.seen.at(-1).k, it.scroll]), ['cancel', 0]);
  ok('Two fingers zoom the canvas, even over the page, which feels nothing.');

  await take('alone');
  const address = win('alone').locator('.browser-url input');
  await until(() => address.isDisabled(), false);
  await address.fill('musique.test');
  await address.press('Enter');
  await until(() => win('alone').locator('.browser-frame').evaluate((node) => !node.hidden && !!node.querySelector('video')), true);
  assert.equal(await win('alone').locator('[data-action="take"]').isVisible(), false);
  await page.waitForTimeout(300);
  const other = await win('alone').locator('.browser-frame').boundingBox();
  await page.touchscreen.tap(other.x + 60, other.y + 300);
  await until(() => see((it) => it.taps.length, null, free), 1);
  await page.screenshot({ path: join(captures, 'canvas-two.png') });
  await until(() => manager.state(sid).control, 'agent', 'the linked one is the agent’s again');
  ok('An independent browser too, and the agent has its page back once the user is elsewhere.');

  await page.evaluate(() => {
    const world = document.querySelector('#canvas');
    for (let i = 0; i < 6; i++) world.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
  });
  await page.locator('#toggle-canvas').tap();
  await until(() => [afar.ticketOf(sid), afar.ticketOf(free)], [undefined, undefined], 'the canvas is out of sight');
  await wide.context.close();
  ok('Out of sight, both go back to the computer.');

  // On a phone, what a window holds is laid out for the screen, but not the page: it is as large as its window.
  const layout = `${sandbox.url}/api/canvas`;
  const { id, revision, entries } = await (await fetch(layout)).json();
  const [key, { rev, value }] = Object.entries(entries).find(([, entry]) => entry.value?.w === 620 && entry.value.cwd);
  const changes = [{ key, seen: rev, age: 0, value: { ...value, w: 1800, h: 1600 } }];
  await fetch(layout, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, since: revision, changes }) });
  const hand = await device({ width: 390, height: 844, state });
  const nav = hand.page.locator('.canvas-window[data-item="nav"]');
  await hand.page.waitForTimeout(1200);
  await hand.page.evaluate(() => document.querySelector('#canvas-fit').click());
  await hand.page.waitForTimeout(700);
  // From afar, the first touch comes to the project; its name is in the middle.
  for (const down of [0.5, 0.9]) {
    const spot = await nav.boundingBox();
    await hand.page.touchscreen.tap(spot.x + spot.width / 2, spot.y + spot.height * down);
    await hand.page.waitForTimeout(900);
  }
  await until(() => nav.locator('.browser-frame').evaluate((node) => !node.hidden && !!node.querySelector('video')), true);
  const inside = () => nav.evaluate((node) => node.clientWidth);
  await until(async () => (await see((it) => it.size[0])) - (await inside()), 0);
  assert.ok((await inside()) > 1790);
  await hand.page.waitForTimeout(700);
  assert.equal(await hand.page.locator('.canvas-world').getAttribute('data-level'), 'mid', 'in use, it is not far');
  assert.ok(await nav.locator('.canvas-window-bar').isVisible());
  await until(() => manager.state(sid).control, 'user');
  await see((it) => (it.taps = []));
  await hand.tap(900, 400, nav);
  await until(async () => (await touched()).map(([x, y]) => Math.abs(x - 900) + Math.abs(y - 400) < 4), [true]);
  await hand.page.screenshot({ path: join(captures, 'canvas-large.png') });
  const corner = await nav.locator('.canvas-window-size').boundingBox();
  const [right, bottom] = [corner.x + corner.width / 2, corner.y + corner.height / 2];
  await hand.touch('touchStart', [[right, bottom]]);
  for (let step = 1; step <= 10; step++) {
    await hand.touch('touchMove', [[right - step * 12, bottom - step * 12]]);
    await hand.page.waitForTimeout(16);
  }
  await hand.touch('touchEnd', []);
  await until(async () => (await inside()) < 1400, true);
  await until(async () => (await see((it) => it.size[0])) - (await inside()), 0);
  await hand.context.close();
  ok('On the canvas of a phone, the page is as large as its window, and follows it.');
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ checks, errors }));
} finally {
  await browser.close();
  await sandbox.close();
  await rm(root, { recursive: true, force: true, maxRetries: 5 });
}
