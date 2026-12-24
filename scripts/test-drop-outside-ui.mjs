// What is dropped where nothing takes it stays without effect: left to the browser, a link would
// open elsewhere. Every drop of the interface goes on. Sandbox of canvas-sandbox.mjs.
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect } from '@playwright/test';
import { launchStudioBrowser } from './fixtures/browser.mjs';
import { createCanvasSandbox } from './canvas-sandbox.mjs';

const root = await mkdtemp(join(tmpdir(), 'prime-drop-outside-'));
const sandbox = await createCanvasSandbox({ root });
const browser = await launchStudioBrowser();
const errors = [];
let checks = 0;
const ok = (message) => {
  checks++;
  console.log(`ok - ${message}`);
};
try {
  const file = join(root, 'note à garder.txt');
  await writeFile(file, 'note');
  const { cwd } = sandbox.projects[1];
  const plan = async (body) => {
    const { revision } = await sandbox.app.roadmap.read(cwd);
    return sandbox.app.roadmap.mutate(cwd, { ...body, expectedRevision: revision });
  };
  await plan({ action: 'init' });
  await plan({ action: 'backlog.add', items: [{ text: 'Première tâche' }, { text: 'Seconde tâche' }] });

  const context = await browser.newContext({ viewport: { width: 1900, height: 1100 }, locale: 'fr-FR' });
  const page = await context.newPage();
  page.on('pageerror', (error) => errors.push(String(error.stack || error)));
  await page.goto(sandbox.url);
  await page.locator('.session-row').first().waitFor();
  const opened = [];
  context.on('page', (other) => opened.push(other.url()));
  page.on('domcontentloaded', () => opened.push(page.url()));
  const cdp = await context.newCDPSession(page);
  const link = `${sandbox.url}/lien-depose`;
  const LINK = {
    items: [
      { mimeType: 'text/uri-list', data: link },
      { mimeType: 'text/plain', data: link },
    ],
    dragOperationsMask: 1,
  };
  const FILE = { items: [], files: [file], dragOperationsMask: 1 };
  /** As from another window: the browser itself decides what happens. */
  const drop = async (at, data) => {
    for (const type of ['dragEnter', 'dragOver', 'drop'])
      await cdp.send('Input.dispatchDragEvent', { type, ...at, data });
    await page.waitForTimeout(250);
  };
  const middle = async (locator) => {
    const box = await locator.boundingBox();
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  };
  const row = (id) => page.locator(`.session-row[data-session-id="${id}"] .session-select`);
  const tab = (id) => page.locator(`[data-dock-tab="${id}"]`);
  const order = () => page.locator('[data-dock-tab]').evaluateAll((all) => all.map((n) => n.dataset.dockTab));
  const slide = async (from, to) => {
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x + 30, from.y + 20, { steps: 4 });
    await page.mouse.move(to.x, to.y, { steps: 10 });
    await page.mouse.up();
  };

  await row('demo-1-0').click();
  await expect(tab('conversation')).toBeVisible();
  await tab('roadmap').click();
  const composer = page.locator('textarea:visible').first();
  await expect(composer).toBeVisible();

  // Refused: nothing opens, nothing leaves, nothing is added.
  const nowhere = {
    conversation: await middle(page.locator('.messages:visible').first()),
    sidebar: await middle(page.locator('#sidebar')),
    'a tab': await middle(tab('roadmap')),
    Roadmap: await middle(page.locator('.roadmap-panel').first()),
  };
  for (const [name, at] of Object.entries(nowhere)) {
    await drop(at, LINK);
    assert.deepEqual(opened, [], `link on ${name}`);
  }
  for (const name of ['conversation', 'sidebar', 'Roadmap']) {
    await drop(nowhere[name], FILE);
    assert.deepEqual(opened, [], `file on ${name}`);
  }
  await expect(page.locator('.file-draft-name')).toHaveCount(0);
  await expect(composer).toHaveValue('');
  ok('A link or a file dropped where nothing takes it opens nothing.');

  await drop(await middle(composer), LINK);
  await expect(composer).toHaveValue(link);
  await composer.fill('');
  await drop(await middle(composer), FILE);
  await expect(page.locator('.file-draft-name')).toContainText('note à garder.txt');
  assert.deepEqual(opened, []);
  ok('The message still takes a link as text, and a file.');

  const before = await order();
  await tab('agents').dragTo(tab('roadmap'), { targetPosition: { x: 4, y: 8 } });
  await expect.poll(order).not.toEqual(before);
  const moved = await order();
  assert.ok(moved.indexOf('agents') < moved.indexOf('roadmap'));
  assert.deepEqual([...moved].sort(), [...before].sort());
  ok('A tab still moves among the others.');

  await tab('roadmap').click();
  await page.locator('.roadmap-panel').getByRole('button', { name: 'Backlog', exact: true }).click();
  const tasks = page.locator('.rm-backlog-row');
  await expect(tasks.first()).toContainText('Première tâche');
  await tasks.last().locator('.rm-drag').dragTo(tasks.first());
  await expect(tasks.first()).toContainText('Seconde tâche');
  ok('A task of the Roadmap still changes place.');

  await slide(await middle(row('demo-1-1')), nowhere.conversation);
  await expect.poll(async () => (await order()).length).toBe(before.length + 1);
  ok('A conversation of the sidebar still opens as a tab.');

  await row('demo-1-0').click({ button: 'right' });
  await page.locator('#session-tag-choices').click();
  await page.locator('#session-tag-list button').click();
  const category = page.locator('#settings-panel-tags [data-kind="category"]');
  await category.getByRole('button', { name: 'Ajouter' }).click();
  await category.locator('input[type=text]').fill('Équipe');
  await category.locator('[type=submit]').click();
  await expect(category.locator('.tag-capsule', { hasText: 'Équipe' })).toBeVisible();
  await page.locator('#settings-dialog [data-close-dialog]').first().click();
  const group = page.locator('.category-group');
  const project = page
    .locator('.project-entry')
    .filter({ has: page.locator('.project-label', { hasText: 'Boutique en ligne' }) });
  await project.locator('.project-row').dragTo(group.locator('.category-hint'));
  await expect(group.locator('.project-label')).toHaveText('Boutique en ligne');
  ok('A project still goes into a category.');

  await project.locator('.project-row').click({ button: 'right' });
  await page.locator('[data-project-action="archive-import"]').click();
  const archive = page.locator('#project-archive-file');
  await drop(await middle(archive), FILE);
  assert.equal(await archive.evaluate((input) => input.files[0]?.name), 'note à garder.txt');
  assert.deepEqual(opened, []);
  await page.keyboard.press('Escape');
  await expect(archive).toBeHidden();
  ok('The import of a project still takes a file dropped on its field.');

  await page.click('#toggle-canvas');
  await page.waitForTimeout(1200);
  const items = () =>
    page.evaluate(() =>
      JSON.parse(localStorage.getItem('prime-studio.canvas')).items.map((i) => i.sessionId),
    );
  const known = (await items()).length;
  const surface = await page.locator('#canvas').boundingBox();
  const corner = { x: surface.x + surface.width - 260, y: surface.y + surface.height - 200 };
  await drop(corner, LINK);
  await drop(await middle(page.locator('.canvas-window').first()), LINK);
  await drop(corner, FILE);
  assert.deepEqual([opened, (await items()).length], [[], known]);
  await row('demo-2-0').scrollIntoViewIfNeeded();
  await slide(await middle(row('demo-2-0')), corner);
  await expect.poll(items).toContain('demo-2-0');
  ok('The canvas refuses a link, and still takes a conversation of the sidebar.');

  assert.deepEqual([opened, errors], [[], []]);
  console.log(`${checks} checks passed`);
} finally {
  await browser.close();
  await sandbox.close();
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
