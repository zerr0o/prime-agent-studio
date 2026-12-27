// The top bar holds what serves where it is, and the conversation in use stays on screen, with its
// message box, when the workspace changes shape: a narrower window, no more tabs, another layout.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launchStudioBrowser } from './fixtures/browser.mjs';
import { layoutCard, openDockMenu, saveLayout, useLayout } from './fixtures/dock-menu.mjs';
import { createCanvasSandbox } from './canvas-sandbox.mjs';

const root = await mkdtemp(join(tmpdir(), 'prime-top-bar-'));
const sandbox = await createCanvasSandbox({ root });
const browser = await launchStudioBrowser();
const errors = [];
let checks = 0;
const ok = (message) => {
  checks++;
  console.log(`ok - ${message}`);
};
const settle = (page, ms = 700) => page.waitForTimeout(ms);
const [FIRST, SECOND] = ['demo-1-0', 'demo-2-0'];

// Two long conversations, to have somewhere to scroll.
const sessions = (await readdir(root, { recursive: true })).filter((name) => name.endsWith('.jsonl'));
for (const id of [FIRST, SECOND]) {
  const file = join(root, sessions.find((name) => name.includes(id)));
  const rows = (await readFile(file, 'utf8')).trim().split('\n');
  let parentId = JSON.parse(rows.at(-1)).id;
  for (let i = 0; i < 40; i++) {
    const timestamp = new Date(Date.now() - 60000 + i).toISOString();
    const author = i % 2 ? { role: 'assistant', stopReason: 'stop', model: 'demo', provider: 'simulation' } : { role: 'user' };
    const content = [{ type: 'text', text: `${id} message ${i} ${'and more to read '.repeat(25)}` }];
    rows.push(JSON.stringify({ type: 'message', id: `${id}-${i}`, parentId, timestamp, message: { ...author, timestamp, content } }));
    parentId = `${id}-${i}`;
  }
  await writeFile(file, `${rows.join('\n')}\n`);
}
const { projects } = await (await fetch(`${sandbox.url}/api/overview`)).json();
const { cwd } = projects.find(({ sessions }) => sessions.some(({ id }) => id === FIRST));

let held = false;
async function open({ width, height = 900, touch = false }) {
  const context = await browser.newContext({
    ...{ viewport: { width, height }, locale: 'fr-FR', reducedMotion: 'reduce' },
    ...(touch && { hasTouch: true, isMobile: true }),
  });
  const page = await context.newPage();
  page.on('pageerror', (error) => errors.push(String(error.stack || error)));
  await page.route(/\/api\/computer-use(\?|$)/, (route) =>
    route.fulfill({
      json: { supported: true, enabled: held, busy: held, owner: held ? { sessionId: 'other', name: 'Essai' } : null, hotkey: 'Ctrl+Alt+Shift+F10' },
    }),
  );
  await page.addInitScript((selection) => {
    if (!localStorage.getItem('prime-studio.selection')) localStorage.setItem('prime-studio.selection', JSON.stringify(selection));
  }, { cwd, sessionId: FIRST, projectOverview: false });
  await page.goto(sandbox.url);
  await page.locator('.session-row').first().waitFor({ state: 'attached' });
  await settle(page, 1000);
  return page;
}
const bar = (page) =>
  page.locator('.header-actions > *').evaluateAll((nodes) => nodes.filter((node) => node.checkVisibility({ visibilityProperty: true })).map((node) => node.id));
const oneLine = (page) =>
  page.locator('.workspace-header').evaluate((header) => {
    const { bottom, height } = header.getBoundingClientRect();
    const buttons = [...header.querySelectorAll('.icon-button, .header-button')].filter((node) => node.checkVisibility());
    return height < 70 && header.scrollWidth <= header.clientWidth && buttons.every((node) => node.getBoundingClientRect().bottom <= bottom);
  });

