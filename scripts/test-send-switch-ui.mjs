// Focused regression: a send started in a VISIBLE docked pane must settle in
// that pane even when the user focuses another visible pane before the
// /api/runs acknowledgment arrives.
//
// Before the fix the acknowledgment was dropped for the origin pane: its text
// stayed in the input (so it could be sent twice) and the sent user message
// never appeared in its transcript until that pane was focused again.
//
// Covered in both directions, because two different code paths handle it:
//   phase primary-origin : A = legacy primary pane 'conversation' (host editor)
//   phase dynamic-origin : A = dynamic pane 'conv:beta' (own pane editor)
//
// SCOPE: this file only. Isolated fixture (temp dirs, loopback server, stub
// runtime). No production server, no provider, no real model, no product edit.
// The /api/runs ack is held by a Playwright route gate (released by the test),
// so the "before acknowledgment" window is deterministic: no arbitrary sleep.
import assert from 'node:assert/strict';
import { expect } from '@playwright/test';
import { mkdir, writeFile, appendFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createIsolatedApp } from './fixtures/isolated-app.mjs';
import { launchStudioBrowser } from './fixtures/browser.mjs';

const SESSION_OF = { conversation: 'pane-a', 'conv:beta': 'pane-b' };
const PHASES = [
  { name: 'primary-origin', origin: 'conversation', other: 'conv:beta' },
  { name: 'dynamic-origin', origin: 'conv:beta', other: 'conversation' },
];

// --------------------------------------------------------------------------
// Fixture: two seeded conversations, stub runtime that records starts and
// never streams model output (the run is held open, then cancelled on close).
// --------------------------------------------------------------------------
let serial = 0;
const tail = new Map();
async function append(sessionDir, id, role, content) {
  const record = {
    type: 'message',
    id: `m-${++serial}`,
    parentId: tail.get(id) || null,
    message: { role, content, timestamp: Date.now(), stopReason: role === 'assistant' ? 'stop' : undefined },
  };
  tail.set(id, record.id);
  await appendFile(join(sessionDir, `${id}.jsonl`), JSON.stringify(record) + '\n');
}
async function seedSession(sessionDir, cwd, id, title, answer) {
  await writeFile(
    join(sessionDir, `${id}.jsonl`),
    JSON.stringify({ type: 'session', id, cwd, version: 3, timestamp: new Date().toISOString() }) + '\n',
  );
  await append(sessionDir, id, 'user', title);
  await append(sessionDir, id, 'assistant', answer);
}

const starts = [];
const controls = [];
const fixture = await createIsolatedApp({
  prefix: 'prime-send-switch-',
  runtime: {
    getStatus: async () => ({ available: true, version: 'fixture' }),
    getModels: async () => ({
      models: [{ id: 'fixture/model', name: 'Fixture', provider: 'fixture', reasoning: true }],
      configuredProviders: ['fixture'],
      default: { model: 'fixture/model', thinking: 'medium' },
    }),
    async start(input) {
      const record = { message: input.message, sessionId: input.sessionId || null, cwd: input.cwd };
      starts.push(record);
      let settle;
      const done = new Promise((resolve_) => (settle = resolve_));
      const control = {
        record,
        done,
        finish(status = 'completed') {
          input.onEvent({ kind: 'done', sessionId: record.sessionId, status, code: 0 });
          settle({ status, code: 0 });
        },
        cancel: () => control.finish('stopped'),
      };
      controls.push(control);
      return control;
    },
    async close() {
      for (const control of controls) control.finish('stopped');
    },
  },
  seed: async ({ cwd, sessionDir, dataDir }) => {
    await seedSession(sessionDir, cwd, 'pane-a', 'Conversation A', 'Reponse historique A.');
    await seedSession(sessionDir, cwd, 'pane-b', 'Conversation B', 'Reponse historique B.');
    // Complete setup (provider + main and subagent models): sending is allowed.
    await writeFile(
      join(dataDir, 'subagent-defaults.json'),
      JSON.stringify({
        version: 1,
        revision: 'fixture',
        global: { model: 'fixture/model', thinking: '' },
        projects: {},
      }),
    );
  },
});
const { url, cwd } = fixture;
await fixture.app.store.project({ cwd });

// --------------------------------------------------------------------------
// Pane helpers (same contract as scripts/test-docking-workspace-ui.mjs):
// the primary pane hosts the shared editor (#composer), dynamic panes own
// their [data-cvw=*] editor.
// --------------------------------------------------------------------------
const pane = (page, id) => page.locator(`.cvw-shell[data-view="${id}"]`);
const input = (page, id) =>
  id === 'conversation' ? page.locator('#composer') : pane(page, id).locator('[data-cvw="composer"]');
