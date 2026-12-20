import { expect } from '@playwright/test';
import { createIsolatedApp } from './fixtures/isolated-app.mjs';
import { launchStudioBrowser } from './fixtures/browser.mjs';
const f = await createIsolatedApp({ prefix: 'studio-mcp-ui-' });
let browser;
try {
  browser = await launchStudioBrowser();
  const page = await browser.newPage({ locale: 'fr-FR' });
  page.setDefaultTimeout(5000);
  await page.route('**/api/public-api',async route=>{
    const response=await route.fetch();const json=await response.json();
    json.endpoints.push({kind:'tailscale',url:'http://100.64.0.1:8020'},{kind:'https',url:'https://studio.example.ts.net'});
    await route.fulfill({response,json});
  });
  await page.goto(f.url);
  await page.locator('#open-settings').click();
  await page.locator('[data-settings-tab="api"]:visible').first().click();
  const api = page.locator('#public-api-enabled');
  const toggle = page.locator('#public-mcp-enabled');
  await expect(api).not.toBeChecked();
  await expect(toggle).toBeEnabled();
  await toggle.click();
  await expect(toggle).toBeEnabled();
  await expect(toggle).toBeChecked();
  const card = toggle.locator('xpath=ancestor::div[contains(@class,"public-api-card")]');
  await expect(card).toContainText(new URL('/api/v1/mcp', f.url).href);
  await expect(card).toContainText('http://100.64.0.1:8020/api/v1/mcp');
  await expect(card).toContainText('https://studio.example.ts.net/api/v1/mcp');
  await page.setViewportSize({width:1400,height:1200});
  await card.evaluate(el=>el.scrollIntoView({block:'start'}));
  const top = await card.boundingBox(), bottom = await api.boundingBox();
  expect(bottom.y).toBeGreaterThan(top.y + top.height);
  await page.screenshot({path:`test-results/mcp-before-rest-beta3-${Date.now()}.png`,clip:{x:top.x,y:top.y,width:top.width,height:bottom.y+bottom.height-top.y+44}});
  await expect(page.locator('#public-api-name')).toBeEnabled();
  await api.click();
  await expect(api).toBeEnabled();
  await api.click();
  await expect(api).toBeEnabled();
  await expect(toggle).toBeChecked();
  await toggle.click();
  await expect(toggle).not.toBeChecked();
} finally {
  await browser?.close();
  await f.close();
}
