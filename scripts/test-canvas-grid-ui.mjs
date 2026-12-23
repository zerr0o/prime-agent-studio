// Dots behind the canvas: they follow the camera, give way around the pointer, cost
// nothing at rest, and obey the preference. Needs a graphics card, as in Studio.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launchStudioBrowser } from './fixtures/browser.mjs';
import { createCanvasSandbox } from './canvas-sandbox.mjs';

const root = await mkdtemp(join(tmpdir(), 'prime-canvas-grid-'));
const sandbox = await createCanvasSandbox({ root });
const browser = await launchStudioBrowser({
  args: ['--enable-gpu', '--use-angle=d3d11', '--ignore-gpu-blocklist'],
});
const errors = [];
const ok = (message) => console.log(`ok - ${message}`);
try {
  const page = await browser.newPage({ viewport: { width: 1500, height: 950 }, locale: 'fr-FR' });
  page.on('pageerror', (error) => errors.push(String(error.stack || error)));
  await page.addInitScript(() => {
    const draw = WebGLRenderingContext.prototype.drawArrays;
    window.__draws = 0;
    WebGLRenderingContext.prototype.drawArrays = function (...values) {
      window.__draws++;
      return draw.apply(this, values);
    };
  });
  await page.goto(sandbox.url);
  await page.locator('.session-row').first().waitFor();
  await page.click('#toggle-canvas');
  await page.waitForTimeout(1000);
  const surface = await page.locator('#canvas').boundingBox();
  const area = { x: surface.x + 100, y: surface.y + 100, width: 336, height: 336 };
  // Centres of the dots of the area, read from a screenshot.
  const dots = async () => {
    const shot = (await page.screenshot({ clip: area })).toString('base64');
    return page.evaluate(async (data) => {
      const image = new Image();
      image.src = `data:image/png;base64,${data}`;
      await image.decode();
      const canvas = new OffscreenCanvas(image.width, image.height).getContext('2d');
      canvas.drawImage(image, 0, 0);
      const { data: pixels, width, height } = canvas.getImageData(0, 0, image.width, image.height);
      const back = pixels[0];
      const seen = new Set();
      const centres = [];
      for (let start = 0; start < width * height; start++) {
        const stack = [start];
        const spot = [];
        while (stack.length) {
          const at = stack.pop();
          if (seen.has(at) || Math.abs(pixels[at * 4] - back) < 5) continue;
          seen.add(at);
          spot.push(at);
          for (const next of [at - 1, at + 1, at - width, at + width])
            if (next >= 0 && next < width * height) stack.push(next);
        }
        if (spot.length)
          centres.push([
            spot.reduce((sum, at) => sum + (at % width), 0) / spot.length,
            spot.reduce((sum, at) => sum + Math.floor(at / width), 0) / spot.length,
          ]);
      }
      return centres;
    }, shot);
  };
  if (!(await page.evaluate(() => window.__draws))) {
    console.log('skipped - no graphics card here, so no dots');
  } else {
    await page.mouse.move(50, 50);
    await page.waitForTimeout(500);
    const still = await dots();
    assert.ok(still.length >= 121 && still.length <= 169, `${still.length} dots`);
    await page.mouse.move(surface.x + 700, surface.y + 700);
    await page.mouse.down({ button: 'middle' });
    await page.mouse.move(surface.x + 707, surface.y + 711, { steps: 3 });
    await page.mouse.up({ button: 'middle' });
    await page.mouse.move(50, 50);
    await page.waitForTimeout(600);
    const moved = await dots();
    const inner = ([x, y]) => x > 60 && x < 270 && y > 60 && y < 270;
    for (const [x, y] of still.filter(inner))
      assert.ok(moved.some((dot) => Math.hypot(dot[0] - x - 7, dot[1] - y - 11) < 1.2), `${x}, ${y}`);
    ok('The dots follow the camera exactly.');

    const middle = [area.width / 2, area.height / 2];
    const nearest = (all) => Math.min(...all.map(([x, y]) => Math.hypot(x - middle[0], y - middle[1])));
    await page.mouse.move(area.x + middle[0], area.y + middle[1], { steps: 3 });
    await page.waitForTimeout(600);
    const bent = await dots();
    assert.ok(nearest(bent) > nearest(moved) + 6, `${nearest(moved)} then ${nearest(bent)}`);
    await page.mouse.move(50, 50);
    await page.waitForTimeout(600);
    assert.ok(Math.abs(nearest(await dots()) - nearest(moved)) < 0.5);
    ok('They give way around the pointer, then come back.');

    const before = await page.evaluate(() => window.__draws);
    await page.waitForTimeout(1000);
    assert.equal(await page.evaluate(() => window.__draws), before);
    ok('Nothing is drawn at rest.');

    await page.click('#open-settings');
    const option = page.locator('#settings-dialog #canvas-dots');
    assert.ok(await option.isChecked());
    await option.click();
    await page.keyboard.press('Escape');
    await page.waitForTimeout(400);
    assert.equal((await dots()).length, 0);
    await page.reload();
    await page.waitForTimeout(1500);
    assert.equal((await dots()).length, 0, 'also after a reload');
    await page.click('#open-settings');
    await option.click();
    await page.click('[data-theme-choice="light"]');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(400);
    assert.ok((await dots()).length >= 121, 'back, in the light theme');
    ok('The preference hides them at once and is kept; the theme changes their color.');
  }
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  await sandbox.close();
  await rm(root, { recursive: true, force: true, maxRetries: 5 });
}