const send = (page, id) =>
  id === 'conversation' ? page.locator('#send-button') : pane(page, id).locator('[data-cvw="send"]');
const form = (page, id) =>
  id === 'conversation' ? page.locator('#composer-form') : pane(page, id).locator('[data-cvw="composer-form"]');
const messages = (page, id) =>
  id === 'conversation' ? page.locator('#messages') : pane(page, id).locator('.cvw-messages');
const userSaid = (page, id, text) => messages(page, id).locator('.message.user').filter({ hasText: text });
const focusedView = (page) =>
  page.evaluate(
    () => document.querySelector('.cvw-shell[data-focused="true"]')?.dataset.view ?? null,
  );
const activeField = (page) =>
  page.evaluate(() => {
    const node = document.activeElement;
    if (!node) return null;
    return {
      tag: node.tagName,
      view: node.closest?.('.cvw-shell')?.dataset.view ?? null,
      role: node.id || node.dataset?.cvw || null,
    };
  });
const drafts = (page) =>
  page.evaluate(() => JSON.parse(localStorage.getItem('prime-studio.drafts') || '{}'));

const checks = [];
const check = (text) => {
  checks.push(text);
  console.log(`ok - ${text}`);
};

let browser;
let page;
try {
  browser = await launchStudioBrowser({ channel: 'chrome' });
  for (const phase of PHASES) {
    const A = phase.origin;
    const B = phase.other;
    const MESSAGE = `Message envoye depuis ${A} (${phase.name})`;
    const DRAFT = `Brouillon intact de ${B} (${phase.name})`;
    const keyA = `session:${SESSION_OF[A]}`;
    const keyB = `session:${SESSION_OF[B]}`;
    const errors = [];
    const context = await browser.newContext({
      locale: 'fr-FR',
      viewport: { width: 1600, height: 1000 },
      reducedMotion: 'reduce',
      serviceWorkers: 'block',
    });
    // Geometry + registry seeding only (fixture storage, never forced DOM):
    // two conversation panes side by side, each bound to its own session.
    await context.addInitScript(
      ({ cwd, sessionOf }) => {
        const group = (id, panel) => ({ kind: 'group', id, panels: [panel], active: panel });
        localStorage.setItem(
          'prime-studio.selection',
          JSON.stringify({ cwd, sessionId: sessionOf.conversation, projectOverview: false }),
        );
        localStorage.setItem(
          'prime-studio.docking.layout',
          JSON.stringify({
            version: 4,
            enabled: true,
            root: {
              kind: 'split',
              id: 'outer',
              dir: 'row',
              ratio: 0.5,
              first: group('left', 'conversation'),
              second: group('right', 'conv:beta'),
            },
          }),
        );
        localStorage.setItem(
          'prime-studio.docking.conversations',
          JSON.stringify({
            version: 1,
            activeId: 'conversation',
            entries: [
              {
                id: 'conversation',
                kind: 'session',
                nonce: 'send-switch-a',
                sessionId: sessionOf.conversation,
                projectCwd: cwd,
                execCwd: cwd,
                viewRunId: null,
                gen: null,
              },
              {
                id: 'conv:beta',
                kind: 'session',
                nonce: 'send-switch-b',
                sessionId: sessionOf['conv:beta'],
                projectCwd: cwd,
                execCwd: cwd,
                viewRunId: null,
                gen: null,
              },
            ],
          }),
        );
      },
      { cwd, sessionOf: SESSION_OF },
    );
    // Deterministic ack gate: the POST is paused until the test releases it.
    let releaseAck = null;
    let heldAcks = 0;
    await context.route('**/api/runs', async (route) => {
      if (route.request().method() !== 'POST') return route.continue();
      heldAcks += 1;
      await new Promise((unblock) => (releaseAck = unblock));
      heldAcks -= 1;
      await route.continue();
    });
    page = await context.newPage();
    page.setDefaultTimeout(20000);
    page.on('pageerror', (error) => errors.push(String(error?.message || error)));
    page.on('dialog', (dialog) => {
      errors.push(`native dialog: ${dialog.message()}`);
      return dialog.dismiss();
    });
    try {
      await page.goto(url);
      await expect(page.locator('#connection-label')).toContainText('connect');
      // Both panes are mounted, visible and show their own history.
      await expect(pane(page, 'conversation')).toBeVisible();
      await expect(pane(page, 'conv:beta')).toBeVisible();
      await expect(input(page, A)).toBeVisible();
      await expect(input(page, B)).toBeVisible();
      await expect(messages(page, A)).toContainText(`Reponse historique ${A === 'conversation' ? 'A' : 'B'}.`);
      await expect(messages(page, B)).toContainText(`Reponse historique ${B === 'conversation' ? 'A' : 'B'}.`);
      check(`${phase.name}: panes ${A} and ${B} are both visible with their own transcript and editor`);

      // 1. Pane B owns a draft and is left untouched afterwards.
      await input(page, B).click();
      await input(page, B).fill(DRAFT);
      await expect.poll(() => drafts(page).then((rows) => rows[keyB])).toBe(DRAFT);

      // 2. Send from pane A; the POST is held before the acknowledgment.
      await input(page, A).click();
      await input(page, A).fill(MESSAGE);
      await expect(send(page, A)).toBeEnabled();
      await expect.poll(() => focusedView(page)).toBe(A);
      const startsBefore = starts.length;
      await send(page, A).click();
      await expect.poll(() => heldAcks).toBe(1);
      await expect(form(page, A)).toHaveClass(/is-sending/);
      assert.equal(await input(page, A).evaluate((node) => node.readOnly), true, 'A locks its input while sending');
      assert.equal(starts.length, startsBefore, 'The run cannot start while the ack is held');
      check(`${phase.name}: send from ${A} is in flight and ${A} is locked, no run started yet`);

      // 3. Focus pane B BEFORE the acknowledgment (the regression trigger).
      await input(page, B).click();
      await expect.poll(() => focusedView(page)).toBe(B);
      const activeBefore = await activeField(page);
      assert.equal(activeBefore?.view, B, 'The caret moved into pane B before the ack');
      await expect(input(page, A)).toHaveValue(MESSAGE);
      assert.equal(
        await input(page, B).evaluate((node) => node.readOnly),
        false,
        'The send lock stays on its origin pane: B keeps editing',
      );
      check(`${phase.name}: focus moved to ${B} while the ack was still pending`);

      // 4. Release the acknowledgment. Pane A is NEVER focused again.
      releaseAck();
      await expect.poll(() => starts.length, { timeout: 20000 }).toBe(startsBefore + 1);
      assert.equal(starts.at(-1).sessionId, SESSION_OF[A], 'The run binds the origin pane session');
      assert.equal(starts.at(-1).message, MESSAGE, 'The run carries the submitted text');

      // 5. Origin pane settles on its own: input cleared, message rendered.
      await expect(input(page, A)).toHaveValue('', { timeout: 20000 });
      await expect(form(page, A)).not.toHaveClass(/is-sending/);
      assert.equal(await input(page, A).evaluate((node) => node.readOnly), false, 'A is editable again');
      await expect(userSaid(page, A, MESSAGE)).toHaveCount(1, { timeout: 20000 });
      check(`${phase.name}: ${A} cleared its input and rendered the sent message without being refocused`);

      // 6. Pane B keeps focus, caret and draft; nothing leaked into it.
      assert.equal(await focusedView(page), B, 'B is still the focused view after the ack');
      const activeAfter = await activeField(page);
      assert.deepEqual(activeAfter, activeBefore, 'The caret never left pane B');
      await expect(input(page, B)).toHaveValue(DRAFT);
      await expect(userSaid(page, B, MESSAGE)).toHaveCount(0);
      const rows = await drafts(page);
      assert.equal(rows[keyA], undefined, 'The accepted draft row of A is cleared');
      assert.equal(rows[keyB], DRAFT, 'The draft row of B survives the send');
      check(`${phase.name}: ${B} keeps focus, caret and draft; the sent text never reaches ${B}`);

      assert.deepEqual(errors, [], 'No page error during the phase');
    } finally {
      try {
        releaseAck?.();
      } catch {}
      await context.close();
    }
  }
  console.log(JSON.stringify({ passed: true, checks }, null, 2));
} catch (error) {
  console.error(error);
  await mkdir(resolve('test-results'), { recursive: true }).catch(() => {});
  await page
    ?.screenshot({ path: resolve('test-results/send-switch-failure.png'), animations: 'disabled' })
    .catch(() => {});
  process.exitCode = 1;
} finally {
  await browser?.close();
  await fixture.close();
}
