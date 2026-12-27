// The Activity panel as a tab, a window of the canvas and on a phone: commands with their live
// output, wake-ups to pause, resume and delete. Scripted agents, no engine and no account.
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect } from '@playwright/test';
import { createLanGateway, hashAccessCode } from '../lib/lan.mjs';
import { createCanvasSandbox } from './canvas-sandbox.mjs';
import { launchStudioBrowser } from './fixtures/browser.mjs';

const root = await mkdtemp(join(tmpdir(), 'prime-activity-ui-'));
const shots = resolve('test-results');
await mkdir(shots, { recursive: true });
const sandbox = await createCanvasSandbox({ root });
const browser = await launchStudioBrowser({ channel: 'chrome' });
const errors = [];
const step = (text) => console.log(`ok - ${text}`);
const inMinutes = (minutes) => new Date(Date.now() + minutes * 60000).toISOString();
// In five hours: with its date when the test runs in the evening.
const laterToday = /Réveil (à|le) /;
async function open(options = {}, url = sandbox.url, code = '') {
  const context = await browser.newContext({ locale: 'fr-FR', viewport: { width: 1440, height: 900 }, ...options });
  if (code) await context.request.post(`${url}/lan/login`, { form: { code } });
  const page = await context.newPage();
  page.on('pageerror', (error) => errors.push(error.stack));
  await page.goto(url);
  return page;
}
const start = (item, message) =>
  fetch(`${sandbox.url}/api/runs`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sessionId: `demo-0-${item}`, cwd: sandbox.projects[0].cwd, message }),
  });
// What the page does by itself every ten seconds.
const refresh = (page) => page.evaluate(() => void window.dispatchEvent(new Event('online')));
const row = (page, id) => page.locator(`#sidebar .session-row[data-session-id="${id}"]`);

