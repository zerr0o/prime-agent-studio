// Isolated desktop acceptance: real dock add-tab menu, live sidebar data and instance state.
import { expect } from '@playwright/test';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createApp } from '../server.mjs';
import { createDefaultLayout } from '../public/docking-layout.js';
import { launchStudioBrowser } from './fixtures/browser.mjs';

const dir = await mkdtemp(join(tmpdir(), 'prime-studio-explorer-'));
const studio = join(dir, 'Atelier'), docs = join(dir, 'Documentation'), sessionDir = join(dir, 'sessions');
for (const path of [studio, docs, sessionDir]) await mkdir(path);
const stamp = new Date().toISOString();
const conversations = [
  ['review', studio, 'Relire la navigation'], ['release', studio, 'Préparer la livraison'],
  ['guide', docs, 'Vérifier le guide utilisateur'], ['notes', docs, 'Notes de version'],
];
for (const [id, cwd, title] of conversations) {
  await writeFile(join(sessionDir, `${id}.jsonl`), [
    { type: 'session', id, cwd, timestamp: stamp },
    { type: 'message', id: `m-${id}`, parentId: null, timestamp: stamp, message: { role: 'user', content: title } },
  ].map((line) => JSON.stringify(line)).join('\n') + '\n');
}
const app = createApp({ initialCwd: studio, agentHome: join(dir, 'agent'), dataDir: join(dir, 'data'), sessionDir,
  runtime: { getStatus: async () => ({ available: true, version: 'fixture' }), getModels: async () => ({ models: [{ id: 'fixture/demo', name: 'Demo', provider: 'fixture' }], default: { model: 'fixture/demo' } }), async close() {} } });
let browser;
try {
  await app.store.project({ cwd: studio, color: '#8b5cf6', pinned: true }, true);
  await app.store.project({ cwd: docs, color: '#16a34a', pinned: true });
  for (const [id, , title] of conversations) await app.store.patchSession({ id, title });
  const define = async (kind, label, color) => (await app.store.editTags({ kind, label, color })).id;
  const product = await define('category', 'Produit', '#8b5cf6');
  const guide = await define('category', 'Guides', '#16a34a');
  const review = await define('tag', 'Relecture', '#3b82f6');
  const ship = await define('tag', 'Livraison', '#d97706');
  for (const [cwd, id] of [[studio, product], [docs, guide]]) await app.store.editTags({ kind: 'project', cwd, id });
  for (const [sessionId, id] of [['review', review], ['release', ship], ['guide', review], ['guide', ship]])
    await app.store.editTags({ kind: 'session', sessionId, id, checked: true });
  await new Promise((ok) => app.server.listen(0, '127.0.0.1', ok));
  browser = await launchStudioBrowser();
  const ctx = await browser.newContext({ locale: 'fr-FR', deviceScaleFactor: 2, colorScheme: 'dark', viewport: { width: 1440, height: 800 } });
  const layout = createDefaultLayout();
  await ctx.addInitScript((doc) => {
    if (!localStorage.getItem('prime-studio.docking.layout')) localStorage.setItem('prime-studio.docking.layout', JSON.stringify(doc));
  }, { ...layout, enabled: true, root: { ...layout.root, ratio: 0.5 } });
  const page = await ctx.newPage();
  page.setDefaultTimeout(7500);
  const errors = []; page.on('pageerror', (err) => { errors.push(err.message); console.error(err.message); });
  let readOnly = false;
  await page.route('**/api/bootstrap*', async (route) => {
    const response = await route.fetch(); const body = await response.json();
    body.preferences = { ...body.preferences, readOnly }; await route.fulfill({ response, json: body });
  });
  await page.goto(`http://127.0.0.1:${app.server.address().port}`);
  for (const id of ['conversation', 'roadmap']) {
    await page.locator(`button[data-dock-tab="${id}"]`).click({ button: 'right' });
    await page.locator('#docking-context-menu .dock-menu-submenu').first().hover();
    await page.locator('#docking-add-menu [data-dock-add="explorer"]').click();
  }
  const left = page.locator('[data-explorer="explorer"]'), right = page.locator('[data-explorer^="tool:explorer:"]');
  await expect(left).toBeVisible(); await expect(right).toBeVisible();
  const toggle = (panel, key) => panel.locator('summary').filter({ hasText: key });
  const check = (panel, label) => panel.getByRole('checkbox', { name: label, exact: true });
  await toggle(left, 'Catégories').click(); await check(left, 'Produit').check(); await page.keyboard.press('Escape');
  await toggle(right, 'Tags').click(); await check(right, 'Relecture').check(); await check(right, 'Livraison').check();
  await expect(right.locator('.session-row')).toHaveCount(3);
  await right.getByRole('radio', { name: 'Tous' }).check(); await page.keyboard.press('Escape');
  await expect(right.locator('.session-title')).toHaveText('Vérifier le guide utilisateur');
  await expect(left.locator('.project-label')).toHaveText('Atelier');
  await expect(left.locator('.session-row')).toHaveCount(2);
  await expect(page.locator('.explorer-panel :is(.project-drag-handle,.session-drag-handle)')).toHaveCount(0);
  await expect(page.locator('[data-dock-lock*="explorer"]')).toHaveCount(0);
  await mkdir(resolve('.local'), { recursive: true });
  const shot = (name) => page.screenshot({ path: resolve(`.local/b9-explorer-${name}.png`), animations: 'disabled' });
  await shot('instances');
  await toggle(left, 'Catégories').click(); await shot('categories'); await page.keyboard.press('Escape');
  await toggle(right, 'Tags').click(); await shot('tags'); await page.keyboard.press('Escape');
  await page.reload();
  await expect(left.locator('.project-label')).toHaveText('Atelier');
  await expect(right.locator('.session-title')).toHaveText('Vérifier le guide utilisateur');
  // Re-tag in the left instance. The other filtered instance updates without a reload.
  const row = left.locator('[data-session-id="review"]');
  await row.click({ button: 'right' }); await page.locator('#session-tag-choices').click();
  await page.locator('#session-tag-list').getByRole('menuitemcheckbox', { name: 'Livraison' }).click();
  await expect(right.locator('.session-row')).toHaveCount(2); await page.keyboard.press('Escape');
  await left.locator('.project-row').click({ button: 'right' }); await expect(page.locator('#project-menu')).toBeVisible();
  await page.keyboard.press('Escape');
  readOnly = true; await page.reload();
  await expect(right.locator('.session-row')).toHaveCount(2); await expect(right.locator('.session-more')).toHaveCount(0);
  await right.locator('[data-session-id="guide"] .session-select').click();
  await expect(page.locator('#session-list [data-session-id="guide"] .session-select')).toHaveAttribute('aria-current', 'page');
  expect(errors).toEqual([]);
  console.log('PASS Explorer: two dock instances, category and any/all filters, persistence, shared context menus, live edits, read-only and dark 2x screenshots.');
} finally { await browser?.close(); await app.close(); await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
