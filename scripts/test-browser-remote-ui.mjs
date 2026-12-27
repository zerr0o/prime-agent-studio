// The browser of the PC on a phone and on a tablet, all the way: the interface of the device, the
// gateway, the server, the interface of the PC and a real page. Only Windows is played.
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { CODE, createAfarSandbox } from './browser-afar-sandbox.mjs';

const captures = resolve('.local/device-ui');
await mkdir(captures, { recursive: true });
const sandbox = await createAfarSandbox();
const { native, pc, site } = sandbox;
const sid = 'demo-1-0';
const { cwd } = sandbox.projects[1];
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

async function device({ width, height, state = {}, address = sandbox.device }) {
  const context = await sandbox.browser.newContext({
    ...{ viewport: { width, height }, deviceScaleFactor: 2, hasTouch: true, isMobile: true, locale: 'fr-FR' },
  });
  const page = await context.newPage();
  page.on('pageerror', (error) => errors.push(String(error.stack || error)));
  await page.addInitScript((entries) => {
    // As on a real device, which comes by http.
    delete Crypto.prototype.randomUUID;
    for (const [key, value] of Object.entries(entries)) localStorage.setItem(`prime-studio.${key}`, JSON.stringify(value));
  }, state);
  await page.goto(address);
  await page.locator('#code').fill(CODE);
  await page.locator('button[type=submit]').click();
  await page.locator('.session-row').first().waitFor({ state: 'attached' });
  await page.evaluate(() => [...document.querySelectorAll('button')].find((node) => node.textContent.trim() === 'Plus tard')?.click());
  const cdp = await context.newCDPSession(page);
  const touch = (type, points) =>
    cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points.map(([x, y], id) => ({ x, y, id })) });
  /** What a panel shows, by the place it has on the device. */
  const inside = (root) => {
    const panel = root.locator('.browser-panel.is-device');
    const frame = panel.locator('.browser-frame');
    const at = async (x, y) => {
      const box = await frame.boundingBox();
      const zoom = box.width / (await frame.evaluate((node) => node.offsetWidth));
      const by = zoom * (await panel.locator('video.browser-device').evaluate((node) => new DOMMatrix(node.style.transform).a));
      return [box.x + x * by, box.y + y * by];
    };
    const middle = async (selector, id = sid) => {
      const box = await native.page(id).locator(selector).boundingBox();
      return at(box.x + Math.min(box.width / 2, 30), box.y + box.height / 2);
    };
    return {
      panel,
      frame,
      at,
      button: (action) => panel.locator(`[data-action="${action}"]`),
      shown: () => panel.evaluate((node) => node.querySelector('.browser-device-veil').hidden && !!node.querySelector('video.browser-device')?.checkVisibility()),
      note: () => panel.locator('.browser-empty p').innerText(),
      // Of the page: that of its place, but never narrower than a new browser on the canvas.
      size: () =>
        panel.locator('.browser-stage').evaluate((node) => {
          const more = Math.max(1, 560 / node.offsetWidth);
          return [node.offsetWidth, node.offsetHeight].map((side) => Math.round(side * more));
        }),
      async tap(selector, id) {
        const point = await middle(selector, id);
        await touch('touchStart', [point]);
        await wait(30);
        await touch('touchEnd', []);
      },
      async go(address) {
        const field = panel.locator('.browser-url input');
        await until(() => field.isDisabled(), false);
        await field.fill(address);
        await field.press('Enter');
      },
    };
  };
  return { context, page, cdp, touch, inside };
}
const size = (id = sid) => native.page(id)?.evaluate(() => [innerWidth, innerHeight]);
/** The page has the size that its place on the device gives it. */
const fits = (where, what) => until(async () => JSON.stringify(await size()) === JSON.stringify(await where.size()), true, what);
const read = (selector) => native.page(sid).locator(selector).inputValue();

