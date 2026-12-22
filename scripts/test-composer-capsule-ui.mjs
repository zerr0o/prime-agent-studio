// Reference, skill and command capsules in the composer (public/composer.js createMirror).
// A media reference lands at the caret the composer retained while the focus
// moved to the panel, shows up as a visible pill painted exactly over its
// characters, stays plain text for the draft and the send, and belongs to the
// pane that received it. Isolated fixture only: temp project, synthetic
// conversations, one real local file, inert runtime. Never reads user sessions.
import assert from 'node:assert/strict';
import { expect } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createIsolatedApp } from './fixtures/isolated-app.mjs';
import { launchStudioBrowser } from './fixtures/browser.mjs';
import { PNG_BASE64 } from './fixtures/pixel.mjs';
import { CLASSIC_LAYOUT } from './fixtures/ui-fix-shell-helpers.mjs';

const out = process.argv[2] || 'test-results';
const SESSION_A = 'capsule-conversation-a';
const SESSION_B = 'capsule-conversation-b';
const REFERENCE = 'media/capture.png';
const CAPSULE = `\`${REFERENCE}\``;
const COMMANDS = [
  { name: 'goal', source: 'native', supported: true, description: 'Objectif persistant' },
  { name: 'compact', source: 'native', supported: true, description: 'Résumer le contexte' },
  { name: 'review', source: 'prompt', supported: true, description: 'Relire un fichier' },
  { name: 'skill:archify', source: 'skill', supported: true, description: 'Dessiner une architecture' },
  { name: 'skill:critic-it', source: 'skill', supported: true, description: 'Critiquer puis corriger' },
];
const runs = [];

const fixture = await createIsolatedApp({
  prefix: 'prime-agent-capsule-',
  runtime: {
    getStatus: async () => ({ available: true, version: 'fixture', nodeVersion: process.versions.node }),
    getModels: async () => ({
      models: [{ id: 'fixture/model', name: 'Fixture', provider: 'fixture' }],
      configuredProviders: ['fixture'],
      default: { model: 'fixture/model', thinking: 'medium' },
    }),
    async start(input) {
      const sessionId = input.sessionId || randomUUID();
      let settle;
      const done = new Promise((resolve) => (settle = resolve));
      runs.push(() => {
        input.onEvent({ kind: 'done', sessionId, status: 'completed', code: 0 });
        settle({ status: 'completed', code: 0 });
      });
      return { done, cancel: () => settle({ status: 'stopped', code: 0 }) };
    },
    close: async () => {},
  },
  appOptions: { openDirectory: async () => {}, commands: { list: async () => ({ commands: COMMANDS }) } },
  seed: async ({ cwd, sessionDir, dataDir }) => {
    await mkdir(join(cwd, 'media'), { recursive: true });
    await writeFile(join(cwd, 'media', 'capture.png'), Buffer.from(PNG_BASE64, 'base64'));
    // Complete setup (provider, main and subagent models): sending is allowed.
    await writeFile(
      join(dataDir, 'subagent-defaults.json'),
      JSON.stringify({
        version: 1,
        revision: 'fixture',
        global: { model: 'fixture/model', thinking: '' },
        projects: {},
      }),
    );
    const at = (minute) => new Date(Date.UTC(2026, 11, 18, 10, minute)).toISOString();
    const transcript = (id, title) => [
      { type: 'session', id, cwd, timestamp: at(0), version: 3 },
      { type: 'session_info', id: `${id}-name`, parentId: null, name: title, timestamp: at(0) },
      {
        type: 'message',
        id: `${id}-user`,
        parentId: `${id}-name`,
        timestamp: at(1),
        message: { role: 'user', content: title },
      },
      {
        type: 'message',
        id: `${id}-answer`,
        parentId: `${id}-user`,
        timestamp: at(2),
        // The capsule form itself: a Markdown-rendered message turns this exact
        // code span into a clickable file link (public/file-links.js).
        message: { role: 'assistant', content: `Rendu : \`${REFERENCE}\``, stopReason: 'stop' },
      },
    ];
    for (const [id, title] of [
      [SESSION_A, 'Capsule conversation A'],
      [SESSION_B, 'Capsule conversation B'],
    ])
      await writeFile(
        join(sessionDir, `${id}.jsonl`),
        transcript(id, title).map(JSON.stringify).join('\n') + '\n',
      );
  },
});
await mkdir(out, { recursive: true });

