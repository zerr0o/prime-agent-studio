// What the agents run with, in the updates pane: Studio says what the user has to install, and stays
// usable. Nothing restarts by itself.
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { expect } from '@playwright/test';
import { launchStudioBrowser } from './fixtures/browser.mjs';
import { createStabilityFixture } from './fixtures/session-stability.mjs';
import { mockDesktopUpdates } from './fixtures/desktop-updates.mjs';

const fixture = await createStabilityFixture();
const browser = await launchStudioBrowser({ channel: 'chrome' });
try {
  await mkdir('test-results', { recursive: true });
  for (const locale of ['fr-FR', 'en-US']) {
    const git = locale.startsWith('fr') ? 'Git pour Windows est introuvable' : 'Git for Windows is missing';
    const context = await browser.newContext({ locale, viewport: { width: 1440, height: 960 } });
    await mockDesktopUpdates(context, { missing: 'bash_missing', ownership: 'recoverable' });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(fixture.url);
    // The banner says it at once, and opens the pane.
    await expect(page.locator('#update-banner-text')).toContainText(git);
    await page.locator('#update-banner-action').click();
    const $ = (id) => page.locator('#studio-update-' + id);
    await expect($('status')).toContainText(git);
    await expect($('details')).not.toHaveAttribute('open');
    await expect($('restart')).toBeEnabled();
    await $('details').locator('summary').first().click();
    const rows = page.locator('#studio-update-components-detail-list li');
    await expect(rows).toHaveCount(3);
    await expect(rows.nth(0)).toContainText('Prime Agent · 0.10.10');
    await expect(rows.nth(2)).toContainText(locale.startsWith('fr') ? 'Git Bash · À installer' : 'Git Bash · To install');
    await page.screenshot({ path: `test-results/components-updates-${locale}.png` });
    await $('restart').click();
    await expect($('confirm')).toBeVisible();
    await $('cancel').click();
    const restarts = () =>
      page.evaluate(() => window.updateFixture.calls.filter((c) => c.command === 'desktop_server_restart'));
    assert.deepEqual(await restarts(), []);
    // Installed meanwhile: opening the pane again is enough.
    await page.evaluate(() => (window.updateFixture.missing = null));
    await page.keyboard.press('Escape');
    await page.evaluate(() => document.getElementById('update-banner-action').onclick());
    await expect($('status')).not.toContainText(git);
    await expect(rows.nth(2)).not.toContainText(locale.startsWith('fr') ? 'À installer' : 'To install');
    await $('restart').click();
    await $('proceed').click();
    await expect.poll(async () => (await restarts()).length).toBe(1);
    assert.equal((await restarts())[0].force, true);
    assert.deepEqual(errors, []);
    await context.close();
  }
  console.log('Updates pane in French and English: what is missing, details, one confirmed restart.');
} finally {
  await browser.close();
  await fixture.close();
}
