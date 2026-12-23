// Real UI, disposable project, inert runtime. No credentials or paid requests.
import assert from 'node:assert/strict';
import { expect } from '@playwright/test';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createDefaultLayout } from '../public/docking-layout.js';
import { createIsolatedApp } from './fixtures/isolated-app.mjs';
import { launchStudioBrowser } from './fixtures/browser.mjs';

const model = { id: 'fixture/main', name: 'Analyse', provider: 'fixture', availability: 'available', reasoning: true, thinkingLevels: ['low', 'medium', 'high'] };
const starts = [];
let agentHome;
// Same source as the engine catalogue: the native settings file.
const defaultThinking = () => readFile(join(agentHome, 'settings.json'), 'utf8')
  .then((raw) => JSON.parse(raw).defaultThinkingLevel, () => undefined).then((level) => level || 'medium');
const f = await createIsolatedApp({ prefix: 'studio-skills-ui-',
  runtime: { async getStatus() { return { available: true, version: 'fixture' }; },
    async getModels() { return { models: [model], configuredProviders: ['fixture'], default: { model: model.id, thinking: await defaultThinking() } }; },
    async start(input) { starts.push(input); return { done: new Promise(() => {}), async cancel() {} }; }, async close() {} },
  seed: (paths) => {
    agentHome = paths.agentHome;
    return writeFile(join(paths.dataDir, 'subagent-defaults.json'), JSON.stringify({
      version: 1, revision: '', projects: {}, global: { model: model.id, thinking: 'medium' },
    }));
  },
});
await f.app.store.project({ cwd: f.cwd }, true);
const skill = (name, description, extra = {}) => ({ name: `skill:${name}`, description, source: 'skill', supported: true, explicitOnly: false, builtin: false,
  sourceInfo: { scope: 'user', path: `C:/Users/demo/.prime/agent/skills/${name}/SKILL.md` }, ...extra });
