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
  const knob = page.locator('.canvas-joystick > i');
  const surface = await page.locator('#canvas').boundingBox();
  const middle = { x: surface.x + surface.width / 2, y: surface.y + surface.height / 2 };
  const home = async () => {
    await page.mouse.move(middle.x, middle.y);
    await page.waitForTimeout(250);
  };
  // Travel over the same time, once the pointer has stopped.
  const travel = async (dx, dy) => {
    await home();
    await page.keyboard.down('Control');
    await page.waitForTimeout(200);
    await page.mouse.move(middle.x + dx, middle.y + dy, { steps: 4 });
    const from = await camera();
    const start = Date.now();
    await page.waitForTimeout(400);
    const to = await camera();
    const seconds = (Date.now() - start) / 1000;
    await page.screenshot({ path: resolve('.local/canvas-ui/joystick.png') });
    await page.keyboard.up('Control');
    assert.equal(await knob.count(), 0);
    return { x: (to.x - from.x) / seconds, y: (to.y - from.y) / seconds, z: to.z - from.z };
  };

  const slow = await travel(110, 0);
  const fast = await travel(310, 0);
  assert.ok(slow.x < -250 && Math.abs(slow.y) < 5 && slow.z === 0, JSON.stringify(slow));
  assert.ok(fast.x / slow.x > 2.2 && fast.x / slow.x < 3.8, JSON.stringify({ slow, fast }));
  const up = await travel(-120, -160);
  assert.ok(up.x > 0 && up.y > 0 && Math.abs(up.x / up.y - 0.75) < 0.1, JSON.stringify(up));
  ok('The camera follows the pointer, faster when it is further.');

  await page.waitForTimeout(500);
  const rest = await camera();
  await page.mouse.move(middle.x + 200, middle.y + 100, { steps: 5 });
  await page.waitForTimeout(200);
  assert.deepEqual(await camera(), rest);
  ok('It stops with the key.');

  await home();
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
  await page.mouse.wheel(0, 240);
  await page.waitForTimeout(500);
  const zoomed = await camera();
  assert.ok(zoomed.z < rest.z * 0.8);
  assert.equal(await knob.count(), 0);
  await page.waitForTimeout(300);
  assert.deepEqual(await camera(), zoomed);
  await page.mouse.move(middle.x + 300, middle.y, { steps: 4 });
  await knob.waitFor();
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  assert.equal(await knob.count(), 0);
  await page.keyboard.up('Control');
  ok('Control and wheel still zooms, the joystick starts again from there, and leaving the window stops it.');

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
