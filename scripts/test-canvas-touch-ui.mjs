// The canvas under fingers, on a phone and on a tablet: one finger moves the view, two zoom,
// a tap takes a window in use at a size that can be read, a long press takes it in hand.
import assert from 'node:assert/strict';
import { mkdtemp, rm, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { launchStudioBrowser } from './fixtures/browser.mjs';
import { createCanvasSandbox } from './canvas-sandbox.mjs';

const root = await mkdtemp(join(tmpdir(), 'prime-canvas-touch-'));
const captures = resolve('.local/canvas-ui');
await mkdir(captures, { recursive: true });
const sandbox = await createCanvasSandbox({ root });
const browser = await launchStudioBrowser();
const errors = [];
const { cwd } = sandbox.projects[1];
const talk = (n) => ({
  ...{ id: `demo-1-${n}`, type: 'conversation', cwd, sessionId: `demo-1-${n}` },
  ...{ x: (n % 4) * 892, y: Math.floor(n / 4) * 1078, w: 864, h: 1050 },
});
const files = { id: 'files', type: 'tool', tool: 'tool:files:m0', cwd: '', x: -700, y: 0, w: 560, h: 740 };
const saved = { version: 1, open: false, projects: [{ cwd, x: 0, y: 0 }], items: [...[...Array(11).keys()].map(talk), files] };
const tools = { version: 1, entries: [{ id: files.tool, locked: false, target: null }] };
try {
  for (const [device, width, height] of [
    ['phone', 390, 844],
    ['tablet', 820, 1180],
  ]) {
    const ok = (message) => console.log(`ok - ${device}: ${message}`);
    const phone = device === 'phone';
    const context = await browser.newContext({
      ...{ viewport: { width, height }, deviceScaleFactor: 2, hasTouch: true, isMobile: true, locale: 'fr-FR' },
    });
    const page = await context.newPage();
    page.on('pageerror', (error) => errors.push(String(error.stack || error)));
    await page.addInitScript(
      ([canvas, entries]) => {
        if (localStorage.getItem('prime-studio.canvas')) return;
        localStorage.setItem('prime-studio.canvas', canvas);
        localStorage.setItem('prime-studio.docking.tools', entries);
      },
      [JSON.stringify(saved), JSON.stringify(tools)],
    );
    await page.goto(sandbox.url);
    const cdp = await context.newCDPSession(page);
    const settle = () => page.waitForTimeout(900);
    const win = (id) => page.locator(`.canvas-window[data-item="${id}"]`);
    const camera = () =>
      page.evaluate(() => {
        const { a, e, f } = new DOMMatrix(getComputedStyle(document.querySelector('.canvas-world')).transform);
        return { x: e, y: f, z: a };
      });
    const inUse = () => page.locator('.is-used').evaluateAll((nodes) => nodes.map((node) => node.dataset.item));
    // Pixels on screen for one of the content: 1 when it is at its real size.
    const scale = (id) =>
      win(id)
        .locator('.canvas-window-live > *')
        .evaluate((node) => node.getBoundingClientRect().width / node.offsetWidth);
    const touch = (type, points) =>
      cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points.map(([x, y], id) => ({ x, y, id })) });
    const tap = async (point) => {
      await touch('touchStart', [point]);
      await page.waitForTimeout(40);
      await touch('touchEnd', []);
    };
    const drag = async ([x, y], dx, dy, { hold = 0, pause = 16, still = 0 } = {}) => {
      await touch('touchStart', [[x, y]]);
      await page.waitForTimeout(hold);
      for (let step = 1; step <= 10; step++) {
        await touch('touchMove', [[x + (dx * step) / 10, y + (dy * step) / 10]]);
        await page.waitForTimeout(pause);
      }
      await page.waitForTimeout(still);
      await touch('touchEnd', []);
    };
    const spot = async (id, dx, dy) => {
      const box = await win(id).boundingBox();
      return [box.x + box.width * dx, box.y + box.height * dy];
    };
    const fit = async () => {
      await page.locator('#canvas-fit').tap();
      await settle();
    };

    await page.locator('#toggle-canvas').waitFor();
    await page.locator('#toggle-canvas').tap();
    await page.locator('.canvas-window[data-live]').first().waitFor();
    await page.waitForTimeout(2500);
    await fit();
    assert.equal(await page.locator('.canvas-window[data-live]:not(.is-tool)').count(), 8);
    assert.equal(await page.locator('.canvas-window .message').count() > 0, true);
    if (phone) {
      await page.locator('#toggle-sidebar').tap();
      await page.locator('.sidebar.mobile-open').waitFor();
      await page.locator('.mobile-backdrop').tap({ position: { x: width - 10, y: 400 } });
      await page.waitForTimeout(400);
    }
    ok('the canvas opens there too, with a few real conversations and pictures of the others.');

    const wide = await camera();
    await tap(await spot('demo-1-8', 0.5, 0.2));
    await settle();
    assert.deepEqual(await inUse(), ['demo-1-8']);
    assert.ok(Math.abs((await scale('demo-1-8')) - 1) < 0.02, `real size, ${await scale('demo-1-8')}`);
    let box = await win('demo-1-8').boundingBox();
    const surface = await page.locator('#canvas').boundingBox();
    assert.ok(box.x >= surface.x && box.x + box.width <= surface.x + surface.width + 1, JSON.stringify(box));
    assert.ok(await page.evaluate(() => !document.activeElement.matches('textarea, input')), 'no keyboard');
    await page.screenshot({ path: join(captures, `${device}.png`) });
    ok('a tap takes a window in use and brings it at a size that can be read, without the keyboard.');

    const scroller = win('demo-1-8').locator('.conversation-scroll:visible').last();
    const before = [await scroller.evaluate((node) => node.scrollTop), await camera()];
    await drag([box.x + box.width / 2, box.y + box.height * 0.35], 0, 90);
    await settle();
    assert.ok((await scroller.evaluate((node) => node.scrollTop)) < before[0] - 40);
    assert.deepEqual(await camera(), before[1]);
    ok('one finger scrolls what the window in use holds, not the view.');

    await page.locator('#canvas-back').tap();
    await settle();
    assert.ok(Math.abs((await camera()).z - wide.z) < 0.002);
    let from = await camera();
    const home = await win('demo-1-1').getAttribute('style');
    await drag(await spot('demo-1-1', 0.5, 0.2), 40, 60, { still: 200 });
    await settle();
    let to = await camera();
    assert.ok(Math.abs(to.x - from.x - 40) < 3 && Math.abs(to.y - from.y - 60) < 3, JSON.stringify({ from, to }));
    await drag(await spot('demo-1-1', 0.5, 0.2), 40, 160, { pause: 2 });
    await settle();
    const gone = await camera();
    assert.ok(gone.y - to.y > 190, `it goes on after a quick one: ${JSON.stringify({ to, gone })}`);
    assert.equal(await win('demo-1-1').getAttribute('style'), home, 'no window moved');
    ok('elsewhere it moves the view, even over a window, and never a window.');

    from = await camera();
    const [x, y] = [surface.x + surface.width / 2, surface.y + surface.height / 2];
    await touch('touchStart', [[x - 30, y]]);
    await touch('touchStart', [[x - 30, y], [x + 30, y]]);
    for (let step = 1; step <= 10; step++) {
      await touch('touchMove', [[x - 30 - step * 6, y], [x + 30 + step * 6, y]]);
      await page.waitForTimeout(16);
    }
    await touch('touchEnd', []);
    await settle();
    to = await camera();
    assert.ok(Math.abs(to.z / from.z - 3) < 0.1, JSON.stringify({ from, to }));
    const under = ({ x: left, z }) => (x - surface.x - left) / z;
    assert.ok(Math.abs(under(from) - under(to)) < 12, 'around the fingers');
    // Over the window in use too, where one finger scrolls.
    await tap(await spot('demo-1-8', 0.5, 0.2)).catch(() => {});
    await fit();
    await tap(await spot('demo-1-8', 0.5, 0.2));
    await settle();
    from = await camera();
    box = await win('demo-1-8').boundingBox();
    const middle = [box.x + box.width / 2, box.y + box.height * 0.35];
    const apart = (gap) => [[middle[0] - gap, middle[1]], [middle[0] + gap, middle[1]]];
    await touch('touchStart', apart(100));
    for (let gap = 100; gap >= 50; gap -= 5) {
      await touch('touchMove', apart(gap));
      await page.waitForTimeout(16);
    }
    await touch('touchEnd', []);
    await settle();
    assert.ok(Math.abs((await camera()).z / from.z - 0.5) < 0.05, 'over the window in use');
    ok('two fingers zoom around themselves, everywhere.');

    await fit();
    from = await camera();
    const place = await win('demo-1-2').evaluate((node) => parseFloat(node.style.translate.split(' ')[1] || 0));
    await drag(await spot('demo-1-2', 0.5, 0.3), 0, 30, { hold: 600, still: 50 });
    await settle();
    const moved = (await win('demo-1-2').evaluate((node) => parseFloat(node.style.translate.split(' ')[1] || 0))) - place;
    assert.ok(Math.abs(moved * from.z - 30) < 3, `${moved * from.z}`);
    const heart = async () => { const box = await win('demo-1-2').boundingBox(); return [box.x + box.width / 2, box.y + box.height / 2]; };
    const resting = await heart();
    await touch('touchStart', [await spot('demo-1-2', 0.5, 0.3)]);
    assert.equal(await win('demo-1-2').evaluate((node) => getComputedStyle(node).scale), 'none');
    await page.waitForTimeout(700);
    assert.equal(await win('demo-1-2').evaluate((node) => getComputedStyle(node).scale), '1.02', 'it rises');
    (await heart()).forEach((at, axis) => assert.ok(Math.abs(at - resting[axis]) < 0.5, 'around its middle: it stays at its place'));
    await page.screenshot({ path: join(captures, `${device}-held.png`) });
    await touch('touchMove', [[surface.x + surface.width / 2, surface.y + surface.height / 2]]);
    await touch('touchCancel', []);
    await page.waitForTimeout(300);
    assert.equal(await win('demo-1-2').evaluate((node) => getComputedStyle(node).scale), 'none');
    ok('held a moment, a window rises and follows the finger.');

    await tap(await spot('demo-1-2', 0.5, 0.3));
    await settle();
    const size = () => win('demo-1-2').evaluate(({ style }) => ['width', 'height', 'translate'].map((key) => style[key]));
    const [corner, before2, near] = [await win('demo-1-2').locator('.canvas-window-size').boundingBox(), await size(), await camera()];
    await drag([corner.x + corner.width / 2, corner.y + corner.height / 2], -60, -90, { still: 50 });
    await settle();
    const after2 = await size();
    for (const [at, by] of [[0, 60], [1, 90]])
      assert.ok(Math.abs((parseFloat(before2[at]) - parseFloat(after2[at])) * near.z - by) < 4, JSON.stringify({ before2, after2, near }));
    assert.equal(after2[2], before2[2], 'its other corner stays');
    await page.screenshot({ path: join(captures, `${device}-corner.png`) });
    ok('its corner changes its size at once.');
    await fit();

    const count = await page.locator('.canvas-window').count();
    await touch('touchStart', [await spot('demo-1-3', 0.5, 0.2)]);
    await page.waitForTimeout(600);
    await touch('touchEnd', []);
    await page.locator('#session-menu:visible').waitFor();
    await page.waitForTimeout(500);
    assert.ok(await page.locator('#session-menu').isVisible(), 'letting go presses nothing');
    await page.keyboard.press('Escape');
    await touch('touchStart', [[surface.x + 40, surface.y + surface.height - 60]]);
    await page.waitForTimeout(700);
    await touch('touchEnd', []);
    await page.locator('.canvas-menu').waitFor();
    await page.waitForTimeout(500);
    assert.equal(await page.locator('.canvas-menu').count(), 1);
    assert.equal(await page.locator('.canvas-window').count(), count);
    await page.locator('.canvas-menu button', { hasText: 'Performance' }).tap();
    await settle();
    assert.equal(await page.locator('.canvas-window').count(), count + 1);
    ok('held without moving, it opens the menu of a window or of the surface.');

    await fit();
    const place2 = await spot('files', 0.5, 0.3);
    await tap(place2);
    await page.waitForTimeout(500);
    assert.deepEqual(await inUse(), ['files']);
    assert.ok(await page.evaluate(() => !document.activeElement.matches('textarea, input')), 'the tap goes no further');
    await settle();

    await fit();
    const [left, top] = await spot('demo-1-10', 0.5, 0.2);
    await tap([left, top]);
    await page.waitForTimeout(90);
    await tap([left + 8, top + 6]);
    await page.waitForTimeout(1300);
    assert.equal(await page.locator('#canvas:not(.is-away)').count(), 0);
    assert.ok(await page.locator('.conversation-column .message:visible').count());
    await page.locator('#toggle-canvas').tap();
    await settle();
    assert.deepEqual(await inUse(), ['demo-1-10']);
    ok('a double tap gives a conversation the whole screen, and the button leads back.');

    // The keyboard takes a part of the height: the message box stays in sight, alone.
    await page.locator('.is-used .composer-form textarea').tap();
    await page.setViewportSize({ width, height: Math.round(height * 0.6) });
    await settle();
    const field = await page.locator('.is-used .send-button').boundingBox();
    assert.ok(field.y > 0 && field.y + field.height <= height * 0.6, JSON.stringify(field));
    assert.ok(await page.locator('.canvas-tools').isHidden());
    assert.ok(Math.abs((await scale('demo-1-10')) - 1) < 0.02);
    await page.setViewportSize({ width: height, height: width });
    await settle();
    assert.ok(Math.abs((await scale('demo-1-10')) - 1) < 0.02, 'turned');
    ok('typing keeps the message box in sight; turned, the window is read at its real size again.');

    // What a phone adds has the size of a computer: they share the same surface.
    await page.setViewportSize({ width, height });
    await settle();
    await page.evaluate(() => document.activeElement.blur());
    if (phone) await page.locator('#toggle-sidebar').tap();
    await page.locator('#new-session').tap();
    await settle();
    const fresh = await page.evaluate(() =>
      JSON.parse(localStorage.getItem('prime-studio.canvas')).items.find((item) => item.nonce),
    );
    assert.deepEqual([fresh.w, fresh.h], [864, 1050]);
    ok('a new window has its usual size for the other screens.');

    await fit();
    await tap(await spot('demo-1-1', 0.5, 0.3));
    await settle();
    await page.reload();
    await page.locator('.canvas-window[data-live]').first().waitFor({ timeout: 10000 });
    ok('loaded again after a tap, the windows are filled without touching anything.');
    await context.close();
  }
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  await sandbox.close();
  await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
