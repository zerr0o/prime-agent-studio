// Tools on the canvas: floating or tied to a conversation by a line, placed from
// the right-click menus, kept apart from the tabs. Sandbox of canvas-sandbox.mjs.
import assert from 'node:assert/strict';
import { mkdtemp, rm, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { launchStudioBrowser } from './fixtures/browser.mjs';
import { createCanvasSandbox } from './canvas-sandbox.mjs';

const root = await mkdtemp(join(tmpdir(), 'prime-canvas-tools-'));
const captures = resolve('.local/canvas-ui');
await mkdir(captures, { recursive: true });
const sandbox = await createCanvasSandbox({ root });
const browser = await launchStudioBrowser();
const errors = [];
let checks = 0;
const ok = (message) => {
  checks++;
  console.log(`ok - ${message}`);
};
try {
  const context = await browser.newContext({ viewport: { width: 1900, height: 1100 }, locale: 'fr-FR' });
  const page = await context.newPage();
  page.on('pageerror', (error) => errors.push(String(error.stack || error)));
  page.on('dialog', (dialog) => {
    errors.push(`dialog: ${dialog.message()}`);
    void dialog.dismiss();
  });
  await page.goto(sandbox.url);
  await page.locator('.session-row').first().waitFor();
  const settle = () => page.waitForTimeout(1000);
  const doc = () => page.evaluate(() => JSON.parse(localStorage.getItem('prime-studio.canvas')));
  // The conversations aside: a change of mode opens the active one in a tab.
  const layout = () =>
    page.evaluate(() =>
      localStorage.getItem('prime-studio.docking.layout').replace(/"panels":\["conv[^\]]*\],"active":"conv[^"]*"/, ''),
    );
  const row = (id) => page.locator(`.session-row[data-session-id="${id}"] .session-select`);
  const menu = page.locator('.canvas-menu');
  const tool = (kind) => page.locator(`.canvas-window:has(.canvas-window-icon[data-dock-type="${kind}"])`);
  const lines = () =>
    page
      .locator('.canvas-links line')
      .evaluateAll((all) =>
        all.map((line) => ['x1', 'y1', 'x2', 'y2'].map((name) => Number(line.getAttribute(name)))),
      );
  const empty = () =>
    page.evaluate(() => {
      const view = document.querySelector('#canvas').getBoundingClientRect();
      for (let x = view.left + 40; x < view.right - 300; x += 40)
        for (let y = view.top + 120; y < view.bottom - 300; y += 40)
          if (document.elementFromPoint(x, y)?.id === 'canvas') return { x, y };
    });

  await row('demo-1-0').click();
  await settle();
  await page.click('#toggle-canvas');
  await settle();
  const tabs = await layout();
  await page.click('#canvas-fit');
  await settle();
  await page.mouse.move((await empty()).x, (await empty()).y);
  await page.mouse.wheel(0, 200);
  await settle();

  // Floating
  const at = await empty();
  await page.mouse.click(at.x, at.y, { button: 'right' });
  await menu.waitFor();
  assert.deepEqual((await menu.locator('button').allInnerTexts()).slice(-9), [
    'Roadmap',
    'Session',
    'Agents',
    'Fichiers',
    'Préférences',
    'Performance',
    'Explorateur',
    'Navigateur',
    'Média',
  ]);
  assert.equal(await menu.locator('hr').count(), 1);
  await menu.locator('button', { hasText: 'Session' }).click();
  await settle();
  const session = tool('session');
  const spot = await session.boundingBox();
  assert.ok(Math.hypot(spot.x - at.x, spot.y - at.y) < 2, JSON.stringify({ spot, at }));
  let saved = await doc();
  const floating = saved.items.find((item) => item.type === 'tool');
  assert.equal(floating.cwd, '');
  assert.equal(await page.locator('.canvas-links line').count(), 0);
  const title = 'Corriger une erreur dans le panier';
  assert.match(await session.innerText(), new RegExp(title));
  await row('demo-1-1').click();
  await settle();
  await page.waitForFunction(() =>
    /Préparer les tests pour le panier/.test(
      document.querySelector('.canvas-window:has([data-dock-type="session"]) .canvas-window-note')
        .textContent,
    ),
  );
  ok('Right-click adds any tool at the click; floating, it follows the active conversation.');

  // Tied from the title of a conversation
  const drag = async (locator, dx, dy) => {
    const box = await locator.boundingBox();
    await page.mouse.move(box.x + 12, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + 12 + dx, box.y + box.height / 2 + dy, { steps: 6 });
    await page.mouse.up();
    await settle();
  };
  await page.click('#canvas-fit');
  await settle();
  await drag(session.locator('.canvas-window-title'), -260, 0);
  await page.click('#canvas-fit');
  await settle();
  const first = page
    .locator('.canvas-window')
    .filter({ has: page.locator('.canvas-window-title', { hasText: new RegExp(`^${title}$`) }) });
  await first.locator('.canvas-window-title').click({ button: 'right' });
  await page.locator('#session-menu [data-action="tool"]').click();
  await menu.waitFor();
  assert.equal(await menu.locator('button', { hasText: 'Explorateur' }).count(), 0, 'no padlock, never tied');
  await menu.locator('button', { hasText: 'Agents' }).click();
  await settle();
  saved = await doc();
  const tied = saved.items.find((item) => item.tool?.startsWith('tool:agents'));
  const host = saved.items.find((item) => item.sessionId === 'demo-1-0');
  assert.equal(tied.cwd, host.cwd);
  const centre = (item) => [item.x + item.w / 2, item.y + item.h / 2];
  assert.deepEqual(await lines(), [[...centre(tied), ...centre(host)]]);
  assert.match(await tool('agents').innerText(), new RegExp(title));
  const frame = await page.locator('.canvas-frame').first().boundingBox();
  const inside = await tool('agents').boundingBox();
  assert.ok(inside.x > frame.x && inside.x + inside.width < frame.x + frame.width);
  await page.screenshot({ path: join(captures, 'tools.png') });
  ok('From the title of a conversation, a tool is tied to it: same project frame, joined by a line.');

  // The conversation moves alone, the line follows; the group moves together
  await drag(first.locator('.canvas-window-title'), 30, 60);
  let now = await doc();
  const again = (id, from = now) => from.items.find((item) => item.id === id);
  assert.deepEqual([again(tied.id).x, again(tied.id).y], [tied.x, tied.y]);
  assert.notEqual(again(host.id).y, host.y);
  let [line] = await lines();
  assert.ok(Math.abs(line[3] - centre(again(host.id))[1]) <= 1);
  const project = now.projects[0];
  await drag(page.locator('.canvas-frame-title').first(), 40, 30);
  const moved = await doc();
  assert.notEqual(moved.projects[0].x, project.x);
  assert.deepEqual(again(tied.id, moved), again(tied.id));
  assert.equal(again(floating.id, moved).x, again(floating.id).x, 'a floating tool stays');
  ok('Moving the conversation leaves its tool and stretches the line; moving the project takes both.');

  // Same padlock as the tabs
  const lock = session.locator('.canvas-window-lock');
  assert.equal(await lock.getAttribute('aria-pressed'), 'false');
  const before = await session.boundingBox();
  await lock.click();
  await settle();
  assert.equal(await lock.getAttribute('aria-pressed'), 'true');
  assert.equal((await lines()).length, 2);
  let after = await session.boundingBox();
  assert.ok(Math.hypot(after.x - before.x, after.y - before.y) < 2, 'tied where it was');
  await lock.click();
  await settle();
  after = await session.boundingBox();
  assert.equal((await lines()).length, 1);
  assert.ok(Math.hypot(after.x - before.x, after.y - before.y) < 2, 'floating where it was');
  ok('The padlock ties a floating tool to the active conversation, and unties it, without moving it.');

  // Real content up close
  await page.locator('.canvas-frame-title').first().dblclick();
  await settle();
  await tool('agents').locator('.canvas-window-title').dblclick();
  await settle();
  await tool('agents').locator('#inspector-agent-list, [data-panel-id="inspector-agent-list"]').waitFor();
  assert.ok(await tool('agents').locator('.inspector-refresh:visible').first().isVisible());
  await page.screenshot({ path: join(captures, 'tool-close.png') });
  ok('Up close, the tool is the real one.');

  // The page of a browser: a click on its picture is for it, slow or not; a drag over it is for nobody
  const picture = await page.evaluate(() => {
    const item = document.querySelector('.canvas-window:has(.canvas-window-icon[data-dock-type="agents"])');
    const frame = document.createElement('div');
    frame.className = 'browser-frame';
    frame.style.cssText = 'position:absolute;inset:0;z-index:9';
    window.__clicks = 0;
    frame.addEventListener('click', () => window.__clicks++);
    item.querySelector('.canvas-window-live').append(frame);
    const { x, y } = frame.getBoundingClientRect();
    return { x: Math.max(x, 330) + 20, y: Math.max(y, 90) + 20 };
  });
  const press = async (ms, by) => {
    await page.mouse.move(picture.x, picture.y);
    await page.mouse.down();
    await page.waitForTimeout(ms);
    await page.mouse.move(picture.x + by, picture.y, { steps: 4 });
    await page.mouse.up();
    return page.evaluate(() => window.__clicks);
  };
  assert.equal(await press(300, 60), 0);
  assert.equal(await press(400, 0), 1);
  await page.evaluate(() => document.querySelector('.canvas .browser-frame').remove());
  await settle();
  ok('A slow click on the picture of a page counts, a drag over it does not.');

  // From a conversation: opened next to it, on the canvas
  await row('demo-1-0').click();
  await settle();
  const editor = first.locator('#composer, [data-cvw="composer"]');
  // Enter picks the suggestion, then runs it.
  const roadmap = async () => {
    await editor.fill('/roadmap');
    await page.locator('.command-suggestions:visible').waitFor();
    await page.keyboard.press('Enter');
    await page.waitForTimeout(200);
    await page.keyboard.press('Enter');
    await settle();
  };
  await roadmap();
  assert.equal(await page.locator('#canvas:not(.is-away)').count(), 1, 'still on the canvas');
  assert.equal(await tool('roadmap').count(), 1);
  assert.equal((await lines()).length, 2);
  assert.ok(await tool('roadmap').locator('.rm-content').isVisible());
  await row('demo-1-0').click();
  await settle();
  await roadmap();
  assert.equal(await tool('roadmap').count(), 1, 'the same one comes back');
  await page.screenshot({ path: join(captures, 'tool-roadmap.png') });
  ok('A command opens its tool on the canvas, tied to the conversation, once.');

  // Pictures of the tools, at every distance, as for the conversations
  await page.click('#canvas-fit');
  await settle();
  const free = await empty();
  await page.mouse.click(free.x, free.y, { button: 'right' });
  await menu.locator('button', { hasText: 'Préférences' }).click();
  await settle();
  const prefs = tool('preferences');
  await prefs.locator('.canvas-window-title').dblclick();
  await settle();
  const reasoning = prefs.locator('.canvas-window-live input[type="radio"]');
  const chosen = () => reasoning.evaluateAll((all) => all.findIndex((input) => input.checked));
  const mode = await chosen();
  assert.ok(mode >= 0);
  const reading = (place) =>
    prefs.locator('.canvas-window-live').evaluate((body, place) => {
      const scroller = [...body.querySelectorAll('*')].find(
        (node) => node.scrollHeight > node.clientHeight + 100 && getComputedStyle(node).overflowY === 'auto',
      );
      if (place) scroller.scrollTop = place;
      return scroller.scrollTop;
    }, place);
  assert.equal(await reading(90), 90);
  const watchTools = () =>
    page.evaluate(() => {
      const seen = (window.__seen = { frames: 0, bare: [] });
      const look = () => {
        seen.frames++;
        for (const node of document.querySelectorAll(
          '.canvas-window.is-tool:not(:has([data-dock-type="browser"]))',
        )) {
          const shown = node.querySelector('.canvas-window-live');
          if (!shown || shown.querySelectorAll('*').length < 8)
            seen.bare.push(node.querySelector('.canvas-window-title').textContent);
        }
        window.__look = requestAnimationFrame(look);
      };
      look();
    });
  const bodies = await page.locator('.is-tool .canvas-window-live').elementHandles();
  assert.ok(bodies.length >= 3);
  await watchTools();
  for (const step of [1, 1, 1, 1, 1, 1, 1, 1, 1, 1]) {
    await page.keyboard.down('Control');
    await page.mouse.move(at.x, at.y);
    await page.mouse.wheel(0, 200 * step);
    await page.keyboard.up('Control');
    await page.waitForTimeout(450);
  }
  assert.equal(await page.locator('.canvas-world').getAttribute('data-level'), 'far');
  await page.waitForTimeout(3000);
  await page.screenshot({ path: join(captures, 'tools-far.png') });
  await page.click('#canvas-fit');
  await settle();
  await page.screenshot({ path: join(captures, 'tools-mid.png') });
  const seen = await page.evaluate(() => {
    cancelAnimationFrame(window.__look);
    return window.__seen;
  });
  assert.ok(seen.frames > 100);
  assert.deepEqual([...new Set(seen.bare)], [], 'a tool is never empty');
  await page.click('#toggle-canvas');
  await settle();
  await page.click('#toggle-canvas');
  await settle();
  for (const body of bodies)
    assert.ok(await body.evaluate((node) => node.isConnected && node.firstElementChild), 'a tool is never rebuilt');
  await prefs.locator('.canvas-window-title').dblclick();
  await settle();
  assert.equal(await chosen(), mode);
  assert.equal(await reading(), 90, 'a tool stays where it was left');
  // A floating tool seen from a distance follows the active conversation
  await page.click('#canvas-fit');
  await settle();
  await row('demo-1-1').click();
  await page.click('#canvas-fit');
  await page.waitForFunction(
    () => {
      const node = document.querySelector(
        '.canvas-window:has(.canvas-window-icon[data-dock-type="session"])',
      );
      return node.querySelector('.canvas-window-live').textContent.includes('demo-1-1');
    },
    null,
    { timeout: 15000 },
  );
  ok('A tool stays the same one from afar and in Windows mode: never empty, never rebuilt, up to date.');
  await prefs.hover();
  await prefs.locator('.canvas-window-action[aria-label^="Fermer"]').click();

  // The figures of a tool wait for its return instead of being loaded again
  await page.click('#canvas-fit');
  await settle();
  const clear = await empty();
  await page.mouse.click(clear.x, clear.y, { button: 'right' });
  await menu.locator('button', { hasText: 'Performance' }).click();
  const status = tool('performance').locator('.performance-status');
  await page.waitForFunction(
    (node) => node.dataset.state && node.dataset.state !== 'loading',
    await status.elementHandle(),
  );
  await status.evaluate((node) => {
    window.__states = [];
    new MutationObserver(() => window.__states.push(node.dataset.state)).observe(node, { attributes: true });
  });
  await page.click('#toggle-canvas');
  await settle();
  await page.click('#toggle-canvas');
  await settle();
  assert.ok(!(await page.evaluate(() => window.__states)).includes('loading'));
  ok('Performance keeps its figures across the modes.');
  await tool('performance').hover();
  await tool('performance').locator('.canvas-window-action[aria-label^="Fermer"]').click();

  // The browser is a surface of Windows: a card that leads to it
  await page.click('#canvas-fit');
  await settle();
  const there = await empty();
  await page.mouse.click(there.x, there.y, { button: 'right' });
  await menu.locator('button', { hasText: 'Navigateur' }).click();
  await settle();
  assert.equal(await tool('browser').locator('.canvas-window-live').count(), 0);
  assert.ok(await tool('browser').locator('.canvas-window-note button').count());

  // In the Windows application its page lies above the surface: nothing moves before it left
  const held = await page.evaluate(async () => {
    const { pages } = await import('/public/browser-canvas.js');
    const world = document.querySelector('.canvas-world');
    const before = world.style.transform;
    let asked = 0;
    const page = { lift: () => ++asked > 6 };
    pages.add(page);
    document.getElementById('canvas-zoom-out').click();
    const early = [];
    while (asked < 12) {
      await new Promise(requestAnimationFrame);
      if (asked <= 6) early.push(world.style.transform === before);
    }
    pages.delete(page);
    return { early, moved: world.style.transform !== before };
  });
  assert.ok(held.early.length >= 5 && held.early.every(Boolean) && held.moved, JSON.stringify(held));
  await settle();
  ok('The camera waits for the page of a browser to leave.');

  // Reload
  saved = await doc();
  await page.reload();
  await page.locator('.canvas-window').first().waitFor();
  await settle();
  now = await doc();
  assert.deepEqual(now.items, saved.items);
  assert.equal((await lines()).length, 2);
  await page.waitForFunction(
    () =>
      [...document.querySelectorAll('.is-tool:not(:has([data-dock-type="browser"]))')].every((node) =>
        node.querySelector('.canvas-window-live'),
      ),
    null,
    { timeout: 10000 },
  );
  ok('Places, sizes and ties come back after a reload, and the tools with them.');

  // Removing the conversation frees its tools; closing a tool ends it
  await first.hover();
  await first.locator('.canvas-window-action[aria-label^="Retirer"]').click();
  await settle();
  assert.equal((await lines()).length, 0);
  assert.equal(await tool('agents').count(), 1);
  assert.equal(await tool('agents').locator('.canvas-window-lock').getAttribute('aria-pressed'), 'false');
  assert.equal((await doc()).items.find((item) => item.id === tied.id).cwd, '');
  const known = () =>
    page.evaluate(() =>
      JSON.parse(localStorage.getItem('prime-studio.docking.tools')).entries.map((entry) => entry.id),
    );
  assert.ok((await known()).includes(tied.tool));
  await tool('agents').hover();
  await tool('agents').locator('.canvas-window-action[aria-label^="Fermer"]').click();
  await settle();
  assert.equal(await tool('agents').count(), 0);
  assert.ok(!(await known()).includes(tied.tool));
  ok('Without its conversation a tool floats; closed, nothing is left of it.');

  // The tabs never saw any of this
  assert.equal(await layout(), tabs);
  await page.click('#toggle-canvas');
  await settle();
  assert.equal(await page.locator('[data-dock-tab^="tool:"]').count(), 0);
  await page.locator('.dock-more').first().click();
  await page.locator('#docking-context-menu .dock-menu-submenu').first().hover();
  await page.locator('#docking-add-menu [data-dock-add="session"]').click();
  await settle();
  const own = await page.locator('[data-dock-tab^="tool:session"]').getAttribute('data-dock-tab');
  assert.notEqual(own, floating.tool);
  await page.click('#toggle-canvas');
  await settle();
  assert.equal(await tool('session').count(), 1);
  ok('Tools of the canvas and tools of the tabs are never the same ones.');

  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ checks, errors }));
} finally {
  await browser.close();
  await sandbox.close();
  await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
