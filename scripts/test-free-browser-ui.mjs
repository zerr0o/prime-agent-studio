// Independent browser: apart in both menus, tied to nothing, ended by its own window
// alone. One connection for all the browsers. Only the native bridge is simulated.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launchStudioBrowser } from './fixtures/browser.mjs';
import { createCanvasSandbox } from './canvas-sandbox.mjs';

const root = await mkdtemp(join(tmpdir(), 'prime-free-browser-'));
const sandbox = await createCanvasSandbox({ root });
const browser = await launchStudioBrowser();
const errors = [];
const sent = [];
let checks = 0;
const ok = (message) => {
  checks++;
  console.log(`ok - ${message}`);
};
function desktop() {
  if (location.hostname !== '127.0.0.1') return;
  const Original = window.EventSource;
  window.streams = [];
  window.EventSource = class extends Original {
    constructor(url) {
      super(url);
      streams.push(this);
    }
  };
  // What the server says of a page, for the window that watches it.
  window.say = (sessionId, state) =>
    streams
      .findLast((stream) => stream.url.endsWith('/api/browser/live-stream'))
      .dispatchEvent(
        new MessageEvent('state', {
          data: JSON.stringify({
            sessionId,
            transport: 'native',
            nativeReason: null,
            control: 'user',
            ...state,
          }),
        }),
      );
  window.__PRIME_STUDIO_DESKTOP__ = true;
  window.__TAURI__ = {
    core: {
      async invoke(op, p) {
        if (op === 'native_pane_mount') {
          if (p.sessionId) window.mounts = (window.mounts || 0) + 1;
          return p.sessionId ? `ticket ${p.sessionId}` : '';
        }
        if (op === 'native_pane_layout') return p.seq;
        if (op === 'native_browser_directory_ticket') return 'directory';
        throw new Error(op);
      },
    },
  };
}
try {
  const context = await browser.newContext({ viewport: { width: 1900, height: 1100 }, locale: 'fr-FR' });
  await context.addInitScript(desktop);
  const page = await context.newPage();
  page.on('pageerror', (error) => errors.push(String(error.stack || error)));
  await page.route(/\/api\/browser\/(?!live-stream|state)/, async (route) => {
    const action = route.request().url().split('/').pop();
    sent.push({ action, ...route.request().postDataJSON() });
    await route.fulfill({ json: {} });
  });
  await page.goto(sandbox.url);
  await page.locator('.session-row').first().waitFor();
  const settle = (ms = 900) => page.waitForTimeout(ms);
  const row = (id) => page.locator(`.session-row[data-session-id="${id}"] .session-select`);
  const read = (key) =>
    page.evaluate((name) => JSON.parse(localStorage.getItem(`prime-studio.${name}`)), key);
  const saved = async () =>
    (await read('docking.tools')).entries
      .map((entry) => entry.id)
      .filter((id) => id.startsWith('tool:browser:free-'));
  const placed = async () =>
    (await read('canvas')).items.filter((item) => item.tool?.startsWith('tool:browser:free-'));
  const session = (id) => `_free-${id.slice('tool:browser:free-'.length)}`;
  const ends = () => sent.filter((call) => call.action === 'end').map((call) => call.sessionId);
  const menu = page.locator('.canvas-menu');
  const dock = async (kind) => {
    await page.locator('.dock-more').first().click();
    await page.locator('#docking-context-menu .dock-menu-submenu').first().hover();
    if (kind) await page.locator(`#docking-add-menu [data-dock-add="${kind}"]`).click();
    await settle();
  };

  // Tabs
  await row('demo-1-0').click();
  await settle();
  await dock();
  assert.deepEqual(
    await page
      .locator('#docking-add-menu > *')
      .evaluateAll((all) => all.slice(-3).map((node) => node.dataset.dockAdd || node.tagName)),
    ['activity', 'HR', 'free_browser'],
  );
  await page.keyboard.press('Escape');
  await dock('free_browser');
  const [tab] = await saved();
  const button = page.locator(`button[data-dock-tab="${tab}"]`);
  assert.equal(await button.innerText(), 'Navigateur indépendant');
  assert.equal(await page.locator(`[data-dock-lock="${tab}"]`).count(), 0, 'no padlock');
  assert.ok(
    sent.some(
      (call) =>
        call.action === 'watch' &&
        call.sessionId === session(tab) &&
        call.ticket === `ticket ${session(tab)}`,
    ),
  );
  const page1 = { id: 'one', url: 'https://music.test/', title: 'Un disque' };
  await page.evaluate(
    ([sid, tabs]) =>
      say(sid, { tabs, activeTab: 'one', url: tabs[0].url, playing: true, muted: false, generation: 1 }),
    [session(tab), [page1]],
  );
  await settle(200);
  assert.equal(await button.innerText(), 'Un disque');
  const panel = page.locator('.browser-panel:visible').filter({ has: page.locator('[data-action="mute"]') });
  assert.equal(await panel.locator('.browser-url input').inputValue(), page1.url);
  assert.deepEqual(
    await panel
      .locator(
        '[data-action="take"], [data-action="pick"], [data-action="refs"], [data-action="browserSessions"]',
      )
      .evaluateAll((all) => all.filter((node) => node.checkVisibility()).length),
    0,
  );
  await panel.locator('[data-action="mute"]').click();
  await settle(200);
  assert.deepEqual(sent.at(-1), {
    action: 'mute',
    sessionId: session(tab),
    ticket: `ticket ${session(tab)}`,
    muted: true,
  });
  ok('Apart in Add Tab; no padlock, no control to take, its own title and sound button.');

  // Saved layouts
  await row('demo-2-0').click();
  await settle();
  await page.evaluate(() => {
    document.querySelector('#docking-preset-name').value = 'essai';
    document.querySelector('#docking-save-layout').click();
  });
  await settle(300);
  assert.ok(!JSON.stringify(await read('docking.presets')).includes('browser:free'));
  await page.evaluate(() => {
    document.querySelector('#docking-preset-choice').value = 'essai';
    document.querySelector('#docking-load-layout').click();
  });
  await settle();
  assert.equal(await button.count(), 1);
  await page.evaluate(() => document.querySelector('#docking-reset').click());
  await settle();
  assert.equal(await button.count(), 1);
  assert.deepEqual(ends(), []);
  ok('It is part of no saved layout; loading one, or the default one, leaves it open.');

  // Canvas
  await page.click('#toggle-canvas');
  await settle(1400);
  await row('demo-1-0').click();
  await settle(1400);
  const frame = await page.locator('.canvas-frame').first().boundingBox();
  await page.mouse.click(frame.x + 12, frame.y + frame.height - 12, { button: 'right' });
  assert.deepEqual(
    await menu
      .locator('> *')
      .evaluateAll((all) => all.slice(-3).map((node) => node.innerText || node.tagName)),
    ['Activité', 'HR', 'Navigateur indépendant'],
  );
  await menu.locator('button').last().click();
  await settle();
  const [item] = await placed();
  assert.equal(item.cwd, '', 'floating, even from a frame');
  assert.equal(await page.locator('.canvas-links line').count(), 0);
  const free = page.locator(`.canvas-window[data-item="${item.id}"]`);
  assert.equal(await free.locator('.canvas-window-lock').isVisible(), false);
  await page.evaluate(
    ([sid, tabs]) =>
      say(sid, { tabs, activeTab: 'one', url: tabs[0].url, playing: true, muted: false, generation: 1 }),
    [session(item.tool), [{ ...page1, title: 'Un film' }]],
  );
  await settle(300);
  assert.ok(
    await free.locator('.browser-url input').evaluate((node) => node === document.activeElement),
    'ready for an address',
  );
  assert.equal(await free.locator('.canvas-window-title').innerText(), 'Un film');
  assert.equal(await free.locator('.canvas-window-state').innerText(), 'Lecture audio en cours');
  await row('demo-1-1').click();
  await settle();
  assert.equal(await free.locator('.canvas-window-title').innerText(), 'Un film');
  assert.equal((await placed())[0].tool, item.tool);
  ok('Apart in the menu of the canvas; it floats and ignores the active conversation.');

  // Two connections of the six a page has, whatever the number of browsers and agents
  await page.click('#canvas-fit');
  await settle();
  const conversation = page.locator('.canvas-window:not(.is-tool)').first().locator('.canvas-window-title');
  await conversation.click({ button: 'right' });
  await page.locator('#session-menu [data-action="tool"]').click();
  await menu.locator('button', { hasText: 'Navigateur' }).first().click();
  await settle();
  const c = await page.locator('#canvas').boundingBox();
  await page.mouse.click(c.x + 20, c.y + c.height - 20, { button: 'right' });
  await menu.locator('button').last().click();
  await settle();
  const agents = [0, 1, 2, 3, 4].map((rank) => `demo-1-${rank}`);
  for (const id of agents.slice(2)) {
    await row(id).click();
    await settle(500);
  }
  for (const sessionId of agents)
    await fetch(`${sandbox.url}/api/runs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, cwd: sandbox.projects[1].cwd, message: 'Une réponse longue.' }),
    });
  await page.waitForFunction(
    () => document.querySelectorAll('.canvas-window[data-status="running"]').length === 5,
    null,
    { timeout: 20000 },
  );
  await settle(2500);
  assert.equal(await page.locator('.canvas .browser-panel').count(), 3);
  const load = await page.evaluate(async () => {
    const open = streams
      .filter((stream) => stream.readyState < 2)
      .map((stream) => new URL(stream.url).pathname);
    const start = performance.now();
    await fetch('/api/version');
    return { open: open.sort(), ms: performance.now() - start };
  });
  assert.deepEqual(load.open, ['/api/browser/live-stream', '/api/runs/events']);
  assert.ok(load.ms < 1000, `a plain request took ${Math.round(load.ms)} ms`);
  ok(`Five agents and three browsers hold two connections; a request answers in ${Math.round(load.ms)} ms.`);

  // Out of sight in the other mode, a panel is neither built nor loaded again
  const known = () =>
    page.evaluate(() => {
      const panels = [...document.querySelectorAll('.canvas .browser-panel')];
      window.known ||= panels;
      const watched =
        window.known.length === panels.length &&
        panels.every((panel, index) => panel === window.known[index]);
      return { watched, addresses: panels.map((panel) => panel.querySelector('.browser-url input').value) };
    });
  const before = await known();
  assert.ok(before.addresses.includes(page1.url));
  const mounts = await page.evaluate(() => window.mounts);
  await page.click('#toggle-canvas');
  await settle(1400);
  await page.click('#toggle-canvas');
  await settle(1400);
  assert.deepEqual(await known(), before);
  assert.equal(await page.evaluate(() => window.mounts), mounts);
  // A tab that shows the same page takes it, and gives it back.
  await row('demo-1-0').click();
  await settle();
  await page.click('#toggle-canvas');
  await settle(1400);
  await page.locator('button[data-dock-tab="browser"]').click();
  await settle();
  assert.ok((await page.evaluate(() => window.mounts)) > mounts);
  await page.click('#toggle-canvas');
  await settle(1400);
  assert.deepEqual(await known(), before);
  ok('Back from the other mode, every browser is the same panel, as it was left.');

  // Its window ends it, and nothing else does
  assert.deepEqual(ends(), []);
  const [, second] = await placed();
  await page.click('#canvas-fit');
  await settle();
  const other = page.locator(`.canvas-window[data-item="${second.id}"]`);
  await other.locator('.canvas-window-title').hover();
  await other.locator('.canvas-window-action[aria-label^="Fermer"]').click();
  await settle();
  assert.deepEqual(ends(), [session(second.tool)]);
  assert.deepEqual((await saved()).sort(), [tab, item.tool].sort());
  await page.reload();
  await page.locator('.canvas-window').first().waitFor();
  await settle(1500);
  assert.deepEqual(
    (await placed()).map((each) => each.tool),
    [item.tool],
  );
  await page.click('#toggle-canvas');
  await settle(1400);
  await button.click({ button: 'middle' });
  await settle();
  assert.deepEqual(ends(), [session(second.tool), session(tab)]);
  assert.deepEqual(await saved(), [item.tool]);
  ok('Closing its window or its tab ends it; a reload and both modes do not.');

  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ checks, errors }));
} finally {
  await browser.close();
  await sandbox.close();
  await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
