// Goal bar, composer switch, dialogs and transcript lines, with a fake runtime and seeded histories.
import assert from 'node:assert/strict';
import { expect } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { launchStudioBrowser } from './fixtures/browser.mjs';
import { createIsolatedApp } from './fixtures/isolated-app.mjs';
import { commandCatalog } from '../lib/commands.mjs';
import { createDefaultLayout } from '../public/docking-layout.js';

const out = process.argv[2] || 'test-results/goal';
await mkdir(out, { recursive: true });
const OBJECTIVE = 'Migrer les six pages de réglages.\n- la suite de tests passe en entier';
const goalState = (id, patch = {}) => ({
  active: patch.status === undefined,
  status: 'active',
  goalId: `goal-${id}`,
  objective: OBJECTIVE,
  tokensUsed: 10,
  timeUsedSeconds: 4320,
  continuationsUsed: 3,
  updatedAt: Date.now(),
  ...patch,
});
async function seed(sessionDir, cwd, id, title, goal, minute) {
  const at = new Date(Date.UTC(2026, 9, 1, 10, minute)).toISOString();
  const rows = [
    { type: 'session', id, cwd, version: 3, timestamp: at },
    { type: 'session_info', id: `${id}-n`, name: title },
    { type: 'message', id: `${id}-u`, message: { role: 'user', content: title } },
    ...(goal ? [{ type: 'custom', id: `${id}-g`, customType: 'thread_goal_state', data: goal }] : []),
    {
      type: 'message',
      id: `${id}-a`,
      message: { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: 'Réponse.' }] },
    },
  ].map((row, index, all) =>
    index ? { ...row, timestamp: at, parentId: index > 1 ? all[index - 1].id : null } : row,
  );
  await writeFile(join(sessionDir, `${id}.jsonl`), rows.map((row) => JSON.stringify(row)).join('\n') + '\n');
}

const controls = [],
  sends = [];
const runtime = {
  getStatus: async () => ({ available: true, version: 'fixture' }),
  getModels: async () => ({
    models: [{ id: 'fixture/m', name: 'Fixture', provider: 'fixture', contextWindow: 200000 }],
    default: { model: 'fixture/m' },
  }),
  async start(input) {
    let settle;
    const done = new Promise((resolve) => (settle = resolve));
    const control = {
      input,
      done,
      emit: (event) => input.onEvent(event),
      finish(status = 'completed') {
        input.onEvent({ kind: 'done', sessionId: input.sessionId, status, code: 0 });
        settle({ status, code: 0 });
      },
      cancel: async () => control.finish('stopped'),
    };
    controls.push(control);
    return control;
  },
  close: async () => {},
};
const snapshot = { available: true, steering: [], followUps: [] };
const { commands } = commandCatalog({ builtins: [{ name: 'goal', description: 'Goal' }] });
const fixture = await createIsolatedApp({
  prefix: 'prime-goal-ui-',
  runtime,
  appOptions: {
    commands: { list: async () => ({ commands }) },
    liveClient: {
      getSnapshot: async () => snapshot,
      send: async (id, cwd, input) => {
        sends.push(input);
        snapshot.steering = [input.message];
        return { accepted: true, snapshot };
      },
    },
  },
  seed: async ({ cwd, sessionDir }) => {
    await seed(sessionDir, cwd, 'plain', 'Sans objectif', null, 0);
    await seed(sessionDir, cwd, 'interrupted', 'Objectif interrompu', goalState('i'), 1);
    await seed(
      sessionDir,
      cwd,
      'idle',
      'Objectif à vide',
      goalState('v', { status: 'paused', lastReason: 'studio:idle' }),
      2,
    );
    await seed(
      sessionDir,
      cwd,
      'failed',
      'Objectif en erreur',
      goalState('e', { status: 'error', lastError: 'Fixture refusal' }),
      3,
    );
    await seed(sessionDir, cwd, 'reached', 'Objectif atteint', goalState('c', { status: 'complete' }), 4);
  },
});
const { app, url, cwd } = fixture;
await app.store.project({ cwd });
const errors = [],
  checks = [];
