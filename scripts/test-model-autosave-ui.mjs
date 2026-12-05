// Isolated Studio on an ephemeral port. No provider traffic or real key values.
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { expect } from '@playwright/test';
import { createDefaultLayout } from '../public/docking-layout.js';
import { createIsolatedApp } from './fixtures/isolated-app.mjs';
import { launchStudioBrowser } from './fixtures/browser.mjs';

const f = await createIsolatedApp({ prefix: 'studio-autosave-', runtime: {
  async getStatus() { return { available: true, version: 'fixture' }; },
  async getModels() { return { models: [], configuredProviders: [] }; }, async close() {},
} });
let browser;
try {
  await mkdir('.local', { recursive: true });
  browser = await launchStudioBrowser();
  const page = await browser.newPage({ locale: 'fr-FR', colorScheme: 'dark', deviceScaleFactor: 2, viewport: { width: 1440, height: 1000 } });
  await page.addInitScript((layout) => localStorage.setItem('prime-studio.docking.layout', JSON.stringify(layout)), { ...createDefaultLayout(), enabled: false });
  const errors = [], posts = [];
  page.on('pageerror', (error) => { errors.push(error.message); console.error(error.message); });
  const field = (id) => page.locator('#custom-model-' + id);
  const dialog = page.locator('#model-config-dialog'), status = page.locator('#model-autosave-status');
  const api = (path) => fetch(f.url + path).then((r) => r.json());
  const models = async () => (await api('/api/model-config')).models;
  await page.goto(f.url);
  await expect(page.locator('#studio-version')).not.toBeEmpty();
  await page.locator('#open-settings').click(); await page.locator('#settings-tab-models').click();
  await page.locator('#open-model-config').click(); await page.locator('#add-custom-model').click();
  await expect(dialog.getByRole('button', { name: /^(Enregistrer|Annuler|Save|Cancel)$/i, includeHidden: true })).toHaveCount(0);
  await field('provider').fill('atelier'); await field('id').fill('modele'); await field('name').fill('Modèle de test');
  await field('url').fill('https://studio.example/v1'); await field('credential').fill('incorrect');
  await expect(field('credential')).toHaveAttribute('aria-invalid', 'true');
  await expect(page.locator('#model-config-error')).toBeVisible();
  assert.deepEqual(await models(), []);
  // Hold the first network response while changing identity and closing with Escape.
  let release;
  const hold = new Promise((resolve) => { release = resolve; });
  await page.route('**/api/model-config', async (route) => {
    if (route.request().method() === 'POST') {
      posts.push(route.request().postDataJSON());
      if (posts.length === 1) await hold;
    }
    await route.continue();
  });
  await field('credential').fill('ATELIER_KEY'); await expect.poll(() => posts.length).toBe(1);
  await field('id').fill('renomme'); await field('reasoning').check();
  await field('name').fill('Atelier rédaction'); await page.keyboard.press('Escape');
  await expect(dialog).not.toBeVisible(); assert.equal(posts.length, 1);
  release();
  await page.locator('#open-model-config').click();
  await expect(page.locator('#custom-model-list')).toContainText('Atelier rédaction');
  const saved = await models(); assert.equal(saved.length, 1); assert.equal(saved[0].id, 'renomme'); assert.equal(saved[0].reasoning, true);
  assert.equal(posts[1].original.id, 'modele');
  await page.locator('#default-subagent-thinking').selectOption('medium');
  await expect(status).toHaveAttribute('data-state', 'saved');
  await dialog.screenshot({ path: '.local/b9-autosave-models.png' });
  await page.locator('#preset-add').click(); await page.locator('#preset-name').fill('Rédaction');
  await page.keyboard.press('Escape'); await expect(dialog).not.toBeVisible();
  await expect.poll(async () => (await api('/api/studio-preferences')).presets[0]?.name).toBe('Rédaction');
  // Another device renames the preset while this editor still has the old revision.
  await page.locator('#open-model-config').click();
  await page.locator('#preset-list .preset-row button').first().click();
  const prefs = await api('/api/studio-preferences');
  const external = await fetch(f.url + '/api/studio-preferences', { method: 'PATCH',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ revision: prefs.revision, presets: [{ ...prefs.presets[0], name: 'Équipe' }] }),
  });
  assert.ok(external.ok);
  await page.locator('#preset-name').fill('Copie obsolète');
  await expect(status).toHaveAttribute('data-state', 'error');
  assert.equal((await api('/api/studio-preferences')).presets[0].name, 'Équipe');
  await page.locator('#preset-form .preset-actions button').click();
  await expect(page.locator('#preset-list')).toContainText('Équipe');
  await page.keyboard.press('Escape');
  await page.locator('#settings-tab-tools').click(); await page.locator('#voice-provider').selectOption('groq');
  const voice = page.locator('#voice-settings'); await expect(page.locator('#voice-groq-model')).toBeVisible();
  const widths = () => voice.locator('select:visible').evaluateAll((els) => els.map((el) => { const r = el.getBoundingClientRect(); return [r.left, r.width]; }));
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 1000 });
    const rects = await widths(); assert.equal(rects.length, 3);
    rects.forEach((rect) => assert.deepEqual(rect, rects[0])); assert.ok(rects[0][0] + rects[0][1] <= width);
    if (width === 1440) await voice.screenshot({ path: '.local/b9-autosave-voice.png' });
  }
  assert.deepEqual(errors, []); console.log('Model autosave, inline validation, ordered rename, fast close/reopen, preset flush, responsive voice selects OK.');
} finally { await browser?.close(); await f.close(); }
