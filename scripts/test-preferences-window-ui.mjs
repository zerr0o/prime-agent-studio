// Preferences are a window above Studio, whoever opens them: their button, the sync
// status, an update, the notification area or quitting. In the tabs as on the canvas,
// they never take a place in the workspace, nor in the menus that add a tool.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect } from '@playwright/test';
import { launchStudioBrowser } from './fixtures/browser.mjs';
import { mockDesktopUpdates } from './fixtures/desktop-updates.mjs';
import { openDockMenu } from './fixtures/dock-menu.mjs';
import { createCanvasSandbox } from './canvas-sandbox.mjs';

// The exact script that the Windows application runs from its notification area.
const rust = await readFile('src-tauri/src/main.rs', 'utf8');
const raw = rust.match(/"(\(\(\) => \{\{ const shell.*?\}\}\)\(\))"/)?.[1];
assert.ok(raw, 'settings_panel_script source found in main.rs');
const tray = raw
  .replaceAll('{{', '{')
  .replaceAll('}}', '}')
  .replace('{shell:?}', JSON.stringify('http://tauri.localhost/index.html?settings'));

const root = await mkdtemp(join(tmpdir(), 'prime-settings-window-'));
const sandbox = await createCanvasSandbox({ root });
const browser = await launchStudioBrowser();
const errors = [];
const ok = (message) => console.log(`ok - ${message}`);
const { cwd } = sandbox.projects[1];
const group = (id, panels, active) => ({ kind: 'group', id, panels, active });
const split = (id, dir, ratio, first, second) => ({ kind: 'split', id, dir, ratio, first, second });

async function open({ saved = {} } = {}) {
  const context = await browser.newContext({ viewport: { width: 1700, height: 1000 }, locale: 'fr-FR' });
  await mockDesktopUpdates(context, { activeRuns: 2 });
  await context.addInitScript((entries) => {
    for (const [key, value] of Object.entries(entries))
      if (!localStorage.getItem(key)) localStorage.setItem(key, value);
  }, Object.fromEntries(Object.entries(saved).map(([key, value]) => [`prime-studio.${key}`, JSON.stringify(value)])));
  const page = await context.newPage();
  page.on('pageerror', (error) => errors.push(String(error.stack || error)));
  await page.route('**/api/sync', (route) =>
    route.fulfill({
      json: { configured: true, device: 'PC', deviceId: 'pc', color: 'transparent', devices: [], sessionDevices: {},
        sessions: {}, running: false, progress: null, lastSync: null, pending: 0, remoteProjects: [], projectLinks: {} },
    }),
  );
  await page.goto(sandbox.url);
  await page.locator('.session-row').first().waitFor();
  await expect(page.locator('#sync-footer')).toBeVisible();
  return page;
}
const workspace = (page) =>
  page.evaluate(() => ({
    tabs: [...document.querySelectorAll('[data-dock-tab]')].map((tab) => `${tab.dataset.dockTab} ${tab.ariaSelected}`),
    windows: [...document.querySelectorAll('.canvas-window')].map((node) => node.dataset.item),
  }));

