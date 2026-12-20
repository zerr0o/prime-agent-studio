import { expect } from '@playwright/test';
import { createIsolatedApp } from './fixtures/isolated-app.mjs';
import { launchStudioBrowser } from './fixtures/browser.mjs';
const f = await createIsolatedApp({ prefix: 'studio-tablet-tabs-' });
let browser;
try {
  browser = await launchStudioBrowser();
  const page = await browser.newPage({ hasTouch: true, viewport: {width:1180,height:820} });
  page.setDefaultTimeout(5000);
  await page.goto(f.url);
  const more = page.locator('.dock-bar .dock-more').first();
  await expect(more).toBeVisible();
  expect((await more.boundingBox()).width).toBeGreaterThanOrEqual(44);
  for (const kind of ['media','session']) {
    await more.tap();
    await page.locator('#docking-context-menu button').first().tap();
    const tabs = page.locator('[data-dock-tab]');
    const count = await tabs.count();
    await page.locator(`[data-dock-add="${kind}"]`).tap();
    await expect(tabs).toHaveCount(count + 1);
    await expect(page.locator('.dock-bar').first().locator('[aria-selected="true"]')).toContainText(kind === 'media' ? /m[eé]dia/i : /session/i);
  }
} finally { await browser?.close(); await f.close(); }
