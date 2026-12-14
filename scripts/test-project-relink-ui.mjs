// Focused relink acceptance: a project folder that moved keeps its conversation
// usable. The missing-folder notice lives INSIDE the conversation
// (.project-relink, above the conversation scroller), never in the global
// banner; its button opens the folder picker; a cancelled pick changes nothing;
// a successful pick clears the notice while the SAME session stays attached
// with its draft intact.
// Isolated temp app, injected directory picker, no user data, no provider.
import { expect } from '@playwright/test';
import { launchStudioBrowser } from './fixtures/browser.mjs';
import { createIsolatedApp } from './fixtures/isolated-app.mjs';
import { mkdir, rename, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const MOVED = 'Capteurs';
const MOVED_TARGET = 'Capteurs-deplace';
const sessionEntries = (id, cwd, title) => {
  const timestamp = new Date(Date.now() - 3600000).toISOString();
  return (
    [
      { type: 'session', id, cwd, timestamp },
      {
        type: 'message',
        id: `${id}-u`,
        parentId: null,
        timestamp,
        message: { role: 'user', content: title, timestamp },
      },
      {
        type: 'message',
        id: `${id}-a`,
        parentId: `${id}-u`,
        timestamp,
        message: { role: 'assistant', content: 'Mesures conservées.', stopReason: 'stop', timestamp },
      },
    ]
      .map((entry) => JSON.stringify(entry))
      .join('\n') + '\n'
  );
};

// The injected picker replaces the PowerShell chooser: `pickResult` drives the
// next answer ({ cwd: null } is the user cancelling, like the real helper).
let pickResult = { cwd: null };
let pickCalls = 0;
const fixture = await createIsolatedApp({
  prefix: 'prime-studio-relink-ui-',
  cwdName: 'Atelier',
  extraDirs: [MOVED],
  runtime: {
    getStatus: async () => ({ available: true, version: 'fixture' }),
    getModels: async () => ({
      models: [{ id: 'fixture/demo', name: 'Demo', provider: 'fixture' }],
      default: { model: 'fixture/demo' },
    }),
    async close() {},
  },
  appOptions: {
    directoryPicker: {
      async pick() {
        pickCalls++;
        return pickResult;
      },
      close() {},
    },
  },
  async seed({ temp, cwd, sessionDir }) {
    await writeFile(join(sessionDir, 'atelier.jsonl'), sessionEntries('atelier-1', cwd, 'Projet sain'));
    await writeFile(
      join(sessionDir, 'capteurs.jsonl'),
      sessionEntries('capteurs-1', join(temp, MOVED), 'Calibrer les capteurs déplacés'),
    );
  },
});
const movedFrom = join(fixture.temp, MOVED);
const movedTo = join(fixture.temp, MOVED_TARGET);
await fixture.app.store.project({ cwd: movedFrom, pinned: true });
await fixture.app.store.project({ cwd: fixture.cwd, pinned: true });
// The folder moves only after registration: the project is missing while its
// conversation still points at the old path.
await rename(movedFrom, movedTo);

// Contract under test: POST /api/projects/relink { cwd, newCwd } -> { cwd }.

const overview = async () => (await (await fetch(fixture.url + '/api/bootstrap')).json()).projects;

const errors = [];
const checks = [];
let browser;
try {
  browser = await launchStudioBrowser({ channel: 'chrome' });
  const context = await browser.newContext({ locale: 'fr-FR', viewport: { width: 1440, height: 960 } });
  const page = await context.newPage();
  page.on('pageerror', (error) => errors.push(error.message));
  // The picker preference is Windows-only server-side; the UI path is the same
  // everywhere, so the flag is forced to keep this test platform independent.
  await page.route('**/api/bootstrap*', async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    body.preferences = { ...body.preferences, directoryPicker: true };
    await route.fulfill({ response, json: body });
  });
  const relinkCalls = [];
  await page.route('**/api/projects/relink', async (route) => {
    const body = JSON.parse(route.request().postData() || '{}');
    relinkCalls.push(body);
    return route.continue();
  });
  await page.goto(fixture.url);

  const project = (name) =>
    page.locator('.project-entry').filter({ has: page.locator('.project-label', { hasText: name }) });
  // The notice is rendered per conversation: the primary view keeps a hidden
  // copy in the classic column while docked, so only the visible one counts.
  const banner = page.locator('.project-relink:visible');
  const relinkButton = banner.locator('button');
  const globalBanner = page.locator('#global-banner');
  // The focused conversation owns its composer: its own pane in the docked
  // workspace, #composer in classic/mobile (see test-project-navigation-ui).
  const focusedView = () =>
    page.evaluate(() => {
      const tab = document.querySelector('.dock-tab.is-conversation.is-focused');
      return tab && tab.offsetParent ? tab.dataset.dockTab : 'conversation';
    });
  const paneNode = async (id, role) => {
    const view = await focusedView();
    return view === 'conversation'
      ? page.locator('#' + id)
      : page.locator(`.cvw-shell[data-view="${view}"] [data-cvw="${role}"]`);
  };
  const composer = () => paneNode('composer', 'composer');
  const sendButton = () => paneNode('send-button', 'send');
  const placement = () =>
    page.evaluate(() => {
      const el = [...document.querySelectorAll('.project-relink')].find((node) => node.offsetParent);
      if (!el) return null;
      return {
        text: (el.textContent || '').trim(),
        inConversation: !!el.closest('.conversation-column, .cvw-shell'),
        beforeScroller: !!el.nextElementSibling?.classList.contains('conversation-scroll'),
        inGlobalBanner: !!el.closest('#global-banner'),
        inSidebar: !!el.closest('#sidebar'),
        inHeader: !!el.closest('.workspace-header, .app-header, header'),
        buttons: el.querySelectorAll('button').length,
      };
    });

  // A conversation in a healthy project shows no relink notice.
  const healthy = project('Atelier');
  await expect(healthy.locator('[data-session-id="atelier-1"]')).toBeVisible();
  await healthy.locator('[data-session-id="atelier-1"] .session-select').click();
  await expect(page.locator('#header-session')).toContainText('Projet sain');
  await expect(banner).toHaveCount(0);
  checks.push('Aucune bannière de relink dans une conversation dont le dossier existe');

  // Opening the conversation of the missing project: exactly one notice, inside
  // the conversation, above its scroller, and no global banner.
  const moved = project(MOVED);
  await expect(moved.locator('.project-row')).toBeVisible();
  if (!(await moved.locator('[data-session-id="capteurs-1"]').isVisible()))
    await moved.locator('.project-toggle').click();
  await moved.locator('[data-session-id="capteurs-1"] .session-select').click();
  await expect(page.locator('#header-session')).toContainText('Calibrer les capteurs');
  await expect(banner).toHaveCount(1);
  await expect(banner).toBeVisible();
  await expect(globalBanner).toBeHidden();
  const where = await placement();
  expect(where).toMatchObject({
    inConversation: true,
    beforeScroller: true,
    inGlobalBanner: false,
    inSidebar: false,
    inHeader: false,
    buttons: 1,
  });
  // Translated copy, never a raw key.
  expect(where.text).toContain('introuvable');
  expect(where.text).not.toMatch(/projects\.[a-zA-Z]+/);
  await expect(relinkButton).toBeEnabled();
  await expect(relinkButton).toHaveText('Choisir le nouveau dossier');
  await expect(await sendButton()).toBeDisabled();
  checks.push('Dossier manquant: une bannière .project-relink dans la conversation, aucune bannière globale');

  // A cancelled pick changes nothing: same conversation, same notice, no call.
  await (await composer()).fill('Brouillon à conserver pendant le relink');
  pickResult = { cwd: null };
  await relinkButton.click();
  await expect.poll(() => pickCalls).toBe(1);
  await expect(banner).toHaveCount(1);
  await expect(relinkButton).toBeEnabled();
  await expect(globalBanner).toBeHidden();
  await expect(page.locator('#header-session')).toContainText('Calibrer les capteurs');
  expect(relinkCalls).toEqual([]);
  expect((await overview()).some((p) => p.cwd === movedFrom && p.exists === false)).toBe(true);
  checks.push('Annulation du sélecteur: aucun appel de relink, bannière et conversation inchangées');

  // A successful pick relinks the project and keeps the same session attached.
  await mkdir(resolve('test-results'), { recursive: true });
  await page.screenshot({ path: resolve('test-results/project-relink-missing.png'), animations: 'disabled' });
  pickResult = { cwd: movedTo };
  await relinkButton.click();
  await expect.poll(() => pickCalls).toBe(2);
  await expect.poll(() => relinkCalls, { timeout: 10000 }).toEqual([{ cwd: movedFrom, newCwd: movedTo }]);
  await expect(banner).toHaveCount(0);
  await expect(globalBanner).toBeHidden();
  await expect(page.locator('#header-session')).toContainText('Calibrer les capteurs');
  await expect(page.locator('[data-session-id="capteurs-1"].active')).toHaveCount(1);
  await expect(await composer()).toHaveValue('Brouillon à conserver pendant le relink');
  await expect(await sendButton()).toBeEnabled();
  const after = await overview();
  const relinked = after.find((p) => p.cwd === movedTo);
  expect(relinked?.exists).not.toBe(false);
  expect(after.some((p) => p.cwd === movedFrom)).toBe(false);
  expect(relinked.sessions.some((s) => s.id === 'capteurs-1')).toBe(true);
  await page.screenshot({ path: resolve('test-results/project-relink-done.png'), animations: 'disabled' });
  checks.push('Nouveau dossier choisi: bannière effacée, même session attachée, brouillon conservé');

  expect(errors).toEqual([]);
  console.log(JSON.stringify({ passed: true, checks }));
} finally {
  await browser?.close();
  await fixture.close();
}