try {
  const page = await open();
  const settings = page.locator('#settings-dialog');
  const entries = {
    'the button': ['appearance', () => page.locator('#open-settings').click()],
    'the sync status': ['sync', () => page.locator('#sync-footer').click()],
    'an available update': ['updates', () => page.locator('#update-available').click()],
    'the notification area': ['updates', () => page.evaluate(tray)],
    quitting: ['updates', () => page.evaluate(() => window.dispatchEvent(new Event('studio:quit-request')))],
  };
  const check = async (place) => {
    const before = await workspace(page);
    for (const [name, [category, enter]] of Object.entries(entries)) {
      const said = `${name}, ${place}`;
      await enter();
      await expect(settings, said).toBeVisible();
      await expect(page.locator(`#settings-tab-${category}`), said).toHaveAttribute('aria-selected', 'true');
      if (name === 'quitting') {
        // Agents are running: it asks first, above the Preferences.
        await expect(page.locator('#studio-update-confirm')).toBeVisible();
        await page.locator('#studio-update-cancel').click();
      }
      // A real window: seen, in front of everything, and outside the workspace.
      assert.ok(await settings.evaluate((dialog) => dialog.matches(':modal') && dialog.parentElement === document.body), said);
      const box = await settings.boundingBox();
      const point = [box.x + box.width / 2, box.y + box.height / 2];
      assert.ok(await page.evaluate(([x, y]) => !!document.elementFromPoint(x, y)?.closest('#settings-dialog'), point), said);
      assert.deepEqual(await workspace(page), before, said);
      // Back on the first category for the next one.
      await page.locator('#settings-tab-appearance').click();
      await page.keyboard.press('Escape');
      await expect(settings, said).toBeHidden();
      assert.equal(await page.evaluate(() => document.querySelectorAll('dialog:modal').length), 0, said);
    }
    assert.equal(await page.evaluate(() => window.updateFixture.calls.some(({ command }) => command === 'desktop_quit')), false);
  };
  await page.locator('.session-row[data-session-id="demo-1-0"] .session-select').click();
  await page.evaluate(() => (document.getElementById('update-available').hidden = false));
  await expect(page.locator('#dock-workspace')).toBeVisible();
  await check('in the tabs');
  await openDockMenu(page);
  await page.locator('#docking-context-menu [aria-controls="docking-add-menu"]').hover();
  await expect(page.locator('#docking-add-menu [data-dock-add="roadmap"]')).toBeVisible();
  assert.equal(await page.locator('#docking-add-menu [data-dock-add="preferences"]').count(), 0);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await page.click('#toggle-canvas');
  await page.waitForTimeout(1000);
  await check('on the canvas');
  ok('Every way in opens the same window, on the right category, and leaves the workspace as it was.');

  // Closed then opened at once, the late end of the first one changes nothing.
  await page.locator('#open-settings').click();
  await page.evaluate((script) => {
    document.getElementById('settings-dialog').close();
    window.eval(script);
  }, tray);
  await page.waitForTimeout(300);
  await expect(settings).toBeVisible();
  await page.keyboard.press('Escape');
  ok('Reopened right after closing, it stays.');
  await page.context().close();

  // An older Studio let Preferences take a tab, a pane of their own and a window of the canvas.
  const talk = (sessionId, x) => ({ id: `i-${sessionId}`, type: 'conversation', cwd, sessionId, x, y: 0, w: 700, h: 800 });
  const old = await open({
    saved: {
      'docking.layout': {
        version: 4,
        enabled: true,
        root: split('main', 'row', 0.6,
          group('talks', ['conversation', 'preferences'], 'preferences'),
          split('side', 'column', 0.4, group('alone', ['tool:preferences:v1'], 'tool:preferences:v1'), group('tools', ['files', 'roadmap'], 'files')),
        ),
      },
      'docking.tools': {
        version: 1,
        entries: ['roadmap', 'session', 'agents', 'files', 'preferences', 'tool:preferences:v1', 'tool:preferences:v2'].map((id) => ({ id, locked: false, target: null })),
      },
      canvas: {
        version: 1,
        open: false,
        projects: [{ cwd, x: 0, y: 0 }],
        items: [talk('demo-1-3', 0), { id: 'prefs', type: 'tool', tool: 'tool:preferences:v2', cwd: '', x: 900, y: 0, w: 860, h: 740 }],
      },
    },
  });
  await expect(old.locator('[data-dock-tab]')).toHaveCount(3);
  assert.deepEqual((await workspace(old)).tabs, ['conversation true', 'files true', 'roadmap false']);
  await expect(old.locator('.toast')).toHaveCount(0);
  // No padlock was closed by the change: the tools still follow the active conversation.
  assert.deepEqual(await old.locator('[data-dock-lock]').evaluateAll((all) => all.map((lock) => lock.ariaPressed)), ['false', 'false']);
  await old.locator('[data-dock-tab="roadmap"]').click();
  await old.click('#toggle-canvas');
  await old.waitForTimeout(1000);
  assert.ok((await workspace(old)).windows.includes('i-demo-1-3'));
  assert.ok(!(await workspace(old)).windows.includes('prefs'));
  assert.doesNotMatch(await old.evaluate(() => localStorage.getItem('prime-studio.docking.layout') + localStorage.getItem('prime-studio.canvas')), /preferences/);
  ok('A workspace saved with Preferences in it comes back without them, and with everything else.');
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  await sandbox.close();
  await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