// Geometry of one painted pill against the characters it must cover: the token
// offset is measured again with the font of the textarea, so a drift between
// the mirror and the real text fails here instead of being seen in a screenshot.
const measure = (page, selector, index = 0) =>
  page.evaluate(([target, index]) => {
    const textarea = document.querySelector(target);
    const layer = textarea.parentElement.querySelector('.composer-mirror');
    const inner = layer?.querySelector('div');
    const capsule = layer?.querySelectorAll('.composer-capsule')[index];
    if (!capsule || layer.hidden) return { capsules: 0 };
    const style = getComputedStyle(textarea);
    const context = document.createElement('canvas').getContext('2d');
    context.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    const token = capsule.textContent;
    // Offset in the text, then in its own line (these texts never wrap).
    let offset = 0;
    for (let node = capsule.previousSibling; node; node = node.previousSibling) offset += node.textContent.length;
    const lines = textarea.value.slice(0, offset).split('\n');
    const before = lines.at(-1);
    const field = textarea.getBoundingClientRect();
    const box = capsule.getBoundingClientRect();
    const padding = parseFloat(getComputedStyle(capsule).paddingLeft);
    return {
      capsules: layer.querySelectorAll('.composer-capsule').length,
      token,
      kind: capsule.dataset.kind,
      exact: textarea.value.slice(offset, offset + token.length) === token,
      lineDrift: Math.abs(
        box.top + box.height / 2 -
          (field.top + parseFloat(style.paddingTop) + (lines.length - 0.5) * parseFloat(style.lineHeight)),
      ),
      position: getComputedStyle(layer).position,
      pointerEvents: getComputedStyle(layer).pointerEvents,
      mirrorColor: getComputedStyle(inner).color,
      background: getComputedStyle(capsule).backgroundColor,
      // The pill padding is cancelled by an equal negative margin: its border
      // box starts exactly one padding before the first painted character.
      drift: Math.abs(
        box.left + padding - (field.left + parseFloat(style.paddingLeft) + context.measureText(before).width),
      ),
      inside: box.top >= field.top - 1 && box.bottom <= field.bottom + 1,
      width: box.width,
      height: box.height,
    };
  }, [selector, index]);

