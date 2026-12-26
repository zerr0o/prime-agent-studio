// A menu closes at the first press beside it, wherever that is: in the tabs as on the
// canvas, which keeps clicks and focus for itself, with the mouse as with a finger.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launchStudioBrowser } from './fixtures/browser.mjs';
import { createCanvasSandbox } from './canvas-sandbox.mjs';

const root = await mkdtemp(join(tmpdir(), 'prime-menus-'));
const sandbox = await createCanvasSandbox({ root });
const browser = await launchStudioBrowser();
const { cwd } = sandbox.projects[1];
const errors = [];
const kept = [];
let checks = 0;

const window_ = (id, x, more = {}) => ({ id, type: 'conversation', cwd, sessionId: id, x, y: 0, w: 640, h: 700, ...more });
const canvas = {
  version: 1,
  open: true,
  projects: [{ cwd, x: 0, y: 0 }],
  items: [window_('demo-1-3', 0), window_('demo-1-4', 700)],
};

try {
  for (const touch of [false, true])
    for (const onCanvas of [false, true]) {
      const context = await browser.newContext({ viewport: { width: 1900, height: 1000 }, locale: 'fr-FR', hasTouch: touch, isMobile: touch });
      await context.addInitScript(
        (saved) => localStorage.getItem('prime-studio.canvas') || localStorage.setItem('prime-studio.canvas', saved),
        JSON.stringify({ ...canvas, open: onCanvas }),
      );
      const page = await context.newPage();
      page.on('pageerror', (error) => errors.push(String(error.stack || error)));
      await page.goto(sandbox.url);
      await page.locator('#session-list .session-row[data-session-id="demo-1-3"] .session-select').click();
      await page.waitForTimeout(1500);
      const pointer = await context.newCDPSession(page);
      const finger = (type, x, y) =>
        pointer.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
      const press = async ([x, y]) => {
        if (touch) {
          await finger('touchStart', x, y);
          await finger('touchEnd', x, y);
        } else await page.mouse.click(x, y);
      };
      /** The menu of what is at this point. */
      const menuAt = async ([x, y]) => {
        if (!touch) return page.mouse.click(x, y, { button: 'right' });
        await finger('touchStart', x, y);
        await page.waitForTimeout(700);
        await finger('touchEnd', x, y);
      };
      const at = async (selector, dx = 0.5, dy = 0.5) => {
        const box = await page.locator(selector).first().boundingBox();
        return [box.x + box.width * dx, box.y + box.height * dy];
      };
      if (onCanvas) {
        await page.click('#canvas-fit');
        await page.waitForTimeout(900);
        // The devices share this canvas: with a second Explorer, the menus would cover the windows.
        if (!(await page.locator('.canvas-window-icon[data-dock-type="explorer"]').count())) {
          await menuAt(await at('#canvas', 0.5, 0.985));
          await page.locator('.canvas-menu button', { hasText: 'Explorateur' }).click();
          await page.waitForTimeout(900);
        }
        await page.click('#canvas-fit');
        await page.waitForTimeout(900);
      } else {
        await page.locator('.dock-more').last().click();
        await page.locator('#docking-context-menu [aria-controls="docking-add-menu"]').hover();
        await page.locator('#docking-add-menu [data-dock-add="explorer"]').click();
        await page.waitForTimeout(600);
      }
      const row = '#session-list .session-row[data-session-id="demo-1-4"]';
      // Shown under the pointer, and always on a screen without one.
      const more = (line, button) => async () => {
        if (!touch) await page.locator(line).first().hover();
        await press(await at(`${line} ${button}`));
      };
      const menus = {
        'conversation of the sidebar': ['#session-menu', more(row, '.session-more')],
        'project of the sidebar': ['#project-menu', more('#session-list .project-header', '.project-more')],
        'filter of the Explorer': [
          '.explorer-popup:visible',
          // On the canvas, the first press only takes the window in use.
          async () => {
            for (let n = 0; n < 2 && !(await page.locator('.explorer-popup:visible').count()); n++) {
              await press(await at('.explorer-filter:nth-child(2) summary'));
              await page.waitForTimeout(700);
            }
          },
        ],
        ...(onCanvas
          ? {
              'title of a window': ['#session-menu', async () => menuAt(await at('[data-item="demo-1-4"] .canvas-window-title'))],
              'title of a project': ['#project-menu', async () => menuAt(await at('.canvas-frame-title'))],
              'surface of the canvas': ['.canvas-menu', async () => menuAt(await at('#canvas', 0.5, 0.985))],
            }
          : { 'tab': ['#docking-context-menu', async () => page.locator('[data-dock-tab]').first().click({ button: 'right' })] }),
      };
      const places = onCanvas
        ? {
            'the surface': ['#canvas', [0.35, 0.985], [0.7, 0.985]],
            'a conversation': ['[data-item="demo-1-3"]', ...[0.5, 0.1, 0.9, 0.02].flatMap((x) => [[x, 0.35], [x, 0.95]])],
            'the title of a window': ['[data-item="demo-1-3"] .canvas-window-bar', ...[0.3, 0.03, 0.6, 0.75].map((x) => [x, 0.5])],
            'the sidebar': ['.sidebar', [0.015, 0.5]],
          }
        : {
            'the conversation': ['.conversation-scroll:visible', [0.5, 0.4]],
            'the message box': ['.composer-form textarea:visible', [0.6, 0.5]],
            'the bar of the tabs': ['.dock-bar', [0.8, 0.5]],
            'the sidebar': ['.sidebar', [0.015, 0.5]],
          };
      for (const [menu, [selector, open]] of Object.entries(menus))
        for (const [place, [where, ...spots]] of Object.entries(places)) {
          const said = `${menu}, then ${place} (${touch ? 'finger' : 'mouse'}, ${onCanvas ? 'canvas' : 'tabs'})`;
          await open();
          await page.waitForTimeout(350);
          const shown = page.locator(selector).first();
          assert.ok(await shown.isVisible(), `opens: ${said}`);
          // Where the menu does not cover it.
          const covers = (point) =>
            shown.evaluate((node, [x, y]) => node.contains(document.elementFromPoint(x, y)), point);
          let beside = null;
          for (const spot of spots) {
            const point = await at(where, ...spot);
            if (!beside && !(await covers(point))) beside = point;
          }
          assert.ok(beside, `covered: ${said}`);
          await press(beside);
          await page.waitForTimeout(350);
          checks++;
          if (await shown.isVisible().catch(() => false)) {
            kept.push(said);
            await page.keyboard.press('Escape');
            await page.evaluate(() => {
              for (const id of ['session-menu', 'project-menu']) document.getElementById(id).hidden = true;
              for (const one of document.querySelectorAll('.explorer-filter')) one.open = false;
            });
          }
          if (onCanvas) {
            await page.click('#canvas-fit');
            await page.waitForTimeout(700);
          }
        }
      if (!touch && !onCanvas) {
        const [selector, open] = menus['project of the sidebar'];
        const menu = page.locator(selector);
        await page.evaluate(() => {
          const frame = document.createElement('iframe');
          frame.style.cssText = 'position:fixed;left:700px;top:300px;width:200px;height:200px;z-index:9';
          document.body.append(frame);
        });
        await open();
        await page.mouse.click(800, 400);
        await page.waitForTimeout(350);
        assert.ok(!(await menu.isVisible()), 'a press in the frame of a preview closes the menu');
        await open();
        await menu.locator('input[type=color]').click();
        await page.evaluate(() => window.dispatchEvent(new Event('blur')));
        assert.ok(await menu.isVisible(), 'the choice of a color keeps its menu');
      }
      await context.close();
      console.log(`${touch ? 'finger' : 'mouse'}, ${onCanvas ? 'canvas' : 'tabs'}: ${checks} presses, ${kept.length} menus stayed open`);
    }
  assert.deepEqual(kept, [], `${kept.length} of ${checks} stay open`);
  assert.deepEqual(errors, []);
  assert.deepEqual(sandbox.opened, [], 'no line of a menu was pressed');
  console.log(`ok - ${checks} presses beside a menu, each closes it.`);
} finally {
  await browser.close();
  await sandbox.close();
  await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
