// What a page asks of the user, the files it wants and those it gives: on the PC and on a phone. The
// interface, the gateway, the server and the page are real, only Windows is played.
import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { expect } from '@playwright/test';
import { CODE, createAfarSandbox } from './browser-afar-sandbox.mjs';

const captures = resolve('.local/device-ui');
await mkdir(captures, { recursive: true });
const sandbox = await createAfarSandbox();
const { native, pc, site } = sandbox;
const sid = 'demo-1-0';
const files = `${site}/fichiers`;
const errors = [];
let checks = 0;
const ok = (message) => console.log(`ok ${++checks} - ${message}`);
const until = (read, wanted) => expect.poll(read, { timeout: 15000 }).toEqual(wanted);
const text = (panel, name) => () =>
  panel.locator(`${name} :is(strong, p, .browser-line > span, button)`).evaluateAll((all) => all.map((node) => node.innerText.trim()).filter(Boolean));
const page = () => native.page(sid);
const read = () => page().locator('#read').innerText().then((all) => all.trim());

async function go(panel, address) {
  const field = panel.locator('.browser-url input');
  await expect(field).toBeEnabled({ timeout: 15000 });
  await field.fill(address);
  await field.press('Enter');
  await until(async () => (await page()?.url()) === address, true);
}
const action = (panel, name) => panel.locator(`[data-action="${name}"]`);

