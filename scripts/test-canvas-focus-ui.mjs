// The one rule of the canvas: a click takes a window in use, near or far, and from then
// on the pointer and the wheel go to what it holds. Everywhere else, the wheel zooms.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launchStudioBrowser } from './fixtures/browser.mjs';
import { createCanvasSandbox } from './canvas-sandbox.mjs';

const root = await mkdtemp(join(tmpdir(), 'prime-canvas-focus-'));
const sandbox = await createCanvasSandbox({ root });
const browser = await launchStudioBrowser();
const errors = [];
const ok = (message) => console.log(`ok - ${message}`);
try {
  const page = await browser.newPage({ viewport: { width: 1900, height: 1000 }, locale: 'fr-FR' });
  page.on('pageerror', (error) => errors.push(String(error.stack || error)));
  const { cwd } = sandbox.projects[1];
  const item = (id, x) => ({ id, type: 'conversation', cwd, sessionId: id, x, y: 0, w: 700, h: 800 });
  await page.addInitScript(
    (saved) => localStorage.getItem('prime-studio.canvas') || localStorage.setItem('prime-studio.canvas', saved),
    JSON.stringify({
      version: 1,
      open: true,
      projects: [{ cwd, x: 0, y: 0 }],
      items: [item('demo-1-3', 0), item('demo-1-4', 760)],
    }),
  );
  // A Roadmap long enough to scroll, on both of its first tabs.
  let { revision } = await sandbox.app.roadmap.read(cwd);
  const seed = async (action, body) =>
    ({ revision } = await sandbox.app.roadmap.mutate(cwd, { action, expectedRevision: revision, ...body }));
  await seed('init');
  for (let n = 1; n <= 30; n++) await seed('plan.create', { title: `Plan ${n}` });
  await seed('backlog.add', { items: Array.from({ length: 60 }, (_, n) => ({ text: `Idée ${n + 1}` })) });
  await page.goto(sandbox.url);
  await page.locator('#session-list .session-row[data-session-id="demo-1-3"] .session-select').click();
  const settle = () => page.waitForTimeout(1000);
  const win = (id) => page.locator(`[data-item="${id}"]`);
  const camera = () =>
    page.evaluate(() => {
      const matrix = new DOMMatrix(getComputedStyle(document.querySelector('.canvas-world')).transform);
      return { x: matrix.e, y: matrix.f, z: matrix.a };
    });
  const surface = await page.locator('#canvas').boundingBox();
  const spot = async (id, dx, dy) => {
    const box = await win(id).boundingBox();
    return [box.x + box.width * dx, box.y + box.height * dy];
  };
  const box = (id) => win(id).locator('.composer-form textarea');
  const inUse = () => page.locator('.is-used').evaluateAll((nodes) => nodes.map((node) => node.dataset.item));
  const empty = [surface.x + surface.width / 2, surface.y + surface.height - 12];
  await win('demo-1-3').and(page.locator('[data-live]')).waitFor();
  await win('demo-1-4').and(page.locator('[data-live]')).waitFor();
  // A tool under both conversations, long enough to scroll.
  await page.click('#canvas-fit');
  await settle();
  await page.mouse.click(surface.x + 30, surface.y + surface.height - 60, { button: 'right' });
  await page.locator('.canvas-menu button', { hasText: 'Roadmap' }).click();
  await settle();
  await page.evaluate(() => {
    const saved = JSON.parse(localStorage.getItem('prime-studio.canvas'));
    Object.assign(saved.items.find((item) => item.tool), { id: 'tool', x: 1600, y: 60, w: 700, h: 800 });
    addEventListener('beforeunload', () => localStorage.setItem('prime-studio.canvas', JSON.stringify(saved)));
  });
  await page.reload();
  await win('tool').and(page.locator('[data-live]')).waitFor();
  await page.waitForTimeout(1500);

  // Where a window is scrolled: its largest area that can be.
  const scrolled = (id) =>
    win(id).evaluate((node) => {
      const areas = [...node.querySelectorAll('.canvas-window-live *')].filter(
        (one) => one.scrollHeight > one.clientHeight + 40 && one.clientHeight > 150,
      );
      return areas.reduce((sum, one) => sum + one.scrollTop, 0);
    });
  // The start of a line of text that can be seen.
  const line = (id) =>
    win(id).evaluate((node) => {
      for (const text of node.querySelectorAll('.message-body p')) {
        const box = text.getBoundingClientRect();
        const at = [box.x + 5, box.y + Math.min(8, box.height / 2)];
        if (text.textContent.length > 20 && document.elementFromPoint(...at) === text) return at;
      }
    });
  const zoomTo = async (level) => {
    await page.click('#canvas-fit');
    await settle();
    await page.mouse.click(...empty);
    for (let turn = 0; turn < 30 && Math.abs((await camera()).z / level - 1) > 0.02; turn++) {
      const step = Math.log((await camera()).z / level) / 0.0018;
      await page.mouse.wheel(0, Math.max(-240, Math.min(240, step)));
      await page.waitForTimeout(350);
    }
    await settle();
    return (await camera()).z;
  };

  // The one rule: same thing for a conversation and for a tool, at any zoom.
  for (const level of [0.1, 0.3, 0.51, 0.8]) {
    for (const [id, from] of [
      ['demo-1-3', 0.5],
      ['tool', 0.5],
      ['demo-1-4', 0.02],
      ['tool', 0.02],
    ]) {
      const z = await zoomTo(level);
      const said = `${id} at ${level}, from ${from}`;
      const { x, y } = await camera();
      // From afar, clear of the name of the project.
      const [left, top] = await spot(id, 0.4, level < 0.2 && from === 0.5 ? 0.12 : from);
      await page.mouse.move(left, top);
      if (level > 0.2) assert.ok(await win(id).isVisible(), said);
      const before = await scrolled(id);
      // Not in use: the wheel zooms over it, and a click takes it in use without moving it.
      await page.mouse.down();
      await page.mouse.up();
      assert.deepEqual(await inUse(), [id], said);
      // The list of the Roadmap starts below its header.
      await page.mouse.move(...(await spot(id, 0.55, level < 0.2 && id !== 'tool' ? 0.14 : 0.45)));
      await page.mouse.wheel(0, before > 100 ? -150 : 150);
      await page.waitForTimeout(250);
      assert.notEqual(await scrolled(id), before, `scrolls ${said}`);
      const after = await camera();
      assert.ok(after.z === z, `never zooms ${said}`);
      if (level < 0.6) assert.ok(Math.hypot(after.x - x, after.y - y) < 2, `stays ${said}`);
      if (id !== 'tool') {
        await page.keyboard.type('Ok');
        assert.equal(await box(id).inputValue(), 'Ok', `types ${said}`);
        await box(id).fill('');
      }
    }
  }
  ok('One click takes any window in use, near or far, by its bar or not: it scrolls and types at once.');

  // The first click does nothing else; the next one is for what it holds.
  for (const level of [0.51, 0.8]) {
    await zoomTo(level);
    // A tab of the Roadmap that is not the open one.
    const state = () => win('tool').locator('.rm-tabs [aria-current="page"]').innerText();
    const tab = win('tool').locator('.rm-tabs [aria-current="false"]').nth(level < 0.6 ? 1 : 2);
    // Up close, the first click also brings the whole window in view.
    const press = async () => {
      const { x, y, width, height } = await tab.boundingBox();
      await page.mouse.click(x + width / 2, y + height / 2);
      await page.waitForTimeout(400);
    };
    const initial = await state();
    await press();
    assert.equal(await state(), initial, 'only taken in use');
    await press();
    assert.notEqual(await state(), initial, 'then answers at once');
  }
  ok('The first click only takes the window in use, the next one goes to what it holds.');

  // Beside the windows: none in use, and the wheel zooms everywhere again.
  let z = await zoomTo(0.51);
  await page.mouse.click(...(await spot('demo-1-3', 0.5, 0.5)));
  await page.mouse.move(...(await spot('demo-1-4', 0.5, 0.5)));
  await page.mouse.wheel(0, 100);
  await settle();
  assert.ok((await camera()).z < z, 'over another window');
  await page.mouse.move(...empty);
  await page.mouse.down();
  await page.mouse.move(empty[0] + 60, empty[1] - 30, { steps: 5 });
  await page.mouse.up();
  await settle();
  assert.deepEqual(await inUse(), ['demo-1-3'], 'moving the surface changes nothing');
  await page.mouse.click(...empty);
  assert.deepEqual(await inUse(), []);
  z = (await camera()).z;
  await page.mouse.move(...(await spot('demo-1-3', 0.5, 0.5)));
  await page.mouse.wheel(0, 100);
  await settle();
  assert.ok((await camera()).z < z);
  ok('Everywhere else the wheel zooms; a click beside the windows leaves the one in use.');

  // Partly hidden, it comes whole, just enough: the pointer is still over it.
  await zoomTo(0.8);
  await page.mouse.click(...(await spot('demo-1-3', 0.5, 0.5)));
  let hidden = await win('demo-1-3').boundingBox();
  await page.keyboard.press('Escape');
  for (let turn = 0; turn < 12 && hidden.x > surface.x - 200; turn++) {
    await page.keyboard.press('ArrowRight');
    await settle();
    hidden = await win('demo-1-3').boundingBox();
  }
  assert.ok(hidden.x < surface.x - 100 && hidden.x + hidden.width > surface.x + 100, JSON.stringify(hidden));
  await page.mouse.click(empty[0], surface.y + 8);
  const edge = [surface.x + 30, hidden.y + hidden.height / 2];
  await page.mouse.click(...edge);
  await settle();
  const whole = await win('demo-1-3').boundingBox();
  assert.ok(Math.abs(whole.x - surface.x - 12) < 2 && Math.abs(whole.y - hidden.y) < 14, JSON.stringify(whole));
  assert.ok(edge[0] > whole.x && edge[0] < whole.x + whole.width);
  ok('A window partly out of view comes back whole under the pointer.');

  // A drag moves the view, over a window too, by its bar or not. Only the one in use follows,
  // by its bar; in what it holds, the drag selects text.
  await zoomTo(0.51);
  const drag = async ([x, y], dx, dy) => {
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + dx, y + dy, { steps: 6 });
    await page.waitForTimeout(100);
    await page.mouse.up();
    await settle();
  };
  const layout = () =>
    page.evaluate(() => JSON.parse(localStorage.getItem('prime-studio.canvas')).items.map(({ id, x, y }) => [id, x, y]));
  const places = await layout();
  for (const used of [null, 'demo-1-3']) {
    if (used) await page.mouse.click(...(await spot(used, 0.5, 0.5)));
    for (const part of [0.5, 0.02]) {
      const [before, at] = [await camera(), await spot('demo-1-4', 0.5, part)];
      await drag(at, 40, 25);
      const { x, y, z } = await camera();
      assert.ok(Math.hypot(x - before.x - 40, y - before.y - 25) < 1 && z === before.z, `${used} ${part}`);
      assert.deepEqual(await inUse(), used ? [used] : []);
    }
  }
  assert.deepEqual(await layout(), places);
  await page.mouse.click(...(await spot('demo-1-4', 0.5, 0.5)));
  await settle();
  const still = await camera();
  const from = await win('demo-1-4').boundingBox();
  await drag(await spot('demo-1-4', 0.5, 0.02), 40, 25);
  const to = await win('demo-1-4').boundingBox();
  assert.ok(Math.hypot(to.x - from.x - 40, to.y - from.y - 25) < 2, JSON.stringify([from, to]));
  await drag(await line('demo-1-4'), 60, 0);
  assert.ok((await page.evaluate(() => getSelection().toString())).length > 3);
  assert.deepEqual(await camera(), still);
  ok('A drag moves the view, even over a window; the one in use follows by its bar, and its text is selected.');

  // A double-click opens, wherever it lands on a window that was not in use, or on its bar.
  for (const [id, part, pause] of [
    ['demo-1-3', 0.4, 40],
    ['tool', 0.5, 200],
    ['demo-1-4', 0.02, 40],
  ]) {
    const wide = await zoomTo(0.51);
    const [x, y] = await spot(id, 0.4, part);
    await page.mouse.click(x, y);
    await page.waitForTimeout(pause);
    await page.mouse.down({ clickCount: 2 });
    await page.mouse.up({ clickCount: 2 });
    await settle();
    const opened = await win(id).boundingBox();
    assert.ok((await camera()).z >= 0.99, id);
    assert.ok(Math.abs(opened.x + opened.width / 2 - surface.x - surface.width / 2) < 3, id);
    assert.deepEqual(await inUse(), [id]);
    assert.equal(await page.evaluate(() => getSelection().toString()), '');
    await page.click('#canvas-back');
    await settle();
    assert.ok(Math.abs((await camera()).z - wide) < 0.001, 'back to the wider view');
  }
  // In use, a double-click selects a word, as everywhere.
  await zoomTo(0.8);
  await page.mouse.click(...(await spot('demo-1-3', 0.5, 0.5)));
  await settle();
  const before = await camera();
  const [wordX, wordY] = await line('demo-1-3');
  await page.mouse.dblclick(wordX + 10, wordY);
  await settle();
  assert.deepEqual(await camera(), before);
  assert.ok((await page.evaluate(() => getSelection().toString())).length > 0);
  ok('A double-click opens a window at 100 %; in the one in use it selects a word.');

  // Tools draw their pictures behind: they take neither the text nor the camera.
  for (const [index, kind] of ['Roadmap', 'Session', 'Agents', 'Fichiers', 'Performance', 'Explorateur', 'Média'].entries()) {
    await page.click('#canvas-fit');
    await settle();
    await page.mouse.click(surface.x + 30 + index * 3, surface.y + surface.height - 30, { button: 'right' });
    await page.locator('.canvas-menu button', { hasText: kind }).click();
    await page.waitForTimeout(400);
  }
  assert.equal(await page.locator('.canvas-window').count(), 10);
  await page.reload();
  await page.locator('.session-row').first().waitFor();
  await page.locator('#session-list .session-row[data-session-id="demo-1-3"] .session-select').click();
  await settle();
  for (const id of ['demo-1-4', 'demo-1-3']) {
    await box(id).fill('');
    await page.locator(`#session-list .session-row[data-session-id="${id}"] .session-select`).click();
    await settle();
    await page.mouse.click(...(await spot(id, 0.5, 0.4)));
    await page.waitForTimeout(400);
    const before = await camera();
    const text = 'Un texte assez long pour laisser les miniatures se faire.';
    await page.keyboard.type(text, { delay: 70 });
    assert.equal(await box(id).inputValue(), text, 'every letter');
    assert.deepEqual(await camera(), before, 'no other window comes');
    await box(id).fill('');
  }
  ok('Typing is never interrupted by the tools around.');

  // One click after the other, before the camera is there: the last one wins.
  await page.addInitScript(() => {
    const saved = JSON.parse(localStorage.getItem('prime-studio.canvas'));
    if (!saved.items.some((item) => item.tool)) return;
    saved.items.forEach((item, index) => {
      const tied = item.type === 'conversation';
      const at = { x: tied ? index * 640 : (index % 4) * 640, y: tied ? 0 : 700 + Math.floor(index / 4) * 560 };
      Object.assign(item, at, { w: 600, h: 520 });
    });
    localStorage.setItem('prime-studio.canvas', JSON.stringify(saved));
  });
  await page.reload();
  await page.locator('.session-row').first().waitFor();
  await page.waitForTimeout(2500);
  await page.click('#canvas-fit');
  await settle();
  const all = await page.locator('.canvas-window').evaluateAll((nodes) => nodes.map((node) => node.dataset.item));
  const place = (id) =>
    page.evaluate((id) => {
      const node = document.querySelector(`[data-item="${id}"]`);
      const [box, view] = [node, document.querySelector('#canvas')].map((one) => one.getBoundingClientRect());
      for (const [x, y] of [
        [0.5, 0.5],
        [0.3, 0.3],
        [0.7, 0.3],
        [0.5, 0.75],
        [0.2, 0.6],
        [0.85, 0.6],
      ]) {
        const at = [box.x + box.width * x, box.y + box.height * y];
        const inside = at[0] > view.x + 20 && at[0] < view.right - 200 && at[1] > 70 && at[1] < view.bottom - 90;
        const hit = inside ? document.elementFromPoint(...at) : null;
        if (hit?.closest('.canvas-window') === node && !hit.closest('button, a, input, select, textarea, label'))
          return at;
      }
    }, id);
  // What was really under the pointer: the windows are moving.
  await page.evaluate(() =>
    window.addEventListener(
      'pointerdown',
      ({ target }) => (window.__pressed = target.closest?.('.canvas-window')?.dataset.item || ''),
      true,
    ),
  );
  let rounds = 0;
  for (let turn = 0; turn < 24; turn++) {
    await page.click('#canvas-fit');
    await settle();
    const order = [0, 1, 2].map((step) => all[(turn * 3 + step * 4 + 1) % all.length]);
    let last = null;
    for (const [step, id] of order.entries()) {
      const at = id !== last && (await place(id));
      if (!at) continue;
      await page.mouse.move(...at);
      await page.mouse.down();
      await page.waitForTimeout(30);
      // A quick click slips a little.
      await page.mouse.move(at[0] + 9, at[1] - 5);
      await page.waitForTimeout(30);
      await page.mouse.up();
      last = await page.evaluate(() => window.__pressed);
      if (step < 2) await page.waitForTimeout([40, 130, 230][turn % 3]);
    }
    if (!last) continue;
    rounds++;
    await page.waitForTimeout(1500);
    const [taken, owner, active] = await page.evaluate(() => [
      document.querySelector('.canvas-window.is-used')?.dataset.item,
      document.activeElement.closest('.canvas-window')?.dataset.item,
      document.querySelector('.canvas-window.is-active')?.dataset.item,
    ]);
    const said = JSON.stringify({ turn, order, last, taken, owner, active });
    assert.equal(taken, last, `in use: ${said}`);
    assert.equal(owner, last, `cursor: ${said}`);
    if (!last.startsWith('demo')) continue;
    assert.equal(active, last, `active: ${said}`);
    await page.keyboard.type('Ok');
    assert.equal(await box(last).inputValue(), 'Ok', `typed: ${said}`);
    await box(last).fill('');
  }
  assert.ok(rounds > 12, `${rounds} rounds`);
  ok('Clicking quickly from window to window, the last click always wins.');

  // Search in the conversation, with the other windows open around it.
  await page.click('#canvas-zoom');
  await page.locator('#session-list .session-row[data-session-id="demo-1-3"] .session-select').click();
  await page.waitForTimeout(1500);
  const search = win('demo-1-3').locator('.conversation-find input');
  for (const [name, leave] of [
    ['close', async () => {}],
    ['middle distance', () => page.click('#canvas-fit')],
    [
      'far away',
      async () => {
        await page.mouse.move(surface.x + 5, surface.y + 5);
        for (let step = 0; step < 6; step++) await page.mouse.wheel(0, 240);
      },
    ],
    [
      'out of view',
      async () => {
        for (let step = 0; step < 14; step++) await page.keyboard.press('ArrowRight');
      },
    ],
  ]) {
    await page.evaluate(() => document.querySelector('#canvas').focus());
    await leave();
    await settle();
    await page.keyboard.press('Control+f');
    await page.waitForTimeout(1200);
    assert.equal(await search.count(), 1, name);
    assert.ok(await search.evaluate((node) => node === document.activeElement), `${name}: ready to type`);
    const [bar, z] = [await search.boundingBox(), (await camera()).z];
    assert.ok(z >= 0.6 && bar.y > surface.y && bar.x + bar.width < surface.x + surface.width, name);
    await page.keyboard.type('point');
    await page.waitForFunction(() =>
      /1\/\d/.test(document.querySelector('.conversation-find output')?.textContent || ''),
    );
    await page.keyboard.press('Escape');
    assert.equal(await search.count(), 0);
  }
  ok('Control and F searches the active conversation, wherever the camera is.');
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  await sandbox.close();
  await rm(root, { recursive: true, force: true, maxRetries: 5 });
}