const commands = [
  skill('antialgorithm', 'Stops the safe, average, comfortable pick that AI reaches for first.'),
  skill('critic-it', 'Méthode courte de critique et d’amélioration de la tâche en cours.'),
  skill('high-end-review', 'Boucle de critique indépendante et de correction jusqu’à un niveau professionnel.'),
  skill('ponytail', 'Forces the laziest solution that actually works, simplest, shortest, most minimal.'),
  skill('supabase', 'Use when doing any task involving Supabase: database, auth, edge functions, storage.'),
  skill('release-notes', 'Writes the release notes of this project.', { sourceInfo: { scope: 'project', path: 'C:/demo/.prime/agent/skills/release-notes/SKILL.md' } }),
  skill('explicit-only', 'Never listed.', { explicitOnly: true }),
  skill('edit', 'Engine skill.', { builtin: true }),
];
await mkdir('.local', { recursive: true });
let browser;
try {
  browser = await launchStudioBrowser();
  const open = async (options) => {
    const context = await browser.newContext({ locale: 'fr-FR', colorScheme: 'dark', deviceScaleFactor: 2, viewport: { width: 1440, height: 960 }, ...options });
    await context.addInitScript((layout) => localStorage.setItem('prime-studio.docking.layout', JSON.stringify(layout)), { ...createDefaultLayout(), enabled: false });
    await context.route('**/api/commands?*', (route) => route.fulfill({ json: { commands, diagnostics: [] } }));
    const page = await context.newPage();
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(f.url);
    return page;
  };
  const errors = [];
  const page = await open();
  const shot = (name, target = page) => target.screenshot({ path: `.local/skills-${name}.png` });
  const dialog = page.locator('#skills-dialog'), rows = dialog.locator('.skill-row'), status = page.locator('#skills-status');
  const button = page.locator('#welcome .welcome-skills');
  const box = (name) => dialog.locator(`input[value="${name}"]`);
  const apply = () => page.locator('#skills-apply').click();

  // New conversation.
  await expect(button).toHaveText('Tous les skills');
  await shot('welcome');
  await button.focus(); await page.keyboard.press('Enter');
  await expect(rows).toHaveCount(6);
  await expect(page.locator('#skills-search')).toBeFocused();
  await expect(dialog.locator('.model-group-title')).toHaveText(['Projet', 'Globaux']);
  await expect(status).toHaveText(/^6 sur 6 · ≈/);
  await expect(page.locator('#skills-inherit-row')).toBeHidden();
  await page.locator('#skills-search').fill('METHODE');
  await expect(rows).toHaveCount(1);
  await page.locator('#skills-check-none').click();
  await page.locator('#skills-search').fill('');
  await expect(box('critic-it')).not.toBeChecked();
  await rows.filter({ hasText: 'supabase' }).click();
  await expect(status).toHaveText(/^4 sur 6 · ≈/);
  await shot('dialog');
  await page.keyboard.press('Escape');
  await expect(button).toHaveText('Tous les skills');
  await button.click();
  await box('critic-it').uncheck(); await box('supabase').uncheck();
  await apply();
  await expect(button).toBeFocused();
  await expect(button).toHaveText('4 skills');
  await page.reload();
  await expect(button).toHaveText('4 skills');
  await button.click(); await page.locator('#skills-check-all').click(); await apply();
  await expect(button).toHaveText('Tous les skills');

  // Defaults of the main agent: model, thinking level and skills.
  await page.locator('#welcome [data-preset="create"]').click();
  await expect(page.locator('#default-main-skills')).toHaveText('Tous les skills');
  await page.locator('#default-main-skills').click();
  await box('supabase').uncheck(); await apply();
  await expect(page.locator('#default-main-skills')).toHaveText('5 skills');
  await page.locator('#default-main-thinking').selectOption('high');
  await expect(page.locator('#default-main-thinking')).toBeEnabled();
  await expect(page.locator('#default-main-thinking')).toHaveValue('high');
  await page.locator('#default-main-model').scrollIntoViewIfNeeded();
  await shot('defaults');
  // The skill list of a preset can follow this default.
  await page.locator('#preset-add').click();
  await expect(page.locator('#preset-main-skills')).toHaveText('Par défaut');
  await page.locator('#preset-form .preset-actions button').click();
  await page.locator('#model-config-dialog [data-close-dialog]').click();
  await page.locator('#settings-dialog .settings-actions [data-close-dialog]').click();
  // An explicit choice made before wins over the new default, until Default is applied.
  await expect(button).toHaveText('Tous les skills');
  await page.locator('#welcome [data-preset="default"]').click();
  await expect(button).toHaveText('5 skills');
  await expect(page.locator('#thinking-select')).toHaveValue('high');
  await expect(page.locator('#welcome [data-preset="default"]')).toHaveAttribute('aria-pressed', 'true');

  // Presets: one selection per level.
  await page.locator('#welcome [data-preset="create"]').click();
  await page.locator('#preset-add').click();
  await page.locator('#preset-name').fill('Léger');
  await page.locator('#preset-main-skills').click();
  await expect(page.locator('#skills-inherit')).toBeChecked();
  await page.locator('#skills-inherit').uncheck();
  await page.locator('#skills-check-none').click(); await box('ponytail').check(); await apply();
  await expect(page.locator('#preset-main-skills')).toHaveText('1 skill');
  await expect(page.locator('#preset-level2-skills')).toHaveText('Hériter de l’agent principal');
  await page.locator('#preset-level2-skills').click();
  await expect(page.locator('#skills-inherit')).toBeChecked();
  await expect(box('ponytail')).toBeDisabled();
  await shot('inherit');
  await page.locator('#skills-inherit').uncheck();
  await page.locator('#skills-check-none').click(); await apply();
  await expect(page.locator('#preset-level2-skills')).toHaveText('Aucun skill');
  await page.locator('#preset-main-skills').scrollIntoViewIfNeeded();
  await shot('preset');
  await page.locator('#preset-form .preset-actions button').click();
  await page.locator('#model-config-dialog [data-close-dialog]').click();
  await page.locator('#settings-dialog .settings-actions [data-close-dialog]').click();
  const card = (key) => page.locator(`#welcome [data-preset="${key}"]`);
  await expect(card('0').locator('.preset-chain > span:not(.preset-chain-arrow)')).toHaveText(['Analyse · 1 skill', 'Défaut du moteur · Aucun skill', 'Hériter du niveau 2']);
  await card('0').click();
  await expect(card('0')).toHaveAttribute('aria-pressed', 'true');
  await expect(button).toHaveText('1 skill');
  const project = () => fetch(`${f.url}/api/project-subagent-defaults?cwd=${encodeURIComponent(f.cwd)}`).then((res) => res.json());
  assert.deepEqual((await project()).project, { model: '', thinking: '', skills: [] });
  await shot('applied');

  // Agents tab: same setting, saved for the project.
  await page.locator('#inspector-tab-agents').click();
  await expect(page.locator('#project-subagent-skills')).toHaveText('Aucun skill');
  await shot('agents');
  await page.locator('#project-subagent-level3-skills').click();
  await page.locator('#skills-inherit').uncheck(); await page.locator('#skills-check-all').click(); await apply();
  await expect(page.locator('#project-subagent-level3-skills')).toHaveText('Tous les skills');
  await expect.poll(async () => (await project()).project.level3).toEqual({ model: '', thinking: '', skills: 'all' });
  await expect(card('0')).toHaveAttribute('aria-pressed', 'false');
  await card('0').click();
  await expect(card('0')).toHaveAttribute('aria-pressed', 'true');

  // Sent with the first message, then the button leaves with the welcome.
  await page.locator('#composer').fill('Bonjour');
  await page.locator('#send-button').click();
  await expect.poll(() => starts.length).toBe(1);
  assert.deepEqual(starts[0].skills, ['ponytail']);
  await expect(button).toBeHidden();

  const light = await open({ colorScheme: 'light' });
  await light.evaluate(() => { document.documentElement.dataset.theme = 'light'; });
  await light.locator('#welcome .welcome-skills').click();
  await expect(light.locator('#skills-dialog .skill-row')).toHaveCount(6);
  await shot('light', light);
  const mobile = await open({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  await mobile.locator('#welcome .welcome-skills').scrollIntoViewIfNeeded();
  await shot('mobile-welcome', mobile);
  await mobile.locator('#welcome .welcome-skills').click();
  await expect(mobile.locator('#skills-dialog .skill-row')).toHaveCount(6);
  await shot('mobile', mobile);
  for (const target of [page, light, mobile])
    assert.ok(await target.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'no horizontal overflow');
  assert.deepEqual(errors, []);
  console.log('Skills UI: new conversation, search, cancel, reload, presets, inheritance, Agents tab, first message, light and mobile OK.');
} finally { await browser?.close(); await f.close(); }
