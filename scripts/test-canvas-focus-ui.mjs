// Which window of the canvas is in use: a click centres another conversation, and
// the wheel scrolls that window only, zooming everywhere else.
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
  const offset = async (id) => {
    const box = await win(id).boundingBox();
    return Math.hypot(
      box.x + box.width / 2 - surface.x - surface.width / 2,
      box.y + box.height / 2 - surface.y - surface.height / 2,
    );
  };
  const spot = async (id, dx, dy) => {
    const box = await win(id).boundingBox();
    return [Math.max(box.x, surface.x) + dx, box.y + dy];
  };
  // Both at once, real, at a zoom where one is not centred.
  await page.click('#canvas-fit');
  await win('demo-1-3').and(page.locator('[data-live]')).waitFor();
  await win('demo-1-4').and(page.locator('[data-live]')).waitFor();
  await settle();
  const wider = async () => {
    await page.click('#canvas-fit');
    await settle();
    await page.mouse.move(surface.x + surface.width / 2, surface.y + surface.height - 20);
    await page.mouse.wheel(0, 120);
    await settle();
  };
  await wider();
  const { z } = await camera();
  assert.ok(z > 0.7 && z < 0.9, String(z));

  await page.evaluate(() => {
    const world = document.querySelector('.canvas-world');
    addEventListener('click', () => (window.__clicked = performance.now()), true);
    new MutationObserver(() => (window.__moved ??= performance.now())).observe(world, {
      attributeFilter: ['style'],
    });
  });
  await page.mouse.click(...(await spot('demo-1-4', 200, 12)));
  await settle();
  const wait = await page.evaluate(() => window.__moved - window.__clicked);
  assert.ok(wait < 60, `moves after ${wait} ms`);
  assert.ok((await offset('demo-1-4')) < 3 && (await camera()).z === z, 'by its header');
  await page.mouse.click(...(await spot('demo-1-3', 60, 760 * z)));
  await page.keyboard.type('Bonjour');
  await settle();
  assert.ok((await offset('demo-1-3')) < 3 && (await camera()).z === z, 'by its message box');
  assert.ok(await win('demo-1-3').evaluate((node) => node.classList.contains('is-active')));
  ok('One click on another conversation centres it, at the same zoom.');

  // Ready to type, whatever was clicked but a control: header, messages, active or not.
  const box = (id) => win(id).locator('.composer-form textarea');
  for (const [id, y] of [
    ['demo-1-4', 12],
    ['demo-1-3', 330],
    ['demo-1-3', 12],
    ['demo-1-3', 330],
  ]) {
    await box(id).fill('');
    await page.evaluate(() => document.activeElement.blur());
    await page.mouse.click(...(await spot(id, 250, y * z)));
    await page.keyboard.type('Ok');
    await settle();
    assert.equal(await box(id).inputValue(), 'Ok', `${id} at ${y}`);
    await box(id).fill('');
  }
  // Also from further away, where the windows are pictures; the wheel still zooms there.
  await page.mouse.move(surface.x + surface.width / 2, surface.y + surface.height - 20);
  await page.mouse.wheel(0, 240);
  await settle();
  const small = (await camera()).z;
  assert.ok(small > 0.4 && small < 0.55, String(small));
  for (const id of ['demo-1-4', 'demo-1-3', 'demo-1-3']) {
    await page.mouse.click(...(await spot(id, 200, 200)));
    await page.waitForTimeout(120);
    await page.keyboard.type('Ok');
    assert.equal(await box(id).inputValue(), 'Ok', `${id} from afar`);
    await settle();
    await box(id).fill('');
    assert.equal((await camera()).z, small);
  }
  // All the way out, under the names of the projects, and back.
  await page.mouse.move(surface.x + surface.width / 2, surface.y + surface.height - 20);
  await page.keyboard.type('Avant ');
  for (const [delta, level] of [
    [240, 'far'],
    [-240, 'near'],
  ]) {
    for (let step = 0; step < 6; step++) {
      await page.mouse.wheel(0, delta);
      await page.waitForTimeout(150);
    }
    await settle();
    assert.equal((await page.locator('.canvas-world').getAttribute('data-level')) === 'far', level === 'far');
    await page.keyboard.type(level === 'far' ? 'de loin ' : 'puis de près');
  }
  assert.equal(await box('demo-1-3').inputValue(), 'Avant de loin puis de près');
  await box('demo-1-3').fill('');
  await wider();
  await page.mouse.move(surface.x + surface.width / 2, surface.y + surface.height - 20);
  await page.mouse.wheel(0, 240);
  await settle();
  await page.mouse.move(...(await spot('demo-1-3', 200, 200)));
  await page.mouse.wheel(0, 60);
  await settle();
  assert.ok((await camera()).z < small);
  await wider();
  await page.mouse.click(...(await spot('demo-1-3', 200, 12)));
  await settle();
  // Slipping into a field while the button is down: the browser sends no click then.
  const field = await box('demo-1-4').boundingBox();
  await page.mouse.move(field.x - 7, field.y + 12);
  await page.mouse.down();
  await page.waitForTimeout(30);
  await page.mouse.move(field.x + 6, field.y + 12);
  await page.mouse.up();
  await settle();
  assert.ok((await offset('demo-1-4')) < 3, 'slipped into its field');
  await page.mouse.click(...(await spot('demo-1-3', 200, 12)));
  await settle();
  ok('A click in a conversation is enough to type in it, near or far.');

  let before = await camera();
  await page.mouse.click(...(await spot('demo-1-3', 200, 12)));
  await settle();
  assert.deepEqual(await camera(), before, 'already active');
  const text = await win('demo-1-4').locator('.message-body p').last().boundingBox();
  await page.mouse.move(text.x + 5, text.y + 8);
  await page.mouse.down();
  await page.mouse.move(text.x + 120, text.y + 8, { steps: 6 });
  await page.mouse.up();
  await settle();
  assert.deepEqual(await camera(), before, 'a selection');
  assert.ok((await page.evaluate(() => getSelection().toString())).length > 3);
  ok('The active one stays where it is, and so does the surface during a text selection.');

  await page.mouse.dblclick(...(await spot('demo-1-3', 200, 12)));
  await settle();
  assert.ok((await camera()).z >= 0.99 && (await offset('demo-1-3')) < 3);
  await wider();
  // From inside another conversation too, the second press landing on what came under.
  for (const pause of [40, 350]) {
    await wider();
    before = await camera();
    const [x, y] = await spot('demo-1-4', 300, 300);
    await page.mouse.click(x, y);
    await page.waitForTimeout(pause);
    await page.mouse.down({ clickCount: 2 });
    await page.mouse.up({ clickCount: 2 });
    await settle();
    assert.ok((await camera()).z >= 0.99 && (await offset('demo-1-4')) < 3, `second press after ${pause} ms`);
    assert.ok(await win('demo-1-4').evaluate((node) => node.classList.contains('is-active')));
    assert.equal(await page.evaluate(() => getSelection().toString()), '');
    await page.click('#canvas-back');
    await settle();
    assert.ok(Math.abs((await camera()).z - before.z) < 0.001, 'back to the wider view');
    await page.mouse.click(...(await spot('demo-1-3', 200, 12)));
    await settle();
  }
  // In the active one, a double-click selects a word, as everywhere.
  before = await camera();
  const word = await win('demo-1-3').locator('.message-body p').last().boundingBox();
  await page.mouse.dblclick(word.x + 20, word.y + 8);
  await settle();
  assert.deepEqual(await camera(), before);
  assert.ok((await page.evaluate(() => getSelection().toString())).length > 0);
  await wider();
  ok('A double-click goes to 100 %, by the header or from inside another conversation.');

  // demo-1-3 is active: it scrolls, its neighbour does not.
  before = await camera();
  const scrolled = (id) =>
    win(id).evaluate((node) => {
      const [scroller] = [...node.querySelectorAll('.conversation-scroll')].filter((one) => one.clientHeight);
      return scroller.scrollTop;
    });
  const top = await scrolled('demo-1-3');
  await page.mouse.move(...(await spot('demo-1-3', 200, 300)));
  await page.mouse.wheel(0, -200);
  await settle();
  assert.ok((await scrolled('demo-1-3')) < top);
  assert.deepEqual(await camera(), before);
  await page.mouse.move(...(await spot('demo-1-4', 200, 300)));
  await page.mouse.wheel(0, 200);
  await settle();
  assert.ok((await camera()).z < before.z * 0.9, 'zoom over the neighbour');
  ok('The wheel scrolls the active conversation and zooms over another one.');

  // A tool: the wheel zooms until it is clicked.
  await wider();
  const corner = [surface.x + 30, surface.y + surface.height - 50];
  await page.mouse.click(...corner, { button: 'right' });
  await page.locator('.canvas-menu button', { hasText: 'Préférences' }).click();
  await settle();
  await page.mouse.dblclick(corner[0] + 120, corner[1] + 12);
  await page.waitForTimeout(1500);
  const tool = page.locator('.canvas-window:has([data-dock-type="preferences"])');
  const center = async () => {
    const box = await tool.boundingBox();
    return [box.x + box.width / 2, box.y + box.height / 2];
  };
  await page.mouse.click(...corner);
  await settle();
  before = await camera();
  await page.mouse.move(...(await center()));
  await page.mouse.wheel(0, 100);
  await settle();
  const smaller = await camera();
  assert.ok(smaller.z < before.z, 'a tool nobody clicked');
  await page.keyboard.press('ArrowRight');
  await settle();
  await page.mouse.click(...(await center()));
  await settle();
  const [x, y] = await center();
  const middle = [surface.x + surface.width / 2, surface.y + surface.height / 2];
  assert.ok(Math.hypot(x - middle[0], y - middle[1]) < 3 && (await camera()).z === smaller.z, 'centred too');
  before = await camera();
  await page.mouse.wheel(0, 100);
  await settle();
  assert.deepEqual(await camera(), before, 'a tool in use');
  await page.mouse.click(x + 5, y + 5);
  await settle();
  assert.deepEqual(await camera(), before, 'already in use');
  ok('A tool is centred by a click like a conversation, and scrolls from then on.');

  // Tools draw their pictures behind: they take neither the text nor the camera.
  for (const [index, kind] of ['Roadmap', 'Session', 'Agents', 'Fichiers', 'Performance', 'Explorateur', 'Média'].entries()) {
    await page.click('#canvas-fit');
    await settle();
    await page.mouse.click(corner[0] + index * 3, corner[1] + 20, { button: 'right' });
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
    await page.mouse.click(middle[0], middle[1] - 60);
    await page.waitForTimeout(400);
    before = await camera();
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
    const [at, owner, active] = await page.evaluate((id) => {
      const [box, view] = [document.querySelector(`[data-item="${id}"]`), document.querySelector('#canvas')].map(
        (one) => one.getBoundingClientRect(),
      );
      return [
        [box.x + box.width / 2 - view.x - view.width / 2, box.y + box.height / 2 - view.y - view.height / 2],
        document.activeElement.closest('.canvas-window')?.dataset.item,
        document.querySelector('.canvas-window.is-active')?.dataset.item,
      ];
    }, last);
    const said = JSON.stringify({ turn, order, last, at, owner, active });
    assert.equal(owner, last, `cursor: ${said}`);
    assert.ok(Math.hypot(...at) < 3, `centred: ${said}`);
    if (!last.startsWith('demo')) continue;
    assert.equal(active, last, `active: ${said}`);
    await page.keyboard.type('Ok');
    assert.equal(await box(last).inputValue(), 'Ok', `typed: ${said}`);
    await box(last).fill('');
  }
  assert.ok(rounds > 12, `${rounds} rounds`);
  ok('Clicking quickly from window to window, the last click always wins.');

  // Search in the conversation, with Preferences and the others open around it.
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
