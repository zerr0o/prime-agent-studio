// End-to-end feedback against saved native transcripts and an isolated Studio.
import { expect } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { createIsolatedApp } from './fixtures/isolated-app.mjs';
import { launchStudioBrowser } from './fixtures/browser.mjs';

const stamp = new Date().toISOString();
const childFile = (home) => join(home, 'session-artifacts', 'feedback-session', 'review', 'child.jsonl');
const fixture = await createIsolatedApp({
  prefix: 'studio-votes-',
  runtime: { getStatus: async () => ({ available: true, version: 'fixture' }), getModels: async () => ({ models: [], default: {} }), close() {} },
  seed: async ({ cwd, sessionDir, agentHome }) => {
    const user = (text) => ({ role: 'user', content: text });
    const reply = (model, text, stopReason = 'stop') => ({ role: 'assistant', provider: 'atelier', model,
      content: [{ type: 'text', text }], stopReason, usage: { input: 32, output: 16 } });
    for (const [file, id, messages] of [
      [join(sessionDir, 'main.jsonl'), 'feedback-session', [user('Préparer la note de livraison'), reply('scribe', 'Je consulte les vérifications.'),
        reply('scribe', 'La note est prête. Les vérifications sont terminées.'), user('Peux-tu résumer les changements ?'),
        reply('scribe', 'Les réponses terminées peuvent recevoir un avis. Les résultats des sous-agents sont comptés séparément.')]],
      [childFile(agentHome), 'review-session', [user('Relire la note'), reply('lecteur', 'La note est claire. Les étapes de vérification sont documentées.')]],
    ]) {
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, [{ type: 'session', id, cwd, timestamp: stamp }, ...messages.map((message, i) => ({
        type: 'message', id: `m${i}`, parentId: i ? `m${i-1}` : null, timestamp: stamp, message,
      }))].map(JSON.stringify).join('\n') + '\n');
    }
  },
  appOptions: ({ sessionDir, agentHome }) => ({ readInspectorEdges: async () => [{
    parent: join(sessionDir, 'main.jsonl'), child: childFile(agentHome), childId: 'review', name: 'Relecture',
  }] }),
});
const output = process.argv[2] || '.local';
await mkdir(output, { recursive: true });
let browser;
try {
  browser = await launchStudioBrowser();
  const context = await browser.newContext({ locale: 'fr-FR', colorScheme: 'dark', deviceScaleFactor: 2, viewport: { width: 1440, height: 900 } });
  await context.addInitScript(() => {
    localStorage.setItem('prime-studio-theme', 'dark');
    localStorage.setItem('prime-studio.docking.layout', JSON.stringify({ enabled: false }));
  });
  const page = await context.newPage();
  const errors = []; page.on('pageerror', (e) => errors.push(e.message));
  let readOnly = false;
  await page.route('**/api/bootstrap*', async (route) => {
    const response = await route.fetch(), data = await response.json();
    await route.fulfill({ response, json: { ...data, preferences: { ...data.preferences, readOnly } } });
  });
  await page.goto(fixture.url);
  const row = page.locator('#session-list .session-select').filter({ hasText: 'Préparer la note de livraison' });
  await row.click();
  const votes = page.locator('.assistant-text .answer-votes');
  await expect(votes).toHaveCount(2);
  const up = votes.last().locator('[data-vote="up"]'), down = votes.last().locator('[data-vote="down"]');
  await down.focus(); await down.press('Space');
  await expect(down).toHaveAttribute('aria-pressed', 'true');
  await up.click(); await expect(down).toHaveAttribute('aria-pressed', 'false');
  await up.click(); await expect(up).toHaveAttribute('aria-pressed', 'false');
  await up.click(); await expect(up).toHaveAttribute('aria-pressed', 'true');
  await page.reload(); await row.click(); await expect(up).toHaveAttribute('aria-pressed', 'true');
  if (!(await page.locator('#details-panel').isVisible())) await page.locator('#toggle-details').click();
  await page.getByRole('tab', { name: 'Agents', exact: true }).click();
  const child = page.locator('#inspector-agent-list .answer-votes [data-vote="down"]');
  await child.click(); await expect(child).toHaveAttribute('aria-pressed', 'true');
  await up.hover();
  await page.screenshot({ path: join(output, 'b9-votes-answers.png') });
  await page.locator('[data-agent-id="review"]').click();
  await expect(page.locator('.inspector-viewer[open] [data-vote="down"]')).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Escape');
  await page.locator('#inspector-tab-session').click();
  await page.locator('#detail-performance').click();
  const table = page.locator('.performance-dialog [data-group="feedback"]');
  await expect(table.locator('tbody tr')).toHaveCount(2);
  await expect(table.locator('tbody tr').first().locator('th,td')).toHaveText(['atelier/scribe', '1', '0', /100.*%/, '1', '0']);
  await expect(table.locator('tbody tr').last().locator('th,td')).toHaveText(['atelier/lecteur', '0', '1', /0.*%/, '0', '1']);
  await table.scrollIntoViewIfNeeded();
  await page.screenshot({ path: join(output, 'b9-votes-performance.png') });
  readOnly = true; await page.reload(); await row.click();
  await expect(up).toBeHidden();
  expect(errors).toEqual([]);
  console.log('Votes UI passed: finals only, keyboard, switch, clear, reload, child card and history, ranked metrics, read-only.');
} finally { await browser?.close(); await fixture.close(); }