// Skills and commands: same full-width field, one pill per mention on its own
// characters, removed whole by one Backspace, restored by Ctrl+Z.
async function mentions(page, selector, shot) {
  const input = page.locator(selector);
  const text = 'Avec /skill:archify\npuis /skill:critic-it ici';
  const box = () => input.evaluate((node) => [node.getBoundingClientRect().width, node.clientWidth]);
  await input.fill('');
  const empty = await box();
  const paint = async (value, expected) => {
    await input.fill(value);
    await expect.poll(async () => (await measure(page, selector)).capsules).toBe(expected.length);
    for (const [index, kind] of expected.entries()) {
      const pill = await measure(page, selector, index);
      assert.equal(pill.kind, kind);
      assert.ok(pill.exact && pill.inside, `the pill covers its own characters: ${JSON.stringify(pill)}`);
      assert.ok(pill.drift < 2.5 && pill.lineDrift < 2.5, `the pill follows its characters: ${JSON.stringify(pill)}`);
    }
    assert.deepEqual(await box(), empty, 'a mention takes no width from the field');
  };
  await paint('/skill:arch', []); // A name still being typed promises nothing.
  await paint('/compact /skill:archify', ['native']); // Plain arguments: not read as a skill.
  await paint('/review a.js\n/skill:archify', ['prompt', 'skill']);
  await paint(text, ['skill', 'skill']);
  // The pill lies behind the text, never over it.
  assert.ok(
    await input.evaluate((node) => {
      const layer = node.parentElement.querySelector('.composer-mirror');
      return getComputedStyle(node).position === 'relative' && layer.compareDocumentPosition(node) & 4;
    }),
  );
  // A long draft wraps the same way in both layers, capsules included.
  await input.fill(`${'mot '.repeat(30)}/skill:critic-it ${'suite '.repeat(30)}/skill:archify fin`);
  const [lines, painted] = await input.evaluate((node) => [
    node.scrollHeight,
    node.parentElement.querySelector('.composer-mirror > div').scrollHeight,
  ]);
  assert.ok(Math.abs(lines - painted) <= 1, `same wrapping in both layers (${lines}px, ${painted}px)`);
  await input.fill(text);
  await input.evaluate((node) => node.setSelectionRange(19, 19));
  await input.press('Backspace');
  await expect(input).toHaveValue('Avec \npuis /skill:critic-it ici');
  await input.press('Control+z');
  await expect(input).toHaveValue(text);
  // Elsewhere, and on a reference, Backspace stays a one-character edit.
  await input.fill(`${CAPSULE}`);
  await input.press('Backspace');
  await expect(input).toHaveValue(CAPSULE.slice(0, -1));
  await input.fill(`/goal finir ${CAPSULE} avec /skill:archify\net /skill:critic-it`);
  await expect.poll(async () => (await measure(page, selector)).capsules).toBe(4);
  await input.locator('xpath=ancestor::form').screenshot({ path: join(out, shot) });
}

const insert = (page, selector, item) =>
  page.evaluate(
    async ({ target, reference }) => {
      const composer = await import('/public/composer.js');
      // The host composer is the module scope itself; a pane is addressed by
      // its own scope, exactly like public/app.js routes the active composer.
      if (target === '#composer') return composer.insertComposerReference(reference.item, reference.options);
      const node = document.querySelector(target);
      return composer.createComposer(() => node).insertReference(reference.item, reference.options);
    },
    { target: selector, reference: item },
  );

