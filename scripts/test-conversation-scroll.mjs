import { expect } from '@playwright/test';
import { launchStudioBrowser } from './fixtures/browser.mjs';
import { createScrollStudio } from './fixtures/native-scroll.mjs';

// Real app + browser, synthetic streaming transport; no native CLI or paid provider.
const { fixture, stream } = await createScrollStudio('studio-scroll-');
const browser = await launchStudioBrowser({ channel: 'chrome', headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.addInitScript((cwd) => {
    localStorage.setItem('prime-studio.selection', JSON.stringify({ cwd, projectOverview: false }));
  }, fixture.cwd);
  await page.goto(fixture.url);
  await expect(page.locator('#allow-questions')).toBeEnabled({ timeout: 30000 });
  await page.locator('#allow-questions').check();
  await page.locator('#composer').fill('Tester le défilement.');
  await page.locator('#send-button').click();
  const scroll = page.locator('#conversation-scroll');
  const bottom = page.locator('#scroll-bottom');
  const gap = () => scroll.evaluate((s) => s.scrollHeight - s.clientHeight - s.scrollTop);
  await expect(page.locator('#messages')).toContainText('Paragraphe 59', { timeout: 30000 });
  await expect.poll(gap).toBeLessThan(3);
  await scroll.hover();
  // A small upward gesture must detach even inside the old 110px threshold.
  await page.mouse.wheel(0, -60);
  await expect.poll(gap).toBeGreaterThan(30);
  const position = await scroll.evaluate((s) => s.scrollTop);
  stream.emit('Ajout pendant la lecture.\n\n'.repeat(20));
  await expect(page.locator('#messages')).toContainText('Ajout pendant la lecture.');
  await expect(bottom).toBeVisible();
  await expect.poll(() => scroll.evaluate((s) => s.scrollTop)).toBe(position);
  // Returning manually to the actual bottom resumes following.
  await scroll.evaluate((s) => {
    s.scrollTop = s.scrollHeight;
  });
  await expect(bottom).toBeHidden();
  stream.emit('Suivi repris manuellement.\n\n'.repeat(15));
  await expect(page.locator('#messages')).toContainText('Suivi repris manuellement.');
  await expect.poll(gap).toBeLessThan(3);
  await scroll.hover();
  await page.mouse.wheel(0, -500);
  await expect(bottom).toBeVisible();
  await bottom.click();
  await expect.poll(gap).toBeLessThan(3);
  stream.emit('Suivi repris via bouton.\n\n'.repeat(15));
  await expect(page.locator('#messages')).toContainText('Suivi repris via bouton.');
  await expect.poll(gap).toBeLessThan(3);
  await scroll.hover();
  await page.mouse.wheel(0, -400);
  await expect(bottom).toBeVisible();
  const finalPosition = await scroll.evaluate((s) => s.scrollTop);
  stream.finish();
  await expect(page.locator('#stop-button')).toBeHidden({ timeout: 30000 });
  await expect.poll(() => scroll.evaluate((s) => s.scrollTop)).toBe(finalPosition);
  expect(errors).toEqual([]);
  console.log('Streaming scroll PASS: detach, preserve reading, manual/button resume, completion');
} finally {
  stream.finish();
  await browser.close();
  await fixture.close();
}