try {
  // ------------------------------------------------------- a phone, its panel
  const phone = await device({ width: 390, height: 844 });
  const tool = phone.inside(phone.page.locator('#inspector-browser'));
  await phone.page.locator('#toggle-sidebar').tap();
  await phone.page.locator(`.session-row[data-session-id="${sid}"] .session-select`).tap();
  await wait(500);
  await phone.page.locator('#toggle-details').tap();
  await phone.page.locator('#inspector-tab-browser').tap();
  await tool.go(site);
  await until(tool.shown, true);
  await fits(tool, 'the page follows the screen');
  ok('A page of the PC on a phone, reduced to its width.');

  await tool.button('take').tap();
  await until(async () => (await tool.button('take').getAttribute('data-owner')), 'user');
  await tool.tap('#name');
  await until(() => phone.page.evaluate(() => document.activeElement.className), 'browser-device-field');
  for (const word of ['n', 'no', 'noe'])
    await phone.cdp.send('Input.imeSetComposition', { text: word, selectionStart: word.length, selectionEnd: word.length });
  for (const text of ['Noël', ' à', ' Nantes']) await phone.cdp.send('Input.insertText', { text });
  await phone.page.keyboard.press('Backspace');
  await until(() => read('#name'), 'Noël à Nante');
  await tool.tap('#secret');
  await until(() => phone.page.evaluate(() => document.activeElement.type), 'password');
  await phone.cdp.send('Input.insertText', { text: 'clé' });
  await until(() => read('#secret'), 'clé');
  await tool.tap('#note');
  await until(() => native.page(sid).evaluate(() => document.activeElement.id), 'note');
  await until(() => phone.page.evaluate(() => document.activeElement.value), '');
  await phone.cdp.send('Input.insertText', { text: 'un' });
  await phone.page.keyboard.press('Enter');
  await phone.cdp.send('Input.insertText', { text: 'deux' });
  await until(() => read('#note'), 'un\ndeux');
  ok('Words, a correction, a password and lines, in the real fields.');

  await tool.tap('#size');
  await phone.page.locator('.is-choice').selectOption('1');
  await until(() => read('#size'), 'm');
  await tool.tap('#day');
  await phone.page.locator('.is-choice').fill('2027-02-03');
  await until(() => read('#day'), '2027-02-03');
  await tool.tap('#add');
  await until(() => native.page(sid).locator('#count').innerText(), '1');
  ok('A list, a date and a button.');

  const [x, y] = await tool.at(200, 500);
  await phone.touch('touchStart', [[x, y]]);
  for (let step = 1; step <= 12; step++) {
    await phone.touch('touchMove', [[x, y - step * 25]]);
    await wait(16);
  }
  await phone.touch('touchEnd', []);
  await until(async () => (await native.page(sid).evaluate(() => scrollY)) > 200, true);
  await phone.page.screenshot({ path: join(captures, 'remote-phone.png') });
  // Its momentum first: a touch would only stop it.
  await wait(1200);
  await native.page(sid).evaluate(() => scrollTo(0, 0));
  await wait(300);
  await tool.tap('a[target=_blank]');
  await until(() => tool.panel.locator('.browser-tab').count(), 2);
  await until(async () => /anime$/.test(await tool.panel.locator('.browser-url input').inputValue()), true);
  await until(tool.shown, true);
  await tool.panel.locator('.browser-tab-close').last().tap();
  await until(() => tool.panel.locator('.browser-tab').count(), 1);
  ok('It scrolls, and a link opens in a new tab of the same browser.');

  // Its sound: only while the page makes some, and the phone is not silent.
  await phone.page.evaluate(() => {
    const context = new AudioContext();
    const analyser = context.createAnalyser();
    let source = null;
    window.tone = () => {
      const video = document.querySelector('video.browser-device');
      if (video.srcObject !== source) context.createMediaStreamSource((source = video.srcObject)).connect(analyser);
      const levels = new Uint8Array(analyser.frequencyBinCount);
      analyser.getByteFrequencyData(levels);
      const top = levels.indexOf(Math.max(...levels));
      return levels[top] > 100 ? Math.round((top * context.sampleRate) / analyser.fftSize / 50) * 50 : 0;
    };
  });
  const tone = () => phone.page.evaluate(() => tone());
  assert.equal(native.heard(sid), false, 'a silent page is not listened to');
  native.play(sid, true);
  await until(tone, 450, 'the 440 Hz of the page');
  assert.equal(await tool.panel.locator('video').evaluate((node) => node.muted), false);
  await phone.page.setViewportSize({ width: 844, height: 390 });
  await until(async () => (await size())[0], 843);
  await phone.page.setViewportSize({ width: 390, height: 844 });
  await fits(tool);
  await until(tone, 450, 'still there once turned');
  await tool.button('mute').tap();
  await until(() => native.heard(sid), false, 'nothing is listened to for a silent phone');
  assert.equal(await tool.panel.locator('video').evaluate((node) => node.muted), true);
  await tool.button('mute').tap();
  await until(tone, 450);
  native.play(sid, false);
  await until(() => native.heard(sid), false);
  native.play(sid, true);
  await until(tone, 450);
  await phone.page.locator('#close-inspector').tap();
  await until(() => native.heard(sid), false, 'the tool is closed');
  native.play(sid, false);
  await phone.page.locator('#toggle-details').tap();
  await until(tool.shown, true);
  ok('Its sound is heard on the phone, and taken from Windows only while someone listens.');

  // ------------------------------------------- the PC, then its application
  await pc.locator(`.session-row[data-session-id="${sid}"] .session-select`).click();
  await pc.locator('button[data-dock-tab="browser"]').click();
  const here = pc.locator('.browser-panel:visible');
  await here.getByText('Affiché sur un autre appareil').waitFor();
  await here.locator('[data-action="showHere"]').click();
  await until(tool.note, 'La page a été reprise sur le PC.');
  await until(async () => (await size())[0] !== 560, true, 'the size of the PC');
  await tool.button('retry').tap();
  await until(tool.shown, true);
  await fits(tool);
  await native.setOpen(false);
  await until(tool.note, 'Ouvrez Prime Agent Studio sur l’ordinateur pour utiliser le navigateur ici.');
  native.freeze(true);
  await tool.button('retry').tap();
  await until(tool.note, 'Connexion…', 'the attempt is seen');
  await until(tool.note, 'L’application de l’ordinateur ne répond pas. Réessayez.');
  native.freeze(false);
  await native.setOpen(true);
  await until(tool.note, 'L’agent n’a pas encore ouvert de page');
  await phone.context.close();
  ok('Taken back on the PC, then on the phone; the application closed, frozen, then open again.');

  // ------------------------------------------- a tablet held flat, its tabs
  const tablet = await device({ width: 1440, height: 718 });
  await tablet.page.locator(`.session-row[data-session-id="${sid}"] .session-select`).tap();
  await wait(500);
  const tab = tablet.inside(tablet.page.locator('.dock-workspace'));
  await tablet.page.locator('button[data-dock-tab="browser"] .dock-tab-label').tap();
  await tab.go(site);
  await until(tab.shown, true);
  await fits(tab);
  await tab.button('take').tap();
  await until(async () => tab.button('take').getAttribute('data-owner'), 'user');
  await tab.tap('#name');
  await until(() => tablet.page.evaluate(() => document.activeElement.className), 'browser-device-field');
  await tablet.cdp.send('Input.insertText', { text: 'Tablette' });
  await until(() => read('#name'), 'Tablette');
  await tablet.page.screenshot({ path: join(captures, 'remote-tablet-tabs.png') });
  // Under its tabs and its address, which stay.
  const whole = async () => tablet.page.evaluate(() => {
    const top = document.fullscreenElement?.querySelector('.browser-stage').getBoundingClientRect().top;
    return top > 60 && top < 110 && [innerWidth, Math.round(innerHeight - top)];
  });
  const wide = async (across) => until(async () => { const all = await whole(); return !!all && all[0] === across && String(await size()) === String(all); }, true, 'the whole screen');
  await tab.button('fullscreen').tap();
  await wide(1440);
  // The images follow the size, a moment later.
  await until(() => tab.panel.locator('video').evaluate((node) => Math.abs(node.videoWidth / node.videoHeight - node.offsetWidth / node.offsetHeight) < 0.02), true, 'never stretched');
  await tablet.page.screenshot({ path: join(captures, 'remote-tablet-whole.png') });
  await tablet.page.evaluate(() => document.exitFullscreen());
  await fits(tab);
  // Turned, it goes to the drawer and back, and the page stays there, on its whole screen too.
  const turned = async (width, height) => {
    await tablet.page.setViewportSize({ width, height });
    await wait(400);
  };
  const drawer = tablet.inside(tablet.page.locator('#details-panel #inspector-browser'));
  await turned(718, 1440);
  await until(drawer.shown, true, 'upright, in the drawer');
  await fits(drawer);
  await drawer.button('fullscreen').tap();
  await wide(718);
  await turned(1440, 718);
  await wide(1440);
  assert.ok(await tablet.page.evaluate(() => !!document.fullscreenElement?.checkVisibility()), 'still on the whole screen');
  await tablet.page.evaluate(() => document.exitFullscreen());
  await until(tab.shown, true, 'flat again, in its tab');
  await fits(tab);
  await tab.button('fullscreen').tap();
  await wide(1440);
  await turned(718, 1440);
  await wide(718);
  assert.ok(await tablet.page.evaluate(() => !!document.fullscreenElement?.checkVisibility()), 'in this direction too');
  await tablet.page.evaluate(() => document.exitFullscreen());
  await until(drawer.shown, true);
  await turned(1440, 718);
  await until(tab.shown, true);
  // Another tab in front: the page goes back to the PC, and comes again with its tab.
  await tablet.page.locator('button[data-dock-tab="files"] .dock-tab-label').tap();
  await until(async () => (await size())[0] !== (await tab.size())[0], true);
  await turned(718, 1440);
  assert.equal(await tablet.page.locator('#details-panel').isVisible(), false, 'nothing opens for another tool');
  await turned(1440, 718);
  await tablet.page.locator('button[data-dock-tab="browser"] .dock-tab-label').tap();
  await until(tab.shown, true);
  ok('In a tab of a tablet, on its whole screen, and turned both ways.');

  // Independent browsers in its tabs, from the button of a group then from a tab held.
  const FREE = 'tool:browser:free-';
  const own = (tabId) => `_free-${tabId.slice(FREE.length)}`;
  const { page } = tablet;
  const frees = () => page.locator(`button[data-dock-tab^="${FREE}"]`).evaluateAll((all) => all.map((node) => node.dataset.dockTab));
  const add = async (path) => {
    const known = await frees();
    await page.locator('#docking-context-menu .dock-menu-submenu').first().tap();
    await page.locator('[data-dock-add="free_browser"]').tap();
    await until(async () => (await frees()).length, known.length + 1);
    const id = (await frees()).find((one) => !known.includes(one));
    const its = tablet.inside(page.locator(`[id="dock-view-${id}"]`));
    await until(() => its.panel.locator('.browser-url input').evaluate((node) => node === document.activeElement), true, 'its address can be typed');
    await tablet.cdp.send('Input.insertText', { text: site + path });
    await page.keyboard.press('Enter');
    await until(its.shown, true);
    return { id, its };
  };
  await page.locator('.dock-group:has(button[data-dock-tab="browser"]) .dock-more').tap();
  const one = await add('');
  await one.its.tap('#name', own(one.id));
  await until(() => page.evaluate(() => document.activeElement.className), 'browser-device-field');
  await tablet.cdp.send('Input.insertText', { text: 'Seul' });
  const written = () => native.page(own(one.id)).locator('#name').inputValue();
  await until(written, 'Seul');
  const talk = page.locator('.dock-tab.is-conversation.is-focused');
  const held = await talk.boundingBox();
  await tablet.touch('touchStart', [[held.x + held.width / 2, held.y + held.height / 2]]);
  await wait(600);
  await tablet.touch('touchEnd', []);
  const two = await add('/anime');
  // Behind another tab, and given back to the PC, its page still ends with it.
  assert.ok(await one.its.shown(), 'in two groups, both are shown');
  await talk.tap();
  await until(() => sandbox.app.browserManager.state(own(two.id)).afar, null);
  assert.ok(native.page(own(two.id)));
  await page.locator(`[data-dock-close="${two.id}"]`).tap();
  await until(() => !native.page(own(two.id)), true, 'its page is ended');
  // The canvas has its own ones; the tabs find theirs again, once loaded again too.
  await page.locator('#toggle-canvas').tap();
  await until(() => page.locator('.workspace.is-canvas').count(), 1);
  assert.equal(await page.locator('.canvas-window.is-tool').count(), 0);
  await page.locator('#toggle-canvas').tap();
  await until(one.its.shown, true);
  await page.reload();
  await one.its.button('retry').tap();
  await until(one.its.shown, true);
  assert.deepEqual([await frees(), await written()], [[one.id], 'Seul']);
  await page.locator(`[data-dock-close="${one.id}"]`).tap();
  await until(() => !native.page(own(one.id)), true);
  await tablet.context.close();
  const reader = await device({ width: 1440, height: 718, address: sandbox.reader });
  await reader.page.locator('.dock-more').first().tap();
  await reader.page.locator('#docking-context-menu .dock-menu-submenu').first().tap();
  assert.equal(await reader.page.locator('[data-dock-add="browser"]').count(), 1);
  assert.equal(await reader.page.locator('[data-dock-add="free_browser"]').count(), 0, 'not for who only reads');
  await reader.context.close();
  ok('Independent browsers in its tabs, each ended with its own.');

  // -------------------------------------------------------------- its canvas
  const target = { projectCwd: cwd, execCwd: cwd, sessionId: sid, viewRunId: null, viewId: null, nonce: null };
  const linked = { id: 'tool:browser:m0', locked: true, target };
  const items = [
    { id: 'talk', type: 'conversation', cwd, sessionId: sid, x: 0, y: 0, w: 864, h: 1050 },
    { id: 'nav', type: 'tool', tool: linked.id, cwd, x: 900, y: 0, w: 620, h: 740 },
  ];
  const state = { canvas: { version: 1, open: true, projects: [{ cwd, x: 0, y: 0 }], items }, 'docking.tools': { version: 1, entries: [linked] } };
  const flat = await device({ width: 1440, height: 718, state });
  const window_ = flat.page.locator('.canvas-window[data-item="nav"]');
  const nav = flat.inside(window_);
  await window_.waitFor();
  await wait(1200);
  await flat.page.locator('#canvas-fit').tap();
  await wait(700);
  const box = await window_.boundingBox();
  await flat.page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
  await until(nav.shown, true);
  await until(async () => (await size())[0] - (await window_.evaluate((node) => node.clientWidth)), 0, 'the page is as large as its window');
  await wait(500);
  await until(() => sandbox.app.browserManager.state(sid).control, 'user');
  await nav.tap('#add');
  await until(() => native.page(sid).locator('#count').innerText(), '1');
  await flat.page.screenshot({ path: join(captures, 'remote-tablet-canvas.png') });
  // Its header grows as the view moves back, but never over the tabs of the page.
  for (let step = 0; step < 4; step++) {
    const [bar, tabs, level] = await window_.evaluate((node) => [
      node.querySelector('.canvas-window-bar').getBoundingClientRect().bottom,
      node.querySelector('.browser-strip').getBoundingClientRect().top,
      node.closest('[data-level]').dataset.level,
    ]);
    assert.ok(level === 'far' || tabs >= bar - 1, JSON.stringify({ step, level, bar, tabs }));
    if (step === 2) await flat.page.screenshot({ path: join(captures, 'remote-tablet-canvas-back.png') });
    await flat.page.locator('.canvas-tools button').first().tap();
    await wait(500);
  }
  ok('In a window of its canvas, from the first touch.');

  // An independent browser, made and ended on the tablet.
  await flat.page.locator('#canvas-fit').tap();
  await wait(700);
  await flat.touch('touchStart', [[300, 690]]);
  await wait(600);
  await flat.touch('touchEnd', []);
  await flat.page.getByRole('menuitem', { name: 'Navigateur indépendant' }).tap();
  const alone = flat.page.locator('.canvas-window.is-tool:not([data-item="nav"])');
  // Added near an edge, it comes to the middle, to be read and typed in.
  await wait(700);
  const { x: left, y: top, width: across, height: tall } = await alone.boundingBox();
  assert.ok(left > 200 && top > 0 && left + across < 1440 && top + tall < 718 && across > 700, 'seen whole, from close');
  const music = flat.inside(alone);
  await music.go(`${site}/anime`);
  await until(music.shown, true);
  const free = await flat.page.evaluate(() => {
    const { entries } = JSON.parse(localStorage.getItem('prime-studio.docking.tools'));
    return `_free-${entries.find((entry) => entry.id.startsWith('tool:browser:free-')).id.slice('tool:browser:free-'.length)}`;
  });
  assert.ok(native.page(free));
  await alone.locator('.canvas-window-action[aria-label^="Fermer"]').tap();
  await until(() => !native.page(free), true, 'its page is ended');
  await flat.context.close();
  ok('An independent browser, made and ended there.');
  assert.deepEqual(errors, []);
  console.log(`${checks} checks passed.`);
} finally {
  await sandbox.close();
}
process.exit(0);