const check = (name) => {
  checks.push(name);
  console.log('ok - ' + name);
};
let browser;
async function open({
  session = 'plain',
  docked = true,
  theme = 'dark',
  locale = 'fr-FR',
  width = 1440,
} = {}) {
  const context = await browser.newContext({
    viewport: { width, height: 900 },
    locale,
    colorScheme: theme,
    reducedMotion: 'reduce',
    isMobile: width < 600,
    hasTouch: width < 600,
  });
  await context.addInitScript(
    ({ cwd, session, layout, theme }) => {
      if (localStorage.getItem('prime-studio.selection')) return;
      localStorage.setItem('prime-studio.preferences', JSON.stringify({ theme }));
      localStorage.setItem(
        'prime-studio.selection',
        JSON.stringify({ cwd, sessionId: session, projectOverview: false }),
      );
      localStorage.setItem('prime-studio.docking.layout', JSON.stringify(layout));
    },
    { cwd, session, theme, layout: { ...createDefaultLayout(), enabled: docked && width >= 600 } },
  );
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(url);
  const area = page.locator('.composer-area:visible');
  await expect(area).toHaveCount(1);
  return {
    page,
    area,
    bar: area.locator('.goal-bar'),
    input: area.locator('.composer-input-row textarea'),
    toggle: area.locator('.goal-toggle'),
    select: async (id) => page.locator(`.session-row[data-session-id="${id}"] .session-select`).click(),
    close: () => context.close(),
  };
}
const fits = async (page) =>
  assert.equal(
    await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
    false,
    'no horizontal overflow',
  );

