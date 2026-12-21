import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { expect } from '@playwright/test';
import { launchStudioBrowser } from './fixtures/browser.mjs';
import { createNavigationFixture } from './fixtures/project-navigation.mjs';

const exec = promisify(execFile);
async function seedRepo(cwd, name) {
  const git = (...args) => exec('git', ['-C', cwd, ...args], { windowsHide: true });
  await git('init', '-q', '-b', 'main');
  await git('config', 'user.name', 'Fixture');
  await git('config', 'user.email', 'fixture@example.test');
  const file = `${name}.txt`;
  for (const step of ['Initial', 'Version']) {
    await writeFile(join(cwd, file), `${step} ${name}\n`);
    await git('add', file);
    await git('commit', '-qm', `${step} ${name}`);
  }
  await git('tag', `${name}-1`);
}

const fixture = await createNavigationFixture();
const { cwd, root, url } = fixture;
const atelier = join(root, 'Atelier');
let browser;
try {
  await seedRepo(cwd, 'Audio');
  await seedRepo(atelier, 'Atelier');
  browser = await launchStudioBrowser();
  const page = await browser.newPage({ locale: 'fr-FR', viewport: { width: 1600, height: 900 } });
  page.setDefaultTimeout(10000);
  const errors = [],
    requests = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('request', (request) => {
    const target = new URL(request.url());
    if (target.pathname === '/api/project-git/history') requests.push(target.searchParams.get('cwd'));
  });
  await page.goto(url);
  const files = page.locator('[data-dock-tab="files"]');
  const list = page.locator('#files-history-list');
  const detail = page.locator('#files-history-detail');
  const tags = page.locator('#files-history-tags');
  const search = page.locator('#files-history-search');
  const select = async (id) => {
    const row = page.locator(`.session-row[data-session-id="${id}"]`);
    await row.locator('.session-select').click();
    await expect(row).toHaveClass(/active/);
  };
  await select('soundsperfect-0');
  await files.click();
  await page.locator('#files-history').click();
  await expect(list.locator('.files-tag')).toHaveText('Audio-1');
  await expect(detail).toContainText('Audio.txt');
  const pane = page.locator('#files-pane-history');
  const resize = (width) => pane.evaluate((el, w) => (el.style.width = `${w}px`), width);
  const folds = list.locator('.files-fold');
  const opened = list.locator('.files-inline:visible');
  await resize(360);
  await expect(detail).toBeHidden();
  await expect(opened).toHaveCount(0);
  await folds.first().press('Enter');
  await expect(folds.first()).toBeFocused();
  await expect(opened).toContainText('Audio.txt');
  await list.locator('.files-row-subject').last().click();
  await expect(opened).toHaveCount(1);
  await expect(folds.last()).toHaveAttribute('aria-expanded', 'true');
  await opened.locator('button').click();
  await expect(page.locator('.inspector-viewer[open]')).toContainText('Initial Audio');
  await page.keyboard.press('Escape');
  await resize(641);
  await expect(folds.first()).toBeHidden();
  await expect(detail).toBeVisible();
  await expect(list.locator('[aria-current=true]')).toContainText('Initial Audio');
  await resize(640);
  await expect(opened).toContainText('Audio.txt');
  await resize(360);
  await folds.last().click();
  await expect(opened).toHaveCount(0);
  await search.fill('Version');
  await tags.click();

  // Hold a real response after decoding, beyond the reach of AbortController.
  const holdHistory = () =>
    page.evaluate(() => {
      const json = Response.prototype.json;
      Response.prototype.json = async function () {
        const data = await json.call(this);
        if (this.url.includes('/api/project-git/history?')) {
          Response.prototype.json = json;
          await new Promise((resolve) => {
            window.releaseHistory = resolve;
          });
        }
        return data;
      };
    });
  const releaseHistory = () =>
    page.evaluate(() => {
      window.releaseHistory();
      delete window.releaseHistory;
    });
  await holdHistory();
  await select('atelier-0');
  await expect(list).toHaveAttribute('aria-busy', 'true');
  await expect(list).not.toContainText('Audio');
  await expect(detail).not.toContainText('Audio.txt');
  await page.waitForFunction(() => window.releaseHistory);
  await releaseHistory();
  await expect(list.locator('.files-tag')).toHaveText('Atelier-1');
  await expect(detail).toContainText('Atelier.txt');
  await expect(tags).toHaveAttribute('aria-pressed', 'true');
  await expect(search).toHaveValue('Version');
  // Resize invokes the same update as the 2.5 s timer.
  await page.evaluate(() => window.dispatchEvent(new Event('resize')));
  await expect(list).toHaveAttribute('aria-busy', 'false');
  assert.deepEqual(requests, [cwd, atelier]);

  await holdHistory();
  await select('soundsperfect-0');
  await page.waitForFunction(() => window.releaseHistory);
  await select('atelier-1');
  await expect(list.locator('.files-tag')).toHaveText('Atelier-1');
  await releaseHistory();
  await expect(list.locator('.files-tag')).toHaveText('Atelier-1');
  await expect(detail).toContainText('Atelier.txt');

  await page.locator('[data-dock-tab="session"]').click();
  const before = requests.length;
  await select('soundsperfect-0');
  assert.equal(requests.length, before);
  await files.click();
  await expect(list.locator('.files-tag')).toHaveText('Audio-1');
  const lock = page.locator('[data-dock-lock="files"]');
  await lock.click();
  await expect(lock).toHaveAttribute('aria-pressed', 'true');
  await select('atelier-0');
  await expect(list.locator('.files-tag')).toHaveText('Audio-1');
  assert.equal(requests.length, before + 1);
  await lock.click();
  await expect(list.locator('.files-tag')).toHaveText('Atelier-1');
  await select('atelier-1');
  await expect(list.locator('.files-tag')).toHaveText('Atelier-1');
  await page
    .locator('.project-entry')
    .filter({ hasText: 'Documentation' })
    .locator('.project-toggle[aria-expanded="false"]')
    .click();
  await select('documentation-0');
  await expect(list).toContainText('Pas un dépôt Git');
  await expect(page.locator('#files-history-error')).toBeHidden();
  assert.deepEqual(errors, []);
  console.log('Files history: conversation, filters, late response, hidden and locked tabs OK');
} finally {
  await browser?.close();
  await fixture.close();
}