try {
  const page = await open();
  const panel = page.locator('.activity-panel:visible');
  const chip = page.locator('.activity-chip:visible');
  const card = (text) => panel.locator('.activity-card').filter({ hasText: text });
  const tab = page.locator('button[data-dock-tab="activity"]');

  await row(page, 'demo-0-1').locator('.session-select').click();
  await expect(page.locator('.message.user').last()).toBeVisible();
  await expect(chip).toHaveCount(0);
  step('A conversation with nothing running and no wake-up says nothing');

  sandbox.programme(0, 1, { minutes: 10, label: 'Suivi du déploiement', instruction: 'Vérifie le déploiement.', runCount: 12, nextRunAt: inMinutes(4) });
  const request = `Résume les nouvelles demandes.\n\n${'Classe-les par projet, et signale celles qui bloquent une version. '.repeat(3)}`;
  sandbox.programme(2, 0, { minutes: 1440, instruction: request, nextRunAt: inMinutes(300) });
  await start(1, 'Lance le serveur.');
  await refresh(page);
  await expect(chip).toHaveText('1 commande en cours · Réveil dans 4 min', { timeout: 30000 });
  await expect(page.locator('.run-status:visible')).toContainText('Attend la fin d’une commande');
  await expect(row(page, 'demo-0-1').locator('.session-wake')).toHaveAttribute('aria-label', 'Réveil programmé');
  await expect(row(page, 'demo-0-2').locator('.session-wake')).toHaveCount(0);
  step('A conversation says under its composer what it has running and when it wakes');

  await chip.click();
  await expect(tab).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('.message.user').last()).toBeVisible();
  await expect(panel.locator('.activity-summary')).toHaveText('1 commande en cours · 2 réveils');
  await expect(panel.locator('.activity-heading').first()).toHaveText('Cette conversation');
  await expect(card('Suivi du déploiement')).toContainText('Prochain dans 4 min · Toutes les 10 min · 12 fois');
  await expect(card('Résume')).toContainText('Tous les jours');
  // The panel counts every second without taking away what the user selects.
  const instruction = card('Suivi du déploiement').locator('.activity-instruction');
  await instruction.evaluate((node) => getSelection().selectAllChildren(node));
  await page.waitForTimeout(2200);
  assert.equal(await page.evaluate(() => getSelection().toString().trim()), 'Vérifie le déploiement.');
  step('The tab opens with the other tools, next to the conversation');

  const command = card('npm run dev');
  const output = command.locator('.activity-output');
  await expect(output).toBeHidden();
  await command.locator('.activity-toggle').click();
  const whole = command.locator('.activity-command');
  await expect(whole).toHaveText(/^cd "C:.*--no-fund \\\n {2}&& npm run dev -- --host --port 5173$/);
  assert.ok(await whole.evaluate((node) => node.scrollWidth <= node.clientWidth && node.scrollHeight <= node.clientHeight));
  await expect(output).toContainText('VITE v7.1.0  ready');
  assert.doesNotMatch(await output.textContent(), /\x1b|\[32m/);
  await expect(output.locator('a')).toHaveAttribute('href', 'http://localhost:5173/');
  const lines = async () => (await output.textContent()).split('\n').length;
  const before = await lines();
  await expect.poll(lines).toBeGreaterThan(before);
  // Selecting a line keeps it: the output waits.
  await output.evaluate((node) => getSelection().selectAllChildren(node));
  const selected = await lines();
  await page.waitForTimeout(2500);
  assert.equal(await lines(), selected);
  await page.evaluate(() => getSelection().removeAllRanges());
  await expect.poll(lines).toBeGreaterThan(selected);
  await page.screenshot({ path: join(shots, 'activity-tab.png'), animations: 'disabled' });
  step('A press unfolds the whole command, and its output live, without the codes of the terminal, with its links');

  const asked = card('Résume').locator('.activity-instruction > summary');
  const cut = () => asked.evaluate((node) => node.scrollHeight > node.clientHeight + 1);
  assert.equal(await cut(), true, 'two lines at first');
  await asked.click();
  assert.equal(await cut(), false);
  step('A press unfolds the instruction of a wake-up too');

  await command.getByRole('button', { name: 'Arrêter' }).click();
  await expect(command).toContainText('Échec (code 1)');
  await expect(command.getByRole('button', { name: 'Arrêter' })).toBeHidden();
  await expect(command).toHaveCount(0, { timeout: 15000 });
  await refresh(page);
  await expect(chip).toHaveText('Réveil dans 4 min');
  step('Stopping a command shows its end, then the conversation goes on without it');

  const wakeUp = card('Suivi du déploiement');
  await wakeUp.getByRole('button', { name: 'Mettre en pause' }).click();
  await expect(wakeUp).toContainText('En pause');
  await expect(chip).toHaveText('Réveils en pause');
  await expect(row(page, 'demo-0-1').locator('.session-wake')).toHaveAttribute('aria-label', 'Réveils en pause');
  await page.reload();
  await expect(wakeUp).toContainText('En pause');
  await wakeUp.getByRole('button', { name: 'Reprendre' }).click();
  await expect(wakeUp).toContainText('Prochain dans 10 min');
  await wakeUp.getByRole('button', { name: 'Options du réveil' }).click();
  const remove = page.getByRole('button', { name: 'Supprimer le réveil' });
  const [button, menu] = await Promise.all([
    wakeUp.getByRole('button', { name: 'Options du réveil' }).boundingBox(),
    remove.boundingBox(),
  ]);
  assert.ok(menu.y >= button.y + button.height && menu.y < button.y + button.height + 24, 'the menu opens under its button');
  await remove.click();
  await expect(wakeUp).toHaveCount(0);
  await expect(chip).toHaveCount(0);
  step('A wake-up is paused, also after a reload, resumed, then deleted from its menu');

  await panel.locator('.activity-conversation').click();
  await expect(panel.locator('.activity-heading')).toHaveText('Cette conversation');
  await expect(chip).toContainText(laterToday);
  step('The other conversations are listed below, and one press opens them');

  sandbox.programme(0, 2, { minutes: 10, instruction: 'Relis les journaux.\n\nPuis corrige.', nextRunAt: inMinutes(0) });
  await row(page, 'demo-0-2').locator('.session-select').click();
  const notice = page.locator('.goal-notice:visible').last();
  await expect(notice).toContainText('Relis les journaux. Puis corrige.', { timeout: 15000 });
  await notice.locator('summary').click();
  await expect(notice.locator('.goal-notice-text')).toHaveText('Relis les journaux.\n\nPuis corrige.');
  await expect(card('Relis les journaux')).toContainText('1 fois', { timeout: 15000 });
  step('When it is due, the conversation goes on by itself, from a line that says why');

  const pane = page.locator('.dock-panel-frame').filter({ has: notice });
  const resize = (width) =>
    pane.evaluate((node, value) => Object.assign(node.style, { width: value, maxWidth: value, transition: 'none' }), width);
  for (const width of [300, 420, 700]) {
    await resize(`${width}px`);
    const [name, context, activity] = await Promise.all(
      [notice.locator('summary > :has(+ .goal-notice-preview)'), pane.locator('.composer-status > .composer-context-gauge'), pane.locator('.activity-chip')]
        .map((item) => item.boundingBox()),
    );
    assert.ok(name.height < 20, `${width} px: its name on one line`);
    assert.ok(activity.x > context.x + context.width && Math.abs(activity.y - context.y) < 2, `${width} px: next to the context`);
  }
  await resize('');
  step('In a small pane, the line keeps its name whole, and the activity stays next to the context');

  await page.locator('#toggle-canvas').click();
  await expect(chip.first()).toBeVisible();
  // The window in use: the others only take it at the first press.
  await page.locator('.canvas-window[aria-label^="Accélérer le mixage"] .activity-chip').click();
  const window = page.locator('.canvas-window:has(.canvas-window-icon[data-dock-type="activity"])');
  await expect(window).toBeVisible();
  await expect(window.locator('.activity-card').first()).toBeVisible();
  await page.waitForTimeout(700);
  await page.screenshot({ path: join(shots, 'activity-canvas.png'), animations: 'disabled' });
  step('On the canvas, it is a window linked to its conversation');

  const phone = await open({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  await phone.locator('#toggle-sidebar').tap();
  const phoneRow = row(phone, 'demo-0-2').locator('.session-select');
  if (!(await phoneRow.isVisible())) await phone.locator('.project-row').filter({ hasText: 'Atelier audio' }).tap();
  await phoneRow.tap();
  await phone.locator('.activity-chip:visible').tap();
  const dialog = phone.locator('.activity-dialog');
  await expect(dialog.locator('.activity-card').first()).toBeVisible();
  const inside = await dialog.locator('.activity-panel').evaluate((node) => node.scrollWidth <= node.clientWidth);
  assert.ok(inside, 'nothing wider than the screen');
  for (const target of await dialog.locator('.activity-card button:visible').all())
    assert.ok((await target.boundingBox()).height >= 40, 'large enough for a finger');
  await phone.screenshot({ path: join(shots, 'activity-phone.png'), animations: 'disabled' });
  await dialog.getByRole('button', { name: 'Fermer' }).tap();
  await expect(dialog).toBeHidden();
  await phone.locator('.activity-chip:visible').tap();
  await dialog.locator('.activity-conversation').tap();
  await expect(dialog).toBeHidden();
  await expect(phone.locator('.activity-chip:visible')).toContainText(laterToday);
  step('On a phone, it covers the conversation, with targets for the finger, and leaves for another one');

  const salt = 'e54d6dd09bb15f7c347b38b671472aa9';
  /** A device of the network, through the gateway that every remote access uses. */
  async function remote(readOnly, options) {
    const gateway = createLanGateway({
      host: '127.0.0.1',
      port: 0,
      upstreamPort: new URL(sandbox.url).port,
      config: { readOnly, salt, codeHash: hashAccessCode('49283175', salt) },
    });
    await new Promise((done) => gateway.listen(0, '127.0.0.1', done));
    const device = await open(options, `http://127.0.0.1:${gateway.address().port}`, '49283175');
    const close = async () => {
      await device.context().close();
      gateway.closeAllConnections();
      await new Promise((done) => gateway.close(done));
    };
    return { device, close };
  }
  const tablet = await remote(false, { viewport: { width: 1280, height: 800 }, hasTouch: true, isMobile: true });
  sandbox.programme(0, 1, { minutes: 10, label: 'Suivi à distance', instruction: 'Vérifie.', nextRunAt: inMinutes(5) });
  await start(1, 'Lance le serveur.');
  await row(tablet.device, 'demo-0-1').locator('.session-select').tap();
  await tablet.device.locator('.activity-chip:visible').tap();
  const remoteCard = (text) => tablet.device.locator('.activity-card:visible').filter({ hasText: text });
  await remoteCard('npm run dev').getByRole('button', { name: 'Arrêter' }).tap();
  await expect(remoteCard('npm run dev')).toContainText('Échec (code 1)');
  const distant = remoteCard('Suivi à distance');
  await distant.getByRole('button', { name: 'Mettre en pause' }).tap();
  await expect(distant).toContainText('En pause');
  await distant.getByRole('button', { name: 'Reprendre' }).tap();
  await expect(distant).toContainText('Prochain dans 10 min');
  await distant.getByRole('button', { name: 'Options du réveil' }).tap();
  await tablet.device.getByRole('button', { name: 'Supprimer le réveil' }).tap();
  await expect(distant).toHaveCount(0);
  await tablet.close();
  step('A tablet with full control stops a command, pauses, resumes and deletes a wake-up');

  const { device: away, close: leave } = await remote(true);
  await expect(away.locator('html')).toHaveAttribute('data-read-only', 'true');
  await row(away, 'demo-0-2').locator('.session-select').click();
  // Its composer is hidden: from the Session tab.
  await away.locator('button[data-dock-tab="session"]').click();
  await away.locator('#detail-activity').click();
  await expect(away.locator('.activity-card:visible').first()).toBeVisible();
  await expect(away.locator('.activity-card .icon-button:visible')).toHaveCount(0);
  const [{ id }] = (await (await fetch(`${sandbox.url}/api/overview`)).json()).wakeUps;
  assert.equal(await away.evaluate(async (path) => (await fetch(path, { method: 'POST' })).status, `/api/wake-ups/${id}/pause`), 405);
  await leave();
  step('Read-only access sees the same, without any action');

  assert.deepEqual(errors, []);
  console.log('Activity UI PASS');
} finally {
  await browser.close();
  await sandbox.close();
  await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
}