try {
  browser = await launchStudioBrowser();
  for (const docked of [false, true]) {
    const mode = docked ? 'docked' : 'classic';
    controls.length = sends.length = 0;
    snapshot.steering = [];
    const ui = await open({ docked });
    const { page, bar, input, toggle } = ui;

    // The switch writes an ordinary command in the message, and removes it.
    await expect(bar).toHaveCount(0);
    await input.fill('Un brouillon');
    const width = (await input.boundingBox()).width;
    await toggle.click();
    await expect(input).toHaveValue('/goal Un brouillon');
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');
    await expect(ui.area.locator('.goal-hint')).toContainText('jusqu’à ce que ce soit atteint');
    assert.equal((await input.boundingBox()).width, width, 'the text keeps its whole width');
    await toggle.click();
    await expect(input).toHaveValue('Un brouillon');
    await expect(ui.area.locator('.goal-hint')).toBeHidden();
    // The switch alone starts nothing.
    await input.fill('');
    await toggle.click();
    await expect(ui.area.locator('.send-button')).toBeDisabled();
    await input.press('Enter');
    await input.fill(`/goal ${OBJECTIVE}`);
    await page.screenshot({ path: join(out, `compose-${mode}.png`) });
    await input.press('Enter');
    await expect.poll(() => controls.length).toBe(1);
    assert.equal(controls[0].input.message, `/goal ${OBJECTIVE.replace('\n', '\v')}`);

    // The bar follows the run and replaces its status line.
    const run = controls[0];
    const goal = {
      id: 'live',
      objective: OBJECTIVE,
      status: 'active',
      seconds: 0,
      continuations: 0,
      at: Date.now(),
    };
    const emit = (patch) =>
      run.emit({ kind: 'goal', goal: { ...Object.assign(goal, patch), at: Date.now() } });
    const say = (message) =>
      run.emit({ kind: 'message', message: { tools: [], attachments: [], ...message } });
    await expect(bar).toContainText('Objectif en cours');
    say({ role: 'user', customType: 'session_slash_command', text: `/goal ${OBJECTIVE}` });
    say({
      role: 'system',
      customType: 'session_slash_command_result',
      echo: true,
      text: 'Goal active: ECHO',
    });
    say({ role: 'assistant', stopReason: 'stop', text: 'Première page.' });
    emit({ continuations: 1, seconds: 4320 });
    say({
      role: 'system',
      customType: 'goal_context',
      contextKind: 'continuation',
      continuation: 1,
      text: 'FULL_NOTICE',
    });
    say({ role: 'assistant', stopReason: 'stop', text: 'Deuxième page.' });
    await expect(bar.locator('.goal-facts')).toHaveText('L’agent travaille · 1 h 12 · 1 relance');
    await expect(ui.area.locator('.run-status')).toBeHidden();
    const transcript = page.locator('.messages:visible, [data-cvw="messages"]:visible').first();
    await expect(transcript).not.toContainText('ECHO');
    await expect(transcript.locator('.goal-label')).toHaveText('Objectif');
    await expect(transcript.locator('.message.user .message-body').last()).toContainText(
      'la suite de tests passe',
    );
    const line = transcript.locator('.goal-notice');
    await expect(line.locator('summary')).toHaveText('Relance automatique 1, objectif pas encore atteint');
    await expect(line.getByText('FULL_NOTICE')).toBeHidden();
    await line.locator('summary').click();
    await expect(line.getByText('FULL_NOTICE')).toBeVisible();
    await expect(page.locator('.session-row.active .session-goal')).toHaveAttribute('data-status', 'active');
    run.emit({ kind: 'status', status: 'turn_end' });
    await expect(bar).toContainText('Attend une tâche en arrière-plan');
    run.emit({ kind: 'status', status: 'children' });
    await expect(bar).toContainText('Attend ses sous-agents');
    await page.screenshot({ path: join(out, `running-${mode}.png`) });

    // Pause waits for the action in progress, without a row in the message queue.
    await bar.getByRole('button', { name: 'Pause' }).click();
    await expect(bar).toContainText('Pause après l’action en cours');
    await expect.poll(() => sends.length).toBe(1);
    assert.deepEqual([sends[0].message, sends[0].mode], ['/goal pause', 'steer']);
    await expect(ui.area.locator('.live-queue')).toBeHidden();
    emit({ status: 'paused' });
    snapshot.steering = [];
    await expect(bar).toContainText('Objectif en pause');
    await expect(bar).toContainText('Rien ne repart sans vous');
    await expect(ui.area.locator('.run-status')).toBeVisible();
    // Editing a paused goal says that it resumes, even while the agent answers a message.
    await bar.getByRole('button', { name: 'Options de l’objectif' }).click();
    await page.getByRole('button', { name: 'Modifier l’objectif' }).click();
    const editor = page.locator('.goal-dialog[open]');
    await expect(editor.getByRole('button', { name: 'Enregistrer et reprendre' })).toBeVisible();
    await editor.locator('textarea').fill('Stop');
    await editor.getByRole('button', { name: 'Enregistrer et reprendre' }).click();
    assert.equal(await editor.locator('textarea').evaluate((field) => field.validity.customError), true);
    await editor.getByRole('button', { name: 'Annuler' }).click();
    assert.equal(sends.length, 1, 'an order is not an objective');
    const resume = bar.getByRole('button', { name: 'Reprendre' });
    await resume.focus();
    await page.keyboard.press('Enter');
    await expect.poll(() => sends.length).toBe(2);
    await expect(bar.locator('.goal-action')).toBeFocused();
    assert.deepEqual([sends[1].message, sends[1].mode], ['/goal resume', 'follow_up']);
    emit({ status: 'active' });

    // `/goal stop it` is a new objective for the engine: ask first.
    await input.fill('/goal stop le goal');
    await input.press('Enter');
    const dialog = page.locator('.goal-dialog[open]');
    await expect(dialog).toContainText('Remplacer l’objectif ?');
    await expect(dialog.locator('dd').last()).toHaveText('stop le goal');
    await page.screenshot({ path: join(out, `replace-${mode}.png`) });
    await dialog.getByRole('button', { name: 'Annuler' }).click();
    await expect(input).toHaveValue('/goal stop le goal');
    assert.equal(sends.length, 2, 'refusing sends nothing');
    await input.press('Enter');
    await dialog.getByRole('button', { name: 'Remplacer' }).click();
    await expect.poll(() => sends.length).toBe(3);
    assert.equal(sends[2].message, '/goal stop le goal');
    emit({ objective: 'stop le goal' });

    // Edit and remove, from the menu.
    snapshot.steering = [];
    await bar.getByRole('button', { name: 'Options de l’objectif' }).click();
    const edit = page.getByRole('button', { name: 'Modifier l’objectif' });
    await expect(edit).toBeFocused();
    const [menuBox, moreBox] = [await edit.boundingBox(), await bar.locator('.goal-more').boundingBox()];
    assert.ok(
      Math.abs(menuBox.x + menuBox.width - moreBox.x - moreBox.width) < 12,
      'the menu opens beside its button',
    );
    await page.screenshot({ path: join(out, `menu-${mode}.png`) });
    await edit.click();
    await dialog.locator('textarea').fill('Texte corrigé\nsur deux lignes');
    await dialog.getByRole('button', { name: 'Enregistrer' }).click();
    await expect.poll(() => sends.length).toBe(4);
    assert.equal(sends[3].message, '/goal Texte corrigé\vsur deux lignes');
    emit({ objective: 'Texte corrigé\nsur deux lignes' });
    await bar.getByRole('button', { name: 'Options de l’objectif' }).click();
    await page.getByRole('button', { name: 'Retirer l’objectif' }).click();
    await expect.poll(() => sends.length).toBe(5);
    assert.equal(sends[4].message, '/goal clear');
    run.emit({ kind: 'goal', goal: null });
    snapshot.steering = [];
    await expect(bar).toHaveCount(0);
    await expect(ui.area.locator('.run-status')).toBeVisible();
    run.finish();
    await expect(ui.area.locator('.run-status')).toBeHidden();
    check(`${mode}: switch, live bar, transcript lines, pause, resume, replace, edit and remove`);

    // Saved goals: an interrupted one waits, and resuming is a run of its own.
    controls.length = 0;
    await ui.select('interrupted');
    await expect(bar).toContainText('Objectif en pause');
    await expect(bar.locator('.goal-facts')).toHaveText('Rien ne repart sans vous · 1 h 12 · 3 relances');
    await bar.getByRole('button', { name: 'Reprendre' }).click();
    await expect.poll(() => controls.length).toBe(1);
    assert.equal(controls[0].input.message, '/goal resume');
    await expect(bar).toContainText('Objectif en cours');
    controls[0].finish('stopped');
    await expect(bar).toContainText('Objectif en pause');
    await ui.select('idle');
    await expect(bar).toContainText('Mis en pause automatiquement');
    await expect(bar).toHaveAttribute('data-tone', 'warn');
    await ui.select('failed');
    await expect(bar).toContainText('Interrompu par une erreur');
    await expect(bar).toContainText('Fixture refusal');
    await expect(bar.getByRole('button', { name: 'Relancer' })).toBeEnabled();
    await ui.select('reached');
    await expect(bar.locator('.goal-facts')).toHaveText('En 1 h 12 · 3 relances');
    await expect(page.locator('.session-row[data-session-id="reached"] .session-goal')).toHaveCount(0);
    await expect(page.locator('.session-row[data-session-id="idle"] .session-goal')).toHaveAttribute(
      'data-status',
      'paused',
    );
    await expect(page.locator('.session-row[data-session-id="failed"] .session-goal')).toHaveAttribute(
      'data-status',
      'error',
    );
    await bar.getByRole('button', { name: 'Masquer' }).click();
    await expect(bar).toHaveCount(0);
    await page.reload();
    await ui.select('failed');
    await expect(bar).toContainText('Interrompu par une erreur');
    await ui.select('reached');
    await expect(bar).toHaveCount(0);
    await fits(page);
    await ui.close();
    check(`${mode}: saved goals, list marks and dismissal survive navigation and reload`);
  }

  // From the Roadmap: one checkbox turns the selected plan into a goal the bar can measure.
  controls.length = 0;
  let roadmap = await app.roadmap.mutate(cwd, { action: 'init', expectedRevision: 0 });
  roadmap = await app.roadmap.mutate(cwd, {
    action: 'plan.create',
    expectedRevision: roadmap.revision,
    title: 'Nouvelle grille',
    steps: [{ text: 'Modèles', done: true }, { text: 'Outils' }, { text: 'Dictée' }],
  });
  const plan = roadmap.plans[0];
  const launch = await open({ docked: true });
  const panel = launch.page.locator('#dock-workspace');
  await panel.getByText('Nouvelle grille', { exact: true }).click();
  await panel.getByRole('button', { name: 'Travailler dessus' }).click();
  const editor = launch.page.locator('dialog[open]');
  await editor.getByLabel('Continuer jusqu’à ce que tout soit fait (objectif)').check();
  await launch.page.screenshot({ path: join(out, 'roadmap.png') });
  await editor.getByRole('button', { name: 'Travailler dessus' }).click();
  await expect.poll(() => controls.length).toBe(1);
  assert.ok(controls[0].input.message.startsWith('/goal Traite cette sélection'), controls[0].input.message);
  assert.ok(controls[0].input.message.includes(`planId ${plan.id}`));
  await expect(launch.bar).toContainText('1/3 tâches');
  await launch.page.screenshot({ path: join(out, 'roadmap-running.png') });
  controls[0].finish('stopped');
  await launch.close();
  check('A Roadmap plan launched as a goal shows its progress in the bar');

  // Two conversations side by side: the unfocused one keeps its own bar, also after a reload.
  const pair = await open({ docked: true });
  await pair.select('idle');
  await pair.page.evaluate(() => {
    const layout = JSON.parse(localStorage.getItem('prime-studio.docking.layout'));
    const find = (node) =>
      node.kind === 'group'
        ? node.panels.includes('conversation')
          ? node
          : null
        : find(node.first) || find(node.second);
    const group = find(layout.root);
    const other = group.panels.find((id) => id.startsWith('conv:'));
    const first = { kind: 'group', id: 'pair-a', panels: ['conversation'], active: 'conversation' };
    const second = { kind: 'group', id: 'pair-b', panels: [other], active: other };
    layout.root = { kind: 'split', id: 'pair', dir: 'row', ratio: 0.5, first, second };
    localStorage.setItem('prime-studio.docking.layout', JSON.stringify(layout));
  });
  await pair.page.reload();
  await expect(pair.page.locator('.composer-area:visible')).toHaveCount(2);
  await pair.page.locator('#session-list').getByText('Objectif à vide').click();
  await pair.page.locator('#session-list').getByText('Sans objectif').click();
  await expect(pair.page.locator('.goal-bar')).toHaveCount(1);
  controls.length = 0;
  const host = pair.page.locator('.composer-area:has(#composer)');
  await host.locator('#composer').fill('/goal Panneau de gauche');
  await host.locator('#composer').press('Enter');
  await expect.poll(() => controls.length).toBe(1);
  await pair.page.locator('.composer-area:not(:has(#composer)) .composer-input-row textarea').click();
  const left = {
    id: 'left',
    objective: 'Panneau de gauche',
    status: 'active',
    seconds: 0,
    continuations: 1,
    at: Date.now(),
  };
  controls[0].emit({ kind: 'goal', goal: left });
  await expect(host.locator('.goal-bar')).toContainText('1 relance');
  await pair.page.reload();
  await expect(host.locator('.goal-bar')).toContainText('Panneau de gauche');
  await expect(pair.page.locator('.goal-bar')).toHaveCount(2);
  const overlap = await pair.page.locator('.composer-permissions').evaluateAll((rows) =>
    rows.some((row) => {
      const boxes = [...row.children].map((node) => {
        const label = [...node.querySelectorAll('span')]
          .filter((span) => span.getClientRects().length)
          .at(-1);
        return [node.getBoundingClientRect().left, (label || node).getBoundingClientRect().right];
      });
      return boxes.some(([start], index) => index && boxes[index - 1][1] > start + 1);
    }),
  );
  assert.equal(overlap, false, 'the options never overlap in a narrow pane');
  await pair.page.screenshot({ path: join(out, 'pair.png') });
  controls[0].finish('stopped');
  await pair.close();
  check('Side by side, each conversation keeps its own goal bar after a reload');

  for (const [theme, locale, width, title] of [
    ['light', 'en-US', 1440, 'Stopped by an error'],
    ['dark', 'fr-FR', 390, 'Interrompu par une erreur'],
    ['light', 'en-US', 320, 'Stopped by an error'],
  ]) {
    const ui = await open({ session: 'failed', theme, locale, width });
    await expect(ui.bar).toContainText(title);
    await fits(ui.page);
    const box = await ui.bar.boundingBox();
    const button = await ui.bar.locator('.goal-action').boundingBox();
    assert.ok(button.x + button.width <= box.x + box.width, 'the action stays inside the bar');
    if (width < 600) assert.ok(button.height >= 44, 'touch target');
    const text = await ui.input.boundingBox();
    assert.ok(text.width > width * (width < 600 ? 0.4 : 0.3), `the text keeps its room: ${text.width}`);
    await ui.page.screenshot({ path: join(out, `failed-${theme}-${width}.png`) });
    await ui.close();
    check(`${width}px ${theme} ${locale}: the bar fits`);
  }
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ passed: true, checks }));
} finally {
  await browser?.close();
  await fixture.close();
}
