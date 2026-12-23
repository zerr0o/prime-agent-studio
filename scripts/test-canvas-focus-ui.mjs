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
  await page.locator('.session-row[data-session-id="demo-1-3"] .session-select').click();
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
  ok('A click in a conversation is enough to type in it.');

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
  await page.mouse.click(...(await center()));
  await page.waitForTimeout(1200);
  before = await camera();
  await page.mouse.wheel(0, 100);
  await settle();
  assert.deepEqual(await camera(), before, 'a tool in use');
  ok('A tool scrolls once it was clicked, and is never centred by itself.');
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  await sandbox.close();
  await rm(root, { recursive: true, force: true, maxRetries: 5 });
}