let browser;
const watchdog = setTimeout(() => {
  console.error('WATCHDOG composer capsule exceeded 150 s');
  void browser?.close();
  void fixture.close();
  process.exit(2);
}, 150000);
try {
  browser = await launchStudioBrowser();

  // --- 1. Classic host composer -----------------------------------------
  const context = await browser.newContext({
    locale: 'fr-FR',
    colorScheme: 'dark',
    viewport: { width: 1400, height: 900 },
  });
  await context.addInitScript(
    ({ cwd, session, layout }) => {
      localStorage.setItem('prime-studio.preferences', JSON.stringify({ theme: 'dark' }));
      localStorage.setItem('prime-studio.selection', JSON.stringify({ cwd, sessionId: session }));
      localStorage.setItem('prime-studio.docking.layout', JSON.stringify(layout));
    },
    { cwd: fixture.cwd, session: SESSION_A, layout: CLASSIC_LAYOUT },
  );
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(fixture.url);
  await expect(page.locator('#connection-label')).toContainText('connecté');
  const input = page.locator('#composer');
  await expect(input).toBeVisible();
  const form = page.locator('#composer-form');

  // The caret the user places, then a click that moves the focus away: this is
  // what happens when a media tile is clicked in another panel.
  await input.click();
  await input.fill('regarde ce rendu');
  await input.press('Home');
  for (let step = 0; step < 8; step++) await input.press('ArrowRight');
  const height = await form.evaluate((node) => node.getBoundingClientRect().height);
  await page.locator('#messages').click();
  assert.notEqual(
    await page.evaluate(() => document.activeElement?.id || ''),
    'composer',
    'the composer must have lost the focus before the insertion',
  );

  assert.equal(
    await insert(page, '#composer', {
      item: { path: REFERENCE, cwd: fixture.cwd, name: 'capture.png', kind: 'image' },
      options: { cwd: fixture.cwd },
    }),
    true,
  );
  // Inserted at the retained caret, nothing of the draft replaced.
  await expect(input).toHaveValue(`regarde ${CAPSULE} ce rendu`);
  assert.deepEqual(
    await input.evaluate((node) => [node.selectionStart, node.selectionEnd]),
    [`regarde ${CAPSULE} `.length, `regarde ${CAPSULE} `.length],
    'the caret continues right after the capsule',
  );
  assert.equal(await page.evaluate(() => document.activeElement?.id || ''), 'composer');

  // The capsule is visible, painted over its own characters, and inert.
  const painted = await measure(page, '#composer');
  assert.equal(painted.capsules, 1);
  assert.equal(painted.token, CAPSULE);
  assert.equal(painted.position, 'absolute');
  assert.equal(painted.pointerEvents, 'none');
  assert.equal(painted.mirrorColor, 'rgba(0, 0, 0, 0)', 'the mirror text never doubles the real text');
  assert.ok(
    !['transparent', 'rgba(0, 0, 0, 0)', ''].includes(painted.background),
    `the pill is really painted: ${painted.background}`,
  );
  assert.ok(painted.width > 40 && painted.height > 10, `the pill has a real box: ${JSON.stringify(painted)}`);
  assert.ok(painted.inside, 'the pill stays inside the composer box');
  assert.ok(painted.drift < 2.5, `the pill follows the characters (drift ${painted.drift}px)`);
  // No layout change: the decoration takes no space in the composer.
  assert.equal(await form.evaluate((node) => node.getBoundingClientRect().height), height);
  await form.screenshot({ path: join(out, 'composer-capsule-dark.png') });

  // A scrolled composer keeps every pill on its own line: the layer follows the
  // scroll of the field instead of staying where the text used to be.
  const lines = Array.from({ length: 16 }, (unused, index) => `ligne ${index}`);
  lines[1] = `ligne 1 ${CAPSULE}`;
  await input.fill(lines.join('\n'));
  await input.evaluate((node) => {
    node.scrollTop = node.scrollHeight;
  });
  await page.waitForTimeout(100);
  const scrolled = await page.evaluate(() => {
    const textarea = document.getElementById('composer');
    const capsule = textarea.parentElement.querySelector('.composer-capsule');
    const style = getComputedStyle(textarea);
    const line = parseFloat(style.lineHeight);
    const expected =
      textarea.getBoundingClientRect().top + parseFloat(style.paddingTop) + line - textarea.scrollTop;
    return {
      scrollTop: textarea.scrollTop,
      drift: Math.abs(capsule.getBoundingClientRect().top + parseFloat(getComputedStyle(capsule).paddingTop) - expected),
    };
  });
  assert.ok(scrolled.scrollTop > 20, 'the composer really scrolls');
  assert.ok(scrolled.drift < 2.5, `the pill follows the scroll (drift ${scrolled.drift}px)`);
  await input.fill(`regarde ${CAPSULE} ce rendu`);

  // Slash mentions, in every theme and width of the shared composer.
  for (const theme of ['light', 'dark']) {
    await page.addInitScript(
      (theme) => localStorage.setItem('prime-studio.preferences', JSON.stringify({ theme })),
      theme,
    );
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    for (const width of [1400, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await page.waitForTimeout(200); // The layout settles just after a resize.
      await mentions(page, '#composer', `composer-mentions-${theme}-${width}.png`);
    }
  }
  await page.setViewportSize({ width: 1400, height: 900 });

  // A saved draft opens painted before the catalog answers, with no change after it.
  const saved = '/goal finir avec /skill:archify et /skill:inconnu';
  await input.fill(saved);
  let answer;
  await page.route('**/api/commands?**', async (route) => {
    await new Promise((resolve) => (answer = resolve));
    await route.continue();
  });
  await page.reload();
  const pills = page.locator('#composer-form .composer-capsule');
  await expect(input).toHaveValue(saved);
  await expect(pills).toHaveText(['/skill:archify', '/skill:inconnu']);
  await expect.poll(() => typeof answer).toBe('function');
  answer();
  await expect(pills).toHaveText(['/goal', '/skill:archify']);
  await expect(input).toHaveValue(saved);
  await page.unroute('**/api/commands?**');
  // Skills are offered after /goal, not after a command with plain arguments.
  await input.fill('/goal finir /skill:cri');
  await expect(page.locator('#command-suggestions [role=option]')).toHaveCount(1);
  await input.press('Enter');
  await expect(input).toHaveValue('/goal finir /skill:critic-it ');
  await input.fill('/compact garde /skill:cri');
  await expect(page.locator('#command-suggestions')).toBeHidden();
  // From the dialog, a command goes first in place of the current one and a
  // skill goes to the caret kept by the field.
  const choose = async (name) => {
    await page.locator('#open-commands').click();
    await page.locator('.command-search').fill(name);
    await page.locator('.command-item').first().click();
  };
  await input.fill('/goal relis la page');
  await input.evaluate((node) => node.setSelectionRange(11, 11));
  await choose('/review');
  await expect(input).toHaveValue('/review relis la page');
  await choose('/skill:archify');
  await expect(input).toHaveValue('/review relis /skill:archify la page');
  await expect(input).toBeFocused();
  // The programmatic command: one bubbling input event, text and caret kept.
  assert.deepEqual(
    await page.evaluate(async () => {
      const { leadingCommand, setLeadingCommand } = await import('/public/composer.js');
      const node = document.getElementById('composer');
      let events = 0;
      const count = () => events++;
      document.addEventListener('input', count);
      const seen = [];
      for (const name of ['goal', '']) {
        setLeadingCommand(name);
        seen.push([node.value, node.value.slice(node.selectionStart), leadingCommand(), events]);
      }
      document.removeEventListener('input', count);
      return seen;
    }),
    [
      ['/goal relis /skill:archify la page', 'la page', 'goal', 1],
      ['relis /skill:archify la page', 'la page', '', 2],
    ],
  );
  await input.fill(`regarde ${CAPSULE} ce rendu`);

  // The draft is plain text: it survives a reload and is painted again from the
  // text alone, with no state kept anywhere.
  await page.reload();
  await expect(page.locator('#composer')).toHaveValue(`regarde ${CAPSULE} ce rendu`);
  const restored = await measure(page, '#composer');
  assert.equal(restored.capsules, 1);
  assert.ok(restored.drift < 2.5, `a restored draft paints the same pill (drift ${restored.drift}px)`);

  // Parity: the capsule form is exactly what a rendered message turns into a
  // clickable file link, so the reference stays useful once quoted back.
  const quoted = page.locator('#messages .message.assistant a.document-link', {
    has: page.locator('code'),
  });
  await expect(quoted).toHaveCount(1);
  await expect(quoted).toHaveText(REFERENCE);

  // Send: the capsule travels as the reference itself, character for
  // character. A user message is shown verbatim, never re-rendered, so what was
  // read in the composer is what the agent received.
  await expect(page.locator('#send-button')).toBeEnabled();
  await page.locator('#composer').press('Enter');
  await expect(page.locator('#composer')).toHaveValue('');
  const sent = page.locator('#messages .message.user').last();
  await expect(sent.locator('.message-body')).toHaveText(`regarde ${CAPSULE} ce rendu`);
  await sent.screenshot({ path: join(out, 'composer-capsule-sent.png') });
  runs.shift()?.();
  assert.deepEqual(errors, []);
  await context.close();

  // --- 2. Docked panes: the capsule belongs to the pane that received it ---
  const docked = await browser.newContext({
    locale: 'fr-FR',
    colorScheme: 'dark',
    viewport: { width: 1600, height: 1000 },
  });
  await docked.addInitScript(
    ({ cwd, a, b }) => {
      localStorage.setItem('prime-studio.preferences', JSON.stringify({ theme: 'dark' }));
      localStorage.setItem('prime-studio.selection', JSON.stringify({ cwd, sessionId: null }));
      localStorage.setItem(
        'prime-studio.docking.layout',
        JSON.stringify({
          version: 4,
          enabled: true,
          root: {
            kind: 'split',
            id: 'main',
            dir: 'row',
            ratio: 0.5,
            first: { kind: 'group', id: 'left', panels: ['conversation'], active: 'conversation' },
            second: { kind: 'group', id: 'right', panels: ['conv:second1'], active: 'conv:second1' },
          },
        }),
      );
      localStorage.setItem(
        'prime-studio.docking.conversations',
        JSON.stringify({
          version: 1,
          activeId: 'conversation',
          entries: [
            { id: 'conversation', kind: 'session', sessionId: a, projectCwd: cwd, execCwd: cwd,
              viewRunId: null, nonce: 'capsuleprimary01', gen: null },
            { id: 'conv:second1', kind: 'session', sessionId: b, projectCwd: cwd, execCwd: cwd,
              viewRunId: null, nonce: 'capsulesecond01', gen: null },
          ],
        }),
      );
    },
    { cwd: fixture.cwd, a: SESSION_A, b: SESSION_B },
  );
  const dockedPage = await docked.newPage();
  dockedPage.setDefaultTimeout(15000);
  const dockedErrors = [];
  dockedPage.on('pageerror', (error) => dockedErrors.push(error.message));
  await dockedPage.goto(fixture.url);
  await expect(dockedPage.locator('#connection-label')).toContainText('connecté');
  const paneB = '.cvw-shell[data-view="conv:second1"] [data-cvw="composer"]';
  const paneBInput = dockedPage.locator(paneB);
  await expect(paneBInput).toBeVisible();
  await paneBInput.click();
  await paneBInput.fill('compare avec');
  await dockedPage.locator('.cvw-shell[data-view="conv:second1"] .conversation-scroll').first().click();
  assert.equal(
    await insert(dockedPage, paneB, {
      item: { path: REFERENCE, cwd: fixture.cwd, name: 'capture.png', kind: 'image' },
      options: { cwd: fixture.cwd },
    }),
    true,
  );
  await expect(paneBInput).toHaveValue(`compare avec ${CAPSULE} `);
  // The pane paints its own pill, with its own geometry.
  const panePainted = await measure(dockedPage, paneB);
  assert.equal(panePainted.capsules, 1);
  assert.ok(panePainted.drift < 2.5, `the pane pill follows its own text (drift ${panePainted.drift}px)`);
  await mentions(dockedPage, paneB, 'composer-mentions-pane.png');
  await paneBInput.fill(`compare avec ${CAPSULE} `);
  // The other conversation keeps its own, untouched draft slot.
  await expect(dockedPage.locator('#composer')).toHaveValue('');
  const drafts = await dockedPage.evaluate(() =>
    JSON.parse(localStorage.getItem('prime-studio.drafts') || '{}'),
  );
  assert.equal(drafts[`session:${SESSION_B}`], `compare avec ${CAPSULE} `);
  assert.equal(drafts[`session:${SESSION_A}`], undefined, 'no capsule lands in the other pane draft');
  await dockedPage
    .locator('.cvw-shell[data-view="conv:second1"] [data-cvw="composer-form"]')
    .screenshot({ path: join(out, 'composer-capsule-pane.png') });
  assert.deepEqual(dockedErrors, []);
  await docked.close();

  console.log(
    'Composer capsule passed: insertion at the retained caret without text loss, visible pill aligned on its characters, skills and commands painted in place on a full-width field, plain-text draft repainted after reload, reference sent as a clickable file link, per-pane ownership. Screenshots in ' +
      out +
      '.',
  );
} finally {
  clearTimeout(watchdog);
  try {
    await browser?.close();
  } catch {}
  await fixture.close();
}
