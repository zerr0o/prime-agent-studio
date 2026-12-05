import { expect } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { launchStudioBrowser } from './fixtures/browser.mjs';
import { createNavigationFixture } from './fixtures/project-navigation.mjs';

const fixture = await createNavigationFixture();
const errors = [];
let browser;
try {
  const edit = (body) => fixture.app.store.editTags(body);
  const category = await edit({ kind: 'category', label: 'Création', color: '#8b5cf6' });
  await edit({ kind: 'project', id: category.id, cwd: join(fixture.root, 'Atelier') });
  for (const [label, color] of [['À relire', '#d97706'], ['Prioritaire', '#3b82f6']]) await edit({ kind: 'tag', label, color });
  await mkdir(resolve('.local'), { recursive: true });
  const shot = (target, name) => target.screenshot({ path: resolve(`.local/b9-sidebar-${name}.png`), animations: 'disabled' });
  browser = await launchStudioBrowser({ channel: 'chrome' });
  for (const mobile of [false, true]) {
    const viewport = mobile ? { width: 390, height: 844 } : { width: 1280, height: 880 };
    const page = await browser.newPage({ viewport, locale: 'fr-FR', deviceScaleFactor: 2, isMobile: mobile, hasTouch: mobile });
    page.on('pageerror', (err) => { errors.push(err.message); console.error(err); });
    await page.goto(fixture.url);
    const sidebar = page.locator('#sidebar');
    if (mobile) {
      await page.locator('#toggle-sidebar').click();
      await expect.poll(async () => Math.round((await sidebar.boundingBox()).x)).toBe(0);
    }
    await expect(sidebar.locator('.project-group-label')).toHaveText(['Création1', 'Épinglés1', 'Projets1']);
    const pinned = sidebar.locator('[data-navigation-key="pinned-section"]');
    const sound = sidebar.locator('.project-entry').filter({ has: page.locator('.project-label', { hasText: 'SoundsPerfect' }) });
    if (!mobile) {
      await pinned.press('Space');
      await expect(sound).toHaveCount(0);
      await expect(pinned).toBeFocused();
      await page.reload();
      await expect(pinned).toHaveAttribute('aria-expanded', 'false');
      await pinned.click();
      await sound.locator('.project-toggle').click();
      await expect(sidebar.locator('[data-navigation-key="unpinned-section"]')).toBeInViewport();
      await shot(sidebar, 'dark');
      await sound.locator('.project-toggle').click();
    }
    const session = sound.locator('.session-row').last();
    for (const kind of ['session', 'project']) {
      const target = kind === 'session' ? session : sound;
      if (mobile) await target.locator(`.${kind}-more`).tap();
      else if (kind === 'session') await session.click({ button: 'right' });
      else await target.locator('.project-more').press('Enter');
      const menu = page.locator(`#${kind}-menu`);
      const trigger = menu.locator(`#${kind}-tag-choices`);
      const before = await menu.boundingBox();
      const verify = async () => {
        const box = await menu.boundingBox();
        expect([box.x, box.y]).toEqual([before.x, before.y]);
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.y).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width).toBeLessThanOrEqual(viewport.width);
        expect(box.y + box.height).toBeLessThanOrEqual(viewport.height);
      };
      if (mobile) await trigger.tap(); else await trigger.press('Enter');
      await expect(trigger).toHaveAttribute('aria-expanded', 'true');
      await verify();
      if (kind === 'session') {
        // Saving the tag replaces the opener row. Open the list again after that refresh.
        const option = menu.getByRole('menuitemcheckbox').first();
        await option.click();
        if (mobile) await expect(session.locator('.tag-capsule')).toHaveCount(0);
        else await expect(session.locator('.tag-capsule')).toHaveCount(1);
        await trigger.click();
        await trigger.click();
        await verify();
        if (!mobile) await shot(page, 'tags-menu');
      }
      await page.locator('#session-search').click();
    }
    if (!mobile) {
      await page.locator('#open-settings').click();
      await page.locator('#settings-tab-tags').click();
      const panel = page.locator('#settings-panel-tags');
      for (const name of ['Modifier', 'Supprimer']) await expect(panel.getByRole('button', { name }).first()).toHaveAttribute('title', name);
      await shot(page.locator('#settings-dialog'), 'preferences');
      await page.locator('#settings-dialog [data-close-dialog]').first().click();
      await page.evaluate(() => {
        const key = 'prime-studio.preferences';
        localStorage.setItem(key, JSON.stringify({ ...JSON.parse(localStorage.getItem(key) || '{}'), theme: 'light' }));
      });
      await page.reload();
      await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
      await expect(pinned).toHaveAttribute('aria-expanded', 'true');
      await sound.locator('.project-toggle').click();
      await expect(sidebar.locator('[data-navigation-key="unpinned-section"]')).toBeInViewport();
      await shot(sidebar, 'light');
    }
    await page.close();
  }
  expect(errors).toEqual([]);
  console.log('PASS: anchored and viewport-contained submenus on desktop and phone, disclosure persistence, section counts and settings icons.');
} finally {
  await browser?.close();
  await fixture.close();
}