try {
  pc.on('pageerror', (error) => errors.push(String(error.stack || error)));
  await pc.locator(`.session-row[data-session-id="${sid}"] .session-select`).click();
  await pc.locator('button[data-dock-tab="browser"]').click();
  const here = pc.locator('.browser-panel:visible');
  await go(here, files);
  await action(here, 'take').click();
  await expect(action(here, 'take')).toHaveAttribute('data-owner', 'user');

  // -------------------------------------------------------- questions, on the PC
  const asked = here.locator('.browser-question');
  let call = Promise.all([native.ask(sid, 'camera'), native.ask(sid, 'microphone')]);
  await until(text(here, '.browser-question'), [
    `${site.slice(7)} demande à :`,
    'Utiliser la caméra du PC',
    'Utiliser le micro du PC',
    'Autoriser une fois',
    'Toujours pour ce domaine',
    'Refuser',
  ]);
  await pc.screenshot({ path: join(captures, 'site-question-pc.png') });
  await action(asked, 'once').click();
  assert.deepEqual(await call, [true, true]);
  await expect(asked).toBeHidden();
  assert.equal(await native.ask(sid, 'camera'), true, 'not asked twice on the same site');
  await go(here, `${site}/anime`);
  assert.equal(await native.ask(sid, 'camera'), true, 'nor by another page of it');
  const other = files.replace('127.0.0.1', 'localhost');
  await go(here, other);
  call = native.ask(sid, 'camera');
  await until(() => text(here, '.browser-question')().then(([title]) => title), `${other.slice(7, -9)} demande à :`);
  await go(here, files);
  assert.equal(await call, false, 'left without an answer');
  await expect(asked).toBeHidden();
  ok('One question for a call, for this site only and until it is left.');

  const lock = action(here, 'siteChoices');
  const choices = here.locator('.browser-choices');
  // Around the text of the address, a click is for the address.
  const { width } = await here.locator('.browser-url').boundingBox();
  await here.locator('.browser-url').click({ position: { x: width - 6, y: 3 } });
  await expect(here.locator('.browser-url input')).toBeFocused();
  await expect(choices).toBeHidden();
  await lock.click();
  await until(text(here, '.browser-choices'), ['Aucune autorisation accordée ou refusée pour ce site.']);
  await lock.click();
  await expect(choices).toBeHidden();
  call = native.ask(sid, 'geolocation');
  await action(asked, 'always').click();
  assert.equal(await call, true);
  call = native.ask(sid, 'notifications');
  await action(asked, 'deny').click();
  assert.equal(await call, false);
  assert.equal(await native.ask(sid, 'notifications', false), false);
  await lock.click();
  await until(text(here, '.browser-choices'), [
    'Connaître la position du PC',
    'Autorisé',
    'Redemander',
    'Afficher des notifications sur le PC',
    'Refusé',
    'Redemander',
  ]);
  await pc.screenshot({ path: join(captures, 'site-choices-pc.png') });
  await action(choices, 'askAgain').last().click();
  await until(text(here, '.browser-choices'), ['Connaître la position du PC', 'Autorisé', 'Redemander']);
  call = native.ask(sid, 'notifications');
  await action(asked, 'once').click();
  assert.equal(await call, true, 'asked again');
  await lock.click();
  ok('What was decided is behind the padlock, and can be asked again.');

  // -------------------------------------------------------- downloads, on the PC
  const list = here.locator('.browser-downloads');
  await page().locator('#report').click();
  await until(text(here, '.browser-downloads'), ['rapport.txt', '22 o', 'Ouvrir le dossier']);
  assert.equal(await readFile(join(sandbox.downloads, 'rapport.txt'), 'utf8'), 'Un rapport de la page.');
  await page().locator('#blank').click();
  await expect(list.locator('.browser-line')).toHaveCount(2);
  await expect(here.locator('.browser-tab')).toHaveCount(1);
  assert.equal(page().url(), files, 'the tab opened for a file only is gone');
  await page().locator('#slow').click();
  await expect(action(list, 'cancelDownload')).toHaveCount(1);
  await pc.screenshot({ path: join(captures, 'site-downloads-pc.png') });
  await action(list, 'cancelDownload').click();
  await until(() => text(here, '.browser-downloads')().then((all) => all.slice(0, 2)), ['lent.bin', 'Interrompu']);
  for (let left = 3; left--; ) await action(list, 'dismissDownload').first().click();
  await expect(list).toBeHidden();
  await expect(action(here, 'downloads')).toBeHidden();
  await action(here, 'take').click();
  await expect(action(here, 'take')).toHaveAttribute('data-owner', 'agent');
  await page().locator('#report').click();
  await pc.waitForTimeout(500);
  await expect(list).toBeHidden();
  ok('Downloads of the user, listed, stopped and put away; none for the agent.');

  // ------------------------------------------------------------------ on a phone
  const context = await sandbox.browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true, locale: 'fr-FR' });
  const phone = await context.newPage();
  phone.on('pageerror', (error) => errors.push(String(error.stack || error)));
  await phone.goto(sandbox.device);
  await phone.locator('#code').fill(CODE);
  await phone.locator('button[type=submit]').click();
  await phone.locator('.session-row').first().waitFor({ state: 'attached' });
  await phone.evaluate(() => [...document.querySelectorAll('button')].find((node) => node.textContent.trim() === 'Plus tard')?.click());
  await phone.locator('#toggle-sidebar').tap();
  await phone.locator(`.session-row[data-session-id="${sid}"] .session-select`).tap();
  await phone.waitForTimeout(500);
  await phone.locator('#toggle-details').tap();
  await phone.locator('#inspector-tab-browser').tap();
  const there = phone.locator('#inspector-browser .browser-panel');
  await expect(action(there, 'showHere')).toBeVisible({ timeout: 15000 }).then(() => action(there, 'showHere').tap(), () => {});
  await expect(there.locator('video.browser-device')).toBeVisible({ timeout: 15000 });
  await action(there, 'take').tap();
  await expect(action(there, 'take')).toHaveAttribute('data-owner', 'user');
  call = native.ask(sid, 'camera');
  await until(text(there, '.browser-question'), [`${site.slice(7)} demande à :`, 'Utiliser la caméra du PC', 'Autoriser une fois', 'Toujours pour ce domaine', 'Refuser']);
  await phone.screenshot({ path: join(captures, 'site-question-phone.png') });
  await action(there, 'deny').tap();
  assert.equal(await call, false);

  /** A touch on the page of the PC. */
  const tap = async (selector) => {
    const [box, frame] = [await page().locator(selector).boundingBox(), await there.locator('.browser-frame').boundingBox()];
    // A phone shows it a little reduced.
    const by = frame.width / (await page().evaluate(() => innerWidth));
    await phone.touchscreen.tap(frame.x + (box.x + 20) * by, frame.y + (box.y + box.height / 2) * by);
  };
  const photo = { name: 'été : à la mer?.png', mimeType: 'image/png', buffer: Buffer.concat([Buffer.from('une photo '), Buffer.alloc(2_500_000, 'x')]) };
  let chooser = phone.waitForEvent('filechooser');
  await tap('#join');
  await (await chooser).setFiles(photo);
  await until(read, 'été _ à la mer_.png 2500010 une photo xxxxxxxxxx');
  await expect(there.locator('.browser-wanted')).toBeHidden();
  chooser = phone.waitForEvent('filechooser');
  await tap('#joins');
  const second = await chooser;
  assert.ok(second.isMultiple());
  assert.equal(await second.element().getAttribute('accept'), 'image/*');
  await phone.screenshot({ path: join(captures, 'site-file-phone.png') });
  await second.setFiles(['deux.png', 'trois.png', 'vide.png'].map((name) => ({ name, mimeType: 'image/png', buffer: Buffer.from(name === 'vide.png' ? '' : name) })));
  await until(read, 'deux.png 8 deux.png\ntrois.png 9 trois.png\nvide.png 0');
  await phone.waitForTimeout(300);
  chooser = phone.waitForEvent('filechooser');
  await tap('#join');
  await chooser;
  await action(there, 'cancelFiles').tap();
  await expect(there.locator('.browser-wanted')).toBeHidden();
  ok('A page of the PC gets the files of the phone, in order.');

  await tap('#report');
  await until(text(there, '.browser-downloads'), ['rapport.txt', '22 o', 'Enregistrer sur cet appareil']);
  await phone.screenshot({ path: join(captures, 'site-downloads-phone.png') });
  const saved = phone.waitForEvent('download');
  await action(there, 'saveDownload').tap();
  const file = await saved;
  assert.equal(file.suggestedFilename(), 'rapport.txt');
  assert.equal(await readFile(await file.path(), 'utf8'), 'Un rapport de la page.');
  ok('What the page downloads on the PC can be saved on the phone.');

  await action(there, 'dismissDownload').tap();
  await expect(there.locator('.browser-downloads')).toBeHidden();
  await phone.waitForTimeout(600);
  chooser = phone.waitForEvent('filechooser');
  await tap('#join');
  await chooser;
  await expect(there.locator('.browser-wanted')).toBeVisible();
  await action(here, 'showHere').click();
  await expect(there.locator('.browser-wanted')).toBeHidden({ timeout: 15000 });
  assert.equal(await phone.locator('.toast').count(), 0, 'nothing more to say than what the panel says');
  ok('Taken back on the PC, the page asks the phone for nothing more.');

  assert.deepEqual(errors, []);
  console.log(`${checks} checks passed.`);
} finally {
  await sandbox.close();
}
