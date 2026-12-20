// A docked secondary pane shows the same "Latest messages" pill as the host:
// icon and label, centered just above its composer, and it scrolls down.
import assert from 'node:assert/strict';
import { expect } from '@playwright/test';
import { launchStudioBrowser } from './fixtures/browser.mjs';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createIsolatedApp } from './fixtures/isolated-app.mjs';
import { createDefaultLayout } from '../public/docking-layout.js';

async function seedSession(sessionDir, cwd, id, title, count, minute) {
  const at = Date.UTC(2026, 9, 1, 10, minute);
  const records = [{ type: 'session', id, cwd, version: 3, timestamp: new Date(at).toISOString() }];
  let parent = null;
  for (let i = 0; i < count; i += 1) {
    const user = {
      type: 'message',
      id: `${id}-u${i}`,
      parentId: parent,
      message: { role: 'user', content: i ? `Suite ${i}` : title, timestamp: at + i * 2000 },
    };
    const text =
      `Réponse ${i + 1}. ` + 'Paragraphe de remplissage pour faire défiler la conversation. '.repeat(8);
    const reply = {
      type: 'message',
      id: `${id}-a${i}`,
      parentId: user.id,
      message: { role: 'assistant', content: [{ type: 'text', text }], timestamp: at + i * 2000 + 1000 },
    };
    records.push(user, reply);
    parent = reply.id;
  }
  await writeFile(join(sessionDir, `${id}.jsonl`), records.map((r) => JSON.stringify(r)).join('\n') + '\n');
}
const runtime = {
  getStatus: async () => ({ available: true, version: 'fixture' }),
  getModels: async () => ({
    models: [{ id: 'fixture/m', name: 'Fixture', provider: 'fixture' }],
    default: { model: 'fixture/m' },
  }),
  async start() {
    throw new Error('No run expected');
  },
  async close() {},
};
const fixture = await createIsolatedApp({
  prefix: 'prime-pane-pill-',
  runtime,
  seed: async ({ cwd, sessionDir }) => {
    await seedSession(sessionDir, cwd, 'short', 'Courte conversation', 1, 0);
    await seedSession(sessionDir, cwd, 'long', 'Longue conversation', 30, 1);
  },
});
const { app, url, cwd } = fixture;
await app.store.project({ cwd });
const browser = await launchStudioBrowser();
const errors = [];
try {
  for (const [locale, label] of [
    ['fr-FR', 'Derniers messages'],
    ['en-US', 'Latest messages'],
  ]) {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      locale,
      reducedMotion: 'reduce',
    });
    await context.addInitScript(
      ({ cwd, layout }) => {
        if (sessionStorage.getItem('seeded')) return;
        sessionStorage.setItem('seeded', '1');
        localStorage.setItem(
          'prime-studio.selection',
          JSON.stringify({ cwd, sessionId: 'short', projectOverview: false }),
        );
        localStorage.setItem('prime-studio.docking.layout', JSON.stringify(layout));
      },
      { cwd, layout: { ...createDefaultLayout(), enabled: true } },
    );
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    page.on('pageerror', (error) => errors.push(String(error?.message || error)));
    await page.goto(url);
    await expect(page.locator('#dock-workspace')).toBeVisible({ timeout: 20000 });
    // The long conversation opens in a new secondary tab.
    await page
      .locator('#session-list .session-select')
      .filter({ hasText: 'Longue conversation' })
      .first()
      .click();
    const id = await expect
      .poll(() =>
        page.evaluate(() => document.querySelector('.dock-tab.is-conversation.is-focused')?.dataset.dockTab),
      )
      .not.toBe('conversation')
      .then(() =>
        page.evaluate(() => document.querySelector('.dock-tab.is-conversation.is-focused').dataset.dockTab),
      );
    const shell = page.locator(`.cvw-shell[data-view="${id}"]`);
    const scroller = shell.locator('.cvw-scroller');
    const pill = shell.locator('.cvw-pill');
    await expect(shell.locator('.cvw-messages')).toContainText('Réponse 30');
    await expect(pill).toBeHidden();
    // Let the pane receive its initial bottom scroll before scrolling up.
    await scroller.evaluate(async (node) => {
      await new Promise(requestAnimationFrame);
      node.scrollTo({ top: 0 });
    });
    await expect(pill).toBeVisible();
    await expect(pill).toHaveText(label);
    await expect(pill.locator('svg')).toHaveCount(1);
    assert.ok((await pill.getAttribute('aria-label'))?.length > 5, 'accessible name');
    const [p, s, composer] = await Promise.all([
      pill.boundingBox(),
      scroller.boundingBox(),
      shell.locator('.cvw-composer-area').boundingBox(),
    ]);
    assert.ok(p.y + p.height <= composer.y, 'above the composer');
    assert.ok(p.y + p.height <= s.y + s.height, 'inside the conversation area');
    assert.ok(Math.abs(p.x + p.width / 2 - (s.x + s.width / 2)) < 2, 'horizontally centered');
    if (locale === 'fr-FR')
      await page.screenshot({
        path: 'test-results/pane-scroll-pill.png',
        clip: { x: s.x, y: s.y + s.height - 220, width: s.width, height: 220 + composer.height + 30 },
      });
    await pill.click();
    await expect(pill).toBeHidden();
    assert.ok(
      await scroller.evaluate((node) => node.scrollHeight - node.scrollTop - node.clientHeight < 3),
      'back at the bottom',
    );
    console.log(`ok - ${locale} pane pill`);
    await context.close();
  }
  assert.deepEqual(errors, [], `page errors: ${errors.join(' | ')}`);
  console.log('PASS pane scroll pill');
} finally {
  await browser.close();
  await fixture.close();
}