try {
  const page = await open({ width: 1700 });
  assert.deepEqual(await bar(page), ['toggle-canvas', 'open-docking']);
  await page.locator('#open-docking').click();
  await page.locator('#docking-toggle').click();
  await page.locator('#docking-close-settings').click();
  assert.deepEqual(await bar(page), ['toggle-canvas', 'open-docking', 'toggle-details'], 'the right panel, without tabs only');
  await page.locator('#toggle-details').click();
  assert.equal(await page.locator('#details-panel').isVisible(), false);
  await page.locator('#toggle-details').click();
  assert.ok(await page.locator('#detail-project-roadmap').isVisible(), 'the Roadmap opens from there');
  await page.locator('#open-docking').click();
  await page.locator('#docking-toggle').click();
  await page.locator('#docking-close-settings').click();
  await settle(page);
  assert.deepEqual(await bar(page), ['toggle-canvas', 'open-docking']);
  ok('On a computer: the canvas and the layouts, and the right panel when there are no tabs.');

  for (const [width, touch] of [[1000, false], [820, true], [700, true], [390, true], [320, true]]) {
    const small = await open({ width, touch });
    assert.deepEqual(await bar(small), ['open-roadmap', 'toggle-canvas', 'toggle-details'], `at ${width}`);
    assert.ok(await oneLine(small), `one line at ${width}`);
    if (width === 390) {
      await small.locator('#open-roadmap').tap();
      await small.locator('#roadmap-panel').waitFor();
    }
    await small.context().close();
  }
  ok('On a tablet or a phone: the Roadmap too, and everything on one line.');

  held = true;
  for (const [width, touch] of [[1700, false], [390, true]]) {
    const held = await open({ width, touch });
    await held.locator('#computer-use-stop').waitFor();
    assert.ok(await oneLine(held));
    if (touch) {
      await held.locator('#header-project').click();
      await held.locator('#project-overview').waitFor();
      await held.locator('#computer-use-stop').waitFor();
    }
    await held.locator('#toggle-canvas').click();
    await settle(held, 1200);
    assert.deepEqual(await bar(held), ['computer-use-stop', 'canvas-autozoom', 'toggle-canvas']);
    await held.locator('#computer-use-stop').click({ trial: true });
    await held.context().close();
  }
  held = false;
  ok('An agent that controls the screen can be stopped from everywhere.');

  // ------------------------------------------------- the conversation in use
  await page.locator(`.session-row[data-session-id="${SECOND}"] .session-select`).click();
  await settle(page);
  const second = await page.locator('.dock-tab.is-focused').getAttribute('data-dock-tab');
  assert.notEqual(second, 'conversation');
  await openDockMenu(page, { tab: second });
  await page.locator('[aria-controls="docking-move-menu"]').click();
  await page.locator('#docking-move-menu [data-dock-zone="right"]').first().click();
  await settle(page);
  /** What is read in a conversation: which one, its first visible message, and whether its end is there. */
  const reading = async (scroller) => {
    const [text, atEnd] = await page.locator(scroller).evaluate((node) => {
      const { top } = node.getBoundingClientRect();
      const first = [...node.querySelectorAll('.message')].find((message) => message.getBoundingClientRect().bottom > top + 4);
      return [first.innerText, node.scrollHeight - node.scrollTop - node.clientHeight < 3];
    });
    const [, id, number] = text.match(/(demo-\d-0) message (\d+)/);
    return { id, number: Number(number), atEnd };
  };
  // Another width puts the lines of a message elsewhere: its neighbour can come first.
  const near = (now, before) => now.id === before.id && now.atEnd === before.atEnd && Math.abs(now.number - before.number) <= 1;
  const readUp = async (scroller) => {
    const { x, y, width, height } = await page.locator(scroller).boundingBox();
    await page.mouse.move(x + width / 2, y + height / 2);
    await page.mouse.wheel(0, -2500);
    await settle(page);
    const now = await reading(scroller);
    assert.equal(now.atEnd, false);
    return now;
  };
  const wide = async (value) => {
    await page.setViewportSize({ width: value ? 1700 : 1000, height: 900 });
    await settle(page);
  };
  const shell = `.cvw-shell[data-view="${second}"]`;
  const [column, pane] = ['#conversation-scroll', `${shell} .cvw-scroller`];
  const draft = page.locator(`${shell} [data-cvw="composer"]`);
  assert.equal((await reading(pane)).atEnd, true, 'split, a conversation stays at its end');
  const left = await readUp(column);
  await draft.fill('en cours');
  await wide(false);
  const narrow = await reading(column);
  assert.deepEqual([narrow.id, narrow.atEnd], [SECOND, true], 'narrow, the one in use');
  assert.equal(await page.locator('#composer').inputValue(), 'en cours');
  await wide(true);
  assert.ok(near(await reading(column), left) && (await reading(pane)).atEnd, 'wide again, each where it was read');
  assert.equal(await page.locator('#composer').inputValue(), '', 'its message stays its own');
  const right = await readUp(pane);
  await wide(false);
  assert.ok(near(await reading(column), right), 'narrow, at the same message');
  const later = await readUp(column);
  await wide(true);
  assert.ok(near(await reading(pane), later), 'and where it was read meanwhile');
  // The other one, read without tabs too.
  await wide(false);
  await page.locator(`.session-row[data-session-id="${FIRST}"] .session-select`).click();
  await settle(page);
  const other = await readUp(column);
  assert.equal(other.id, FIRST);
  await page.locator(`.session-row[data-session-id="${SECOND}"] .session-select`).click();
  await settle(page);
  assert.ok(near(await reading(column), later), 'back to one, at its message');
  await wide(true);
  assert.ok(near(await reading(column), other) && near(await reading(pane), later), 'each at its last place');
  // The other one in use, and the window enlarged as with the mouse.
  await wide(false);
  const last = await readUp(column);
  await page.locator(`.session-row[data-session-id="${FIRST}"] .session-select`).click();
  await settle(page);
  for (const width of [1082, 1200, 1400, 1700]) {
    await page.setViewportSize({ width, height: 900 });
    await settle(page, 250);
  }
  await settle(page);
  assert.ok(near(await reading(pane), last), `in use or not: ${JSON.stringify([last, await reading(pane)])}`);
  await page.locator(`button[data-dock-tab="${second}"]`).click();
  await settle(page);
  ok('A narrower window keeps the conversation in use, and each one keeps its place.');

  await wide(false);
  await page.locator('#attachment-files').setInputFiles({ name: 'note.txt', mimeType: 'text/plain', buffer: Buffer.from('bonjour') });
  await page.locator('#composer-form .image-draft').waitFor();
  await wide(true);
  const files = () => Promise.all(['#composer-form', shell].map((place) => page.locator(`${place} .image-draft`).count()));
  assert.deepEqual(await files(), [0, 1], 'a file stays with the conversation that it was given to');
  await page.locator(`${shell} .image-remove`).click();
  await draft.fill('');
  await wide(false);
  await page.locator('#composer').fill('Pose une question avant de continuer.');
  await page.locator('#send-button').click();
  await page.locator('#interactive-questions').getByText('Quelle version faut-il garder ?').first().waitFor();
  await page.locator('#stop-button').click();
  await page.locator('#send-button').waitFor();
  await wide(true);
  await draft.fill('en cours');
  ok('Narrow too, the message box serves the conversation in use: its files, its questions, its stop.');

  await saveLayout(page, 'Deux');
  assert.equal(await layoutCard(page, 'Deux').getAttribute('aria-current'), 'true');
  await page.keyboard.press('Escape');
  await useLayout(page);
  const shown = () => page.locator('.dock-tab.is-conversation').evaluateAll((tabs) => tabs.map((tab) => tab.dataset.dockTab));
  assert.deepEqual(await shown(), [second], 'the default layout keeps the conversation in use');
  await useLayout(page, 'Deux');
  assert.deepEqual((await shown()).toSorted(), ['conversation', second].toSorted());
  assert.equal(await page.locator('.dock-tab.is-focused').getAttribute('data-dock-tab'), second);
  assert.equal(await draft.inputValue(), 'en cours');
  ok('A layout keeps the conversation in use, and what was being written.');

  // The name of a layout: Escape gives up the name, not the dialog.
  await page.locator('#open-docking').click();
  await page.locator('#docking-new-layout').click();
  await page.keyboard.type('Autre');
  await page.keyboard.press('Escape');
  assert.deepEqual(
    [await page.locator('#docking-save-form').isVisible(), await page.locator('#docking-settings').isVisible()],
    [false, true],
  );
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('#docking-settings').isVisible(), false);
  ok('Escape leaves the name first, then the dialog.');

  await page.locator('#open-docking').click();
  const removal = page.locator('.docking-card-delete');
  await removal.focus();
  for (let step = 0; step < 3; step++) await page.keyboard.down('Enter');
  await page.keyboard.up('Enter');
  assert.equal(await removal.count(), 1, 'a key held down is one press');
  // The interface refreshes its titles every ten seconds.
  await page.waitForTimeout(11000);
  assert.equal(await removal.innerText(), 'Supprimer');
  assert.ok(await removal.evaluate((node) => node === document.activeElement));
  await page.keyboard.press('Enter');
  assert.equal(await removal.count(), 0);
  ok('A layout is deleted in two presses, however long the second one takes.');
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ checks, errors }));
} finally {
  await browser.close();
  await sandbox.close();
  await rm(root, { recursive: true, force: true, maxRetries: 5 });
}
