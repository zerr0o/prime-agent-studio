// Tags and categories acceptance, isolated fixture and dark 2x screenshots.
import { expect } from '@playwright/test';
import { launchStudioBrowser } from './fixtures/browser.mjs';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const root = await mkdtemp(join(tmpdir(), 'prime-studio-tags-ui-'));
const first = join(root, 'Atelier');
const second = join(root, 'Documents');
const sessionDir = join(root, 'sessions');
await Promise.all([
  mkdir(first, { recursive: true }),
  mkdir(second, { recursive: true }),
  mkdir(sessionDir, { recursive: true }),
]);
const stamp = new Date().toISOString();
await writeFile(
  join(sessionDir, 'seed.jsonl'),
  [
    { type: 'session', id: 'seed-session', cwd: first, timestamp: stamp },
    {
      type: 'message',
      id: 'seed-u',
      parentId: null,
      timestamp: stamp,
      message: { role: 'user', content: 'Seed' },
    },
  ]
    .map((entry) => JSON.stringify(entry))
    .join('\n') + '\n',
);

const { createApp } = await import('../server.mjs');
const app = createApp({
  initialCwd: first,
  agentHome: join(root, 'agent'),
  sessionDir,
  dataDir: join(root, 'data'),
  runtime: {
    getStatus: async () => ({ available: true, version: 'fixture' }),
    getModels: async () => ({
      models: [{ id: 'fixture/demo', name: 'Demo', provider: 'fixture' }],
      default: { model: 'fixture/demo' },
    }),
    async close() {},
  },
});
await app.store.project({ cwd: first }, true);
await app.store.project({ cwd: second });
await new Promise((done) => app.server.listen(0, '127.0.0.1', done));
const url = `http://127.0.0.1:${app.server.address().port}`;

const errors = [];

