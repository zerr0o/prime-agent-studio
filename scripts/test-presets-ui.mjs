// Real UI, disposable project, inert runtime. No credentials or paid requests.
import assert from 'node:assert/strict';
import { expect } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createDefaultLayout } from '../public/docking-layout.js';
import { createIsolatedApp } from './fixtures/isolated-app.mjs';
import { launchStudioBrowser } from './fixtures/browser.mjs';

const ids = ['fixture/analyse', 'fixture/code', 'fixture/revue'];
const models = ids.map((id, i) => ({ id, name: ['Analyse', 'Code', 'Revue'][i], provider: 'fixture',
  availability: 'available', reasoning: true, thinkingLevels: ['low', 'medium', 'high'] }));
let starts = 0;
const f = await createIsolatedApp({ prefix: 'studio-presets-ui-',
  runtime: { async getStatus() { return { available: true, version: 'fixture' }; },
    async getModels() { return { models, configuredProviders: ['fixture'], default: { model: ids[0], thinking: 'medium' } }; },
    async start() { starts++; throw Error('Unexpected run'); }, async close() {} },
  seed: ({ dataDir }) => writeFile(join(dataDir, 'subagent-defaults.json'), JSON.stringify({
    version: 1, revision: '', projects: {}, global: { model: ids[0], thinking: 'medium' },
  })),
});
await f.app.store.project({ cwd: f.cwd }, true);
await mkdir('.local', { recursive: true });
let browser;
try {
  browser = await launchStudioBrowser();
  const context = await browser.newContext({ locale: 'fr-FR', colorScheme: 'dark', deviceScaleFactor: 2, viewport: { width: 1440, height: 960 } });
  await context.addInitScript((layout) => localStorage.setItem('prime-studio.docking.layout', JSON.stringify(layout)),
    { ...createDefaultLayout(), enabled: false });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const shot = (name) => page.screenshot({ path: `.local/b9-presets-${name}.png` });
  await page.goto(f.url);
  const card = (key) => page.locator(`#welcome [data-preset="${key}"]`);
  const form = page.locator('#preset-form'), rows = page.locator('#preset-list .preset-row');
  const closeEditor = async () => {
    await page.locator('#model-config-dialog [data-close-dialog]').click();
    await page.locator('#settings-dialog .settings-actions [data-close-dialog]').click();
  };
  await expect(card('default')).toHaveAttribute('aria-pressed', 'true');
  await card('create').focus(); await page.keyboard.press('Enter');
  await expect(page.locator('#preset-settings')).toBeFocused();
  await page.locator('#preset-add').click();
  await page.locator('#preset-name').fill('Développement');
  for (const [level, id, think] of [['main', ids[1], 'high'], ['level2', ids[2], 'medium'], ['level3', ids[0], 'low']]) {
    await page.locator(`#preset-${level}-model`).click();
    await page.locator(`[data-model-id="${id}"] .model-choice`).click();
    await page.locator(`#preset-${level}-thinking`).selectOption(think);
  }
  await shot('edition');
  await form.locator('.preset-actions button').click();
  await expect(rows).toHaveCount(1);
  await rows.first().getByRole('button', { name: /Modifier/ }).click();
  await page.locator('#preset-name').fill('Revue de code');
  await form.locator('.preset-actions button').click();
  await expect(rows.first()).toContainText('Revue de code');
  await closeEditor();
  await page.locator('#composer').fill('Brouillon');
  await card('0').click();
  await expect(card('0')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#model-select')).toHaveValue(ids[1]);
  await expect(page.locator('#thinking-select')).toHaveValue('high');
  await expect(page.locator('#composer')).toHaveValue('Brouillon');
  const project = () => fetch(`${f.url}/api/project-subagent-defaults?cwd=${encodeURIComponent(f.cwd)}`).then((res) => res.json());
  assert.deepEqual((await project()).project, { model: ids[2], thinking: 'medium', level3: { model: ids[0], thinking: 'low' } });
  await shot('conversation');
  await page.locator('#inspector-tab-agents').click();
  const scope = page.locator('#project-subagent-settings .subagent-scope');
  await expect(scope).toHaveValue('project');
  await expect(page.locator('#project-subagent-level3-thinking')).toHaveValue('low');
  await card('default').click();
  await expect(card('default')).toHaveAttribute('aria-pressed', 'true');
  await expect(scope).toHaveValue('global');
  assert.equal((await project()).project, null);
  await expect(page.locator('#thinking-select')).toHaveValue('medium');
  await expect(page.locator('#model-select')).toHaveValue(ids[0]);
  await page.reload();
  await expect(card('0')).toContainText('Revue de code');
  // Card shows main → level 2 → level 3 models, top to bottom.
  await expect(card('0').locator('.preset-chain > span:not(.preset-chain-arrow)')).toHaveText(['Code', 'Revue', 'Analyse']);
  await expect(card('0').locator('.preset-chain-arrow')).toHaveCount(2);
  await card('create').click();
  for (const name of ['Exploration', 'Documentation', 'Analyse']) {
    await page.locator('#preset-add').click(); await page.locator('#preset-name').fill(name);
    await form.locator('.preset-actions button').click(); await expect(rows.filter({ hasText: name })).toHaveCount(1);
  }
  await expect(page.locator('#preset-add')).toBeHidden();
  await closeEditor();
  await expect(card('create')).toHaveCount(0);
  await page.locator('#open-settings').click(); await page.locator('#settings-tab-models').click();
  await page.locator('#open-model-config').click();
  page.once('dialog', (dialog) => dialog.accept());
  await rows.last().getByRole('button', { name: /Supprimer/ }).click();
  await expect(rows).toHaveCount(3);
  await closeEditor(); await expect(card('create')).toBeVisible();
  await page.route('**/api/bootstrap*', async (route) => {
    const response = await route.fetch(), body = await response.json();
    body.preferences.readOnly = true; await route.fulfill({ response, json: body });
  });
  await page.reload(); await expect(page.locator('#welcome .preset-grid')).toBeHidden();
  assert.equal(starts, 0); assert.deepEqual(errors, []);
  console.log('Presets: create/edit/delete, four-card limit, popup focus, project levels, global reset, read-only, no send OK.');
} finally { await browser?.close(); await f.close(); }
