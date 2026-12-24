// Virtual joystick of the canvas: Control held, the pointer drives the camera.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { launchStudioBrowser } from './fixtures/browser.mjs';
import { createCanvasSandbox } from './canvas-sandbox.mjs';
import { joystickSpeed } from '../public/canvas-joystick.js';

assert.deepEqual(joystickSpeed(6, 8), { x: 0, y: 0 }, 'dead zone');
const near = joystickSpeed(110, 0).x;
assert.ok(Math.abs(joystickSpeed(210, 0).x - 2 * near) < 1e-9, 'speed follows the distance');
const diagonal = joystickSpeed(-60, 80);
assert.ok(diagonal.x < 0 && Math.abs(diagonal.x / diagonal.y + 0.75) < 1e-9, 'any direction');

const root = await mkdtemp(join(tmpdir(), 'prime-joystick-'));
const sandbox = await createCanvasSandbox({ root });
const browser = await launchStudioBrowser();
const errors = [];
const ok = (message) => console.log(`ok - ${message}`);
try {
  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, locale: 'fr-FR' });
  page.on('pageerror', (error) => errors.push(String(error.stack || error)));
  await page.goto(sandbox.url);
  await page.locator('.session-row .session-select').first().click();
  await page.locator('.composer-form:visible').first().waitFor();
  await page.locator('#toggle-canvas').click();
  await page.waitForTimeout(700);
  const camera = () =>
    page.evaluate(() => {
      const matrix = new DOMMatrix(getComputedStyle(document.querySelector('.canvas-world')).transform);
      return { x: matrix.e, y: matrix.f, z: matrix.a };
    });
  const knob = page.locator('.canvas-joystick > i:visible');
  const surface = await page.locator('#canvas').boundingBox();
  const middle = { x: surface.x + surface.width / 2, y: surface.y + surface.height / 2 };
  const home = async () => {
    await page.mouse.move(middle.x, middle.y);
    await page.waitForTimeout(250);
  };
  const interrupt = async () => {
    await page.evaluate(() => window.dispatchEvent(new Event('blur')));
    assert.equal(await knob.count(), 0);
    await page.keyboard.up('Control');
  };
  // Travel over the same time, once the pointer has stopped and the view stepped back.
  const travel = async (dx, dy) => {
    await home();
    await page.keyboard.down('Control');
    await page.waitForTimeout(200);
    await page.mouse.move(middle.x + dx, middle.y + dy, { steps: 4 });
    await page.waitForTimeout(900);
    const from = await camera();
    const start = Date.now();
    await page.waitForTimeout(400);
    const to = await camera();
    const seconds = (Date.now() - start) / 1000;
    await page.screenshot({ path: resolve('.local/canvas-ui/joystick.png') });
    await interrupt();
    await page.waitForTimeout(500);
    return { x: (to.x - from.x) / seconds, y: (to.y - from.y) / seconds, z: to.z - from.z };
  };

  const close = (await camera()).z;
  assert.ok(close > 0.5);
  const slow = await travel(110, 0);
  assert.ok(Math.abs((await camera()).z - close) < 0.001, 'interrupted, the zoom comes back');
  const fast = await travel(310, 0);
  assert.ok(slow.x < -250 && Math.abs(slow.y) < 5 && Math.abs(slow.z) < 0.001, JSON.stringify(slow));
  assert.ok(fast.x / slow.x > 2.2 && fast.x / slow.x < 3.8, JSON.stringify({ slow, fast }));
  const up = await travel(-120, -160);
  assert.ok(up.x > 0 && up.y > 0 && Math.abs(up.x / up.y - 0.75) < 0.1, JSON.stringify(up));
  ok('The camera follows the pointer, faster when it is further.');

  await page.waitForTimeout(500);
  let rest = await camera();
  await page.mouse.move(middle.x + 200, middle.y + 100, { steps: 5 });
  await page.waitForTimeout(200);
  assert.deepEqual(await camera(), rest);
  ok('It stops when interrupted, without opening anything.');

  // Let go at any zoom: the ring aims, wherever the pointer is.
  const steer = async (from, to) => {
    await page.mouse.move(from.x, from.y);
    await page.waitForTimeout(250);
    await page.keyboard.down('Control');
    await page.waitForTimeout(200);
    await page.mouse.move(to.x, to.y, { steps: 4 });
    await knob.waitFor();
    await page.keyboard.up('Control');
    await page.waitForTimeout(900);
  };
  for (const id of ['demo-1-2', 'demo-1-4']) {
    await page.locator(`.session-row[data-session-id="${id}"] .session-select`).click();
    await page.waitForTimeout(900);
  }
  for (const zoom of [0.5, 0.15]) {
    await page.click('#canvas-fit');
    await page.waitForTimeout(700);
    await page.mouse.move(surface.x + 40, surface.y + surface.height - 40);
    while ((await camera()).z > zoom) {
      await page.mouse.wheel(0, 240);
      await page.waitForTimeout(250);
    }
    await page.waitForTimeout(500);
    const before = await camera();
    const target = page.locator('.canvas-window').first();
    const box = await target.boundingBox();
    // The ring stays over the same point: the view steps back around it.
    const inside = { x: box.x + 16, y: box.y + box.height / 2 };
    const outside = { x: box.x - 16, y: inside.y };
    if (zoom === 0.5) {
      await steer(outside, { x: outside.x + 24, y: outside.y });
      assert.ok(Math.abs((await camera()).z - before.z) < 0.001, 'the pointer alone opens nothing');
      await page.mouse.move(inside.x, inside.y);
    }
    await steer(inside, { x: inside.x - 24, y: inside.y });
    const opened = await camera();
    const shown = await target.boundingBox();
    assert.equal(opened.z, 1);
    assert.ok(Math.abs(shown.x + shown.width / 2 - middle.x) < 3, JSON.stringify(shown));
    assert.ok(await target.evaluate((node) => node.classList.contains('is-active')));
    assert.ok(await target.locator('.composer-form textarea').evaluate((node) => node === document.activeElement));
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(700);
    assert.ok(Math.abs((await camera()).z - before.z) < 0.01, 'Escape goes back to the wider view');
  }
  await page.mouse.move(middle.x, surface.y + surface.height - 120);
  const wide = await camera();
  await steer({ x: middle.x, y: surface.y + surface.height - 60 }, { x: middle.x, y: surface.y + surface.height - 20 });
  assert.ok(Math.abs((await camera()).z - wide.z) < 0.001);
  ok('Let go with the ring over a conversation, it opens it as a double-click would; elsewhere the zoom comes back.');
  await page.keyboard.press('0');
  await page.waitForTimeout(600);

  await home();
  rest = await camera();
  await page.keyboard.down('Control');
  await page.waitForTimeout(200);
  await page.keyboard.press('c');
  await page.mouse.move(middle.x + 200, middle.y, { steps: 5 });
  await page.waitForTimeout(200);
  assert.deepEqual(await camera(), rest);
  assert.equal(await knob.count(), 0);
  await page.keyboard.up('Control');
  ok('A shortcut never moves the surface.');

  await home();
  await page.keyboard.down('Control');
  await page.waitForTimeout(200);
  await page.mouse.move(middle.x + 150, middle.y, { steps: 4 });
  await knob.waitFor();
  await page.waitForTimeout(900);
  assert.ok(Math.abs((await camera()).z - 0.4) < 0.005, 'far enough to see where to go');
  await page.mouse.wheel(0, 240);
  await page.waitForTimeout(400);
  const zoomed = await camera();
  assert.ok(zoomed.z < 0.32);
  assert.equal(await knob.count(), 1);
  await page.waitForTimeout(200);
  assert.ok((await camera()).x < zoomed.x - 60, 'still travelling');
  // Back on the ring, nothing travels: what it aims at stays under it.
  await page.mouse.move(middle.x + 4, middle.y, { steps: 4 });
  await page.waitForTimeout(100);
  const aimed = async () => {
    const { x, y, z } = await camera();
    return { x: (middle.x - surface.x - x) / z, y: (middle.y - surface.y - y) / z, z };
  };
  const target = await aimed();
  await page.mouse.wheel(0, -240);
  await page.waitForTimeout(400);
  const closer = await aimed();
  assert.ok(closer.z > target.z * 1.2);
  assert.ok(Math.hypot(closer.x - target.x, closer.y - target.y) < 3, JSON.stringify({ target, closer }));
  // Over the sidebar too: the page itself never zooms.
  await page.mouse.move(100, middle.y, { steps: 4 });
  await page.mouse.wheel(0, 240);
  await page.waitForTimeout(400);
  assert.ok((await camera()).z < closer.z * 0.8);
  assert.equal(await page.evaluate(() => window.devicePixelRatio), 1);
  const chosen = await camera();
  await interrupt();
  await page.waitForTimeout(500);
  assert.equal((await camera()).z, chosen.z, 'a zoom chosen on the way is kept');
  ok('The wheel zooms around the ring without leaving the joystick, even beside the surface.');

  await page.mouse.move(100, 500);
  await page.keyboard.down('Control');
  await page.waitForTimeout(200);
  await page.mouse.move(700, 500, { steps: 5 });
  assert.equal(await knob.count(), 0);
  await page.keyboard.up('Control');
  await page.locator('#toggle-canvas').click();
  await page.waitForTimeout(400);
  await page.mouse.move(700, 500);
  await page.keyboard.down('Control');
  await page.waitForTimeout(200);
  await page.mouse.move(900, 500, { steps: 5 });
  assert.equal(await knob.count(), 0);
  await page.keyboard.up('Control');
  ok('Pressed over the sidebar or in Windows mode, it stays away.');
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  await sandbox.close();
  await rm(root, { recursive: true, force: true, maxRetries: 5 });
}