let browser;
try {
  browser = await launchStudioBrowser({ channel: 'chrome' });
  const context = await browser.newContext({ locale: 'fr-FR', viewport: { width: 1280, height: 820 }, deviceScaleFactor: 2, colorScheme: 'dark' });
  const page = await context.newPage();
  page.on('pageerror', (error) => errors.push(error.message));
  let readOnly = false;
  await page.route('**/api/bootstrap*', async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    body.preferences = { ...body.preferences, readOnly };
    await route.fulfill({ response, json: body });
  });
  await page.goto(url);
  const row = (name) =>
    page
      .locator('.project-entry')
      .filter({ has: page.locator('.project-label', { hasText: name }) })
      .locator('.project-row');
  const menu = page.locator('#project-menu');
  page.setDefaultTimeout(7000);
  await expect(row('Atelier')).toBeVisible();
  await expect(row('Documents')).toBeVisible();

  const conv = page.locator('.session-row[data-session-id="seed-session"]');
  const before = (await conv.boundingBox()).height;
  await conv.click({button:'right'});
  await page.locator('#session-tag-choices').click();
  await page.locator('#session-tag-list button').click();
  const settings = page.locator('#settings-panel-tags');
  await expect(settings).toBeVisible();
  const section = (kind) => settings.locator(`[data-kind="${kind}"]`);
  const edit = async (kind, label, swatch) => {
    const area = section(kind);
    await area.locator('input[type=text]').fill(label);
    if (swatch.startsWith('custom:')) await area.locator('input[type=color]').fill(swatch.slice(7));
    else await area.locator(`[data-project-color="${swatch}"]`).click();
    await area.locator('[type=submit]').click();
    await expect(area.locator('.tag-capsule', {hasText:label})).toBeVisible();
  };
  for (const [kind,label,color] of [['tag','À relire','#d97706'],['tag','Livraison','#16a34a'],['category','Équipe produit','#8b5cf6']]) {
    await section(kind).getByRole('button',{name:'Ajouter'}).click();
    await edit(kind,label,color);
  }
  await section('tag').getByRole('button',{name:'Modifier'}).first().click();
  await edit('tag','Relecture','custom:#5195d1');
  await mkdir(resolve('.local'), {recursive:true});
  const shot = (name) => page.screenshot({path:resolve(`.local/b9-tags-${name}.png`),animations:'disabled'});
  await shot('preferences');
  await page.locator('#settings-dialog [data-close-dialog]').first().click();
  await conv.click({button:'right'});
  await page.locator('#session-tag-choices').click();
  for (const name of ['Relecture','Livraison']) {
    const option = page.getByRole('menuitemcheckbox',{name});
    await option.focus();
    await page.keyboard.press('Enter');
    await expect(option).toHaveAttribute('aria-checked','true');
  }
  await expect(conv.locator('.tag-capsule')).toHaveCount(2);
  expect((await conv.boundingBox()).height).toBeGreaterThan(before);
  await page.keyboard.press('Escape');
  const group = page.locator('.category-group');
  await expect(group.locator('.category-hint')).toBeVisible();
  // The existing pointer drag owns this gesture (same folder handle on touch).
  await row('Documents').dragTo(group.locator('.category-hint'));
  await expect(group.locator('.project-label')).toHaveText('Documents');
  await row('Atelier').click({button:'right'});
  await page.locator('#project-tag-choices').click();
  await menu.getByRole('menuitemradio',{name:'Équipe produit'}).click();
  await expect(group.locator('.project-row')).toHaveCount(2);
  await expect(page.locator('.project-entry')).toHaveCount(2);
  await shot('workspace');
  await group.locator('.projects-disclosure').press('Enter');
  await expect(group.locator('.projects-disclosure')).toHaveAttribute('aria-expanded','false');
  await page.reload();
  await expect(group.locator('.projects-disclosure')).toHaveAttribute('aria-expanded','false');
  await group.locator('.projects-disclosure').click();
  await expect(conv.locator('.tag-capsule')).toHaveCount(2);
  readOnly = true;
  await page.reload();
  await expect(conv.locator('.tag-capsule')).toHaveCount(2);
  await row('Atelier').click({button:'right'});
  await expect(page.locator('#project-tag-choices')).toBeHidden();
  await expect(conv.locator('.session-more')).toHaveCount(0);
  readOnly = false;
  await page.reload();
  await row('Documents').click({button:'right'});
  await page.locator('#project-tag-choices').click();
  await menu.getByRole('menuitemradio',{name:'Aucune'}).click();
  await expect(group.locator('.project-label')).toHaveText(['Atelier']);
  const third = join(root, 'Prototype');
  await mkdir(third);
  await page.locator('#new-project').click();
  await expect(page.locator('#project-category')).toHaveValue('');
  const fieldStyle = (selector) => page.locator(selector).evaluate(node => {
    const { height, borderRadius, backgroundColor, fontSize } = getComputedStyle(node);
    return { fullWidth: node.offsetWidth === node.parentElement.clientWidth, height, borderRadius, backgroundColor, fontSize };
  });
  const categoryStyle = await fieldStyle('#project-category');
  expect(categoryStyle.fullWidth).toBe(true);
  if (await page.locator('#project-sync-select').isVisible())
    expect(categoryStyle).toEqual(await fieldStyle('#project-sync-select'));
  await page.locator('#project-dialog').screenshot({path: 'test-results/category-dialog.png', scale: 'css'});
  await page.locator('#project-cwd').fill(third);
  await page.locator('#project-category').selectOption({label:'Équipe produit'});
  await page.locator('#project-submit').click();
  await expect(group.locator('.project-label', {hasText:'Prototype'})).toBeVisible();
  await page.reload();
  await expect(group.locator('.project-label', {hasText:'Prototype'})).toBeVisible();
  const mobile = await browser.newContext({locale:'fr-FR',viewport:{width:390,height:844},isMobile:true,hasTouch:true});
  const phone = await mobile.newPage();
  phone.on('pageerror', (error) => errors.push(error.message));
  await phone.goto(url);
  await phone.locator('#toggle-sidebar').click();
  await expect.poll(async () => Math.round((await phone.locator('#sidebar').boundingBox()).x)).toBe(0);
  const handle = phone.locator('.project-entry').filter({ has: phone.locator('.project-label',{hasText:'Documents'}) }).locator('.project-folder-icon');
  const source = await handle.boundingBox();
  const dest = await phone.locator('.category-label').boundingBox();
  const touch = await mobile.newCDPSession(phone);
  for (const [type, box] of [['touchStart',source],['touchMove',dest],['touchEnd',null]]) {
    await touch.send('Input.dispatchTouchEvent',{type,touchPoints:box ? [{x:box.x+box.width/2,y:box.y+box.height/2}] : []});
  }
  await expect(phone.locator('.category-group .project-entry')).toHaveCount(2);
  await mobile.close();
  await page.reload();
  await page.locator('#open-settings').click();
  await page.locator('#settings-tab-tags').click();
  for (const kind of ['tag','category']) {
    page.once('dialog', (d) => d.accept());
    await section(kind).getByRole('button',{name:'Supprimer'}).first().click();
    await expect(section(kind).locator('.tag-capsule')).toHaveCount(kind === 'tag' ? 1 : 0);
  }
  await page.locator('#settings-dialog [data-close-dialog]').first().click();
  await expect(group).toHaveCount(0);
  await expect(page.locator('.project-entry')).toHaveCount(3);
  await expect(conv.locator('.tag-capsule')).toHaveText('Livraison');
  expect(errors).toEqual([]);
  console.log('PASS: tag and category definitions, color editor, multi-select, row height, category drop and menu, device disclosure, persistence, read-only.');
} finally {
  await browser?.close();
  await app.close();
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => {});
}
