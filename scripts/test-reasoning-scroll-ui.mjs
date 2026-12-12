// Reasoning-scroll regression: host + real docked pane, fake streaming.
// Isolated app + inert controllable runtime (input.onEvent seam, same as
// scripts/test-reasoning-ui.mjs). No provider, no native CLI, no user data.
// Run: node scripts/test-reasoning-scroll-ui.mjs  (ordered: run-ui-tests.mjs)
// Shot (dark, 2x): PRIME_STUDIO_REASONING_SCROLL_SHOT=1 -> .local/b411x-thinking-scroll-docked.png
// Three primary cases per surface: bottom-follow, scrolled-up exact,
// unrelated deltas move nothing. Open state, node reuse, selection and a
// streaming tool output are also checked in both views.
import assert from 'node:assert/strict';
import { expect } from '@playwright/test';
import { launchStudioBrowser } from './fixtures/browser.mjs';
import { createIsolatedApp } from './fixtures/isolated-app.mjs';

const HOST = 'scroll-host';
const PANE = 'scroll-pane';
const controls = new Map();
const runtime = {
  getStatus: async () => ({ available: true, version: 'fixture' }),
  getModels: async () => ({
    models: [{ id: 'fixture/model', name: 'Fixture', provider: 'fixture' }],
    default: { model: 'fixture/model' },
  }),
  async start(input) {
    let resolveDone;
    const done = new Promise((resolve) => {
      resolveDone = resolve;
    });
    const control = {
      emit: (event) => input.onEvent(event),
      finish(status = 'completed') {
        const event = { kind: 'done', sessionId: input.sessionId, status, code: status === 'completed' ? 0 : 130 };
        input.onEvent(event);
        resolveDone(event);
      },
    };
    controls.set(input.sessionId, control);
    input.onEvent({ kind: 'session', sessionId: input.sessionId, cwd: input.cwd });
    input.onEvent({ kind: 'message_start', role: 'assistant' });
    return { done, cancel: () => control.finish('stopped') };
  },
  async close() {},
};

const thinkSeed = (prefix) =>
  Array.from({ length: 30 }, (_, i) => `${prefix} ${i + 1} : repère déterministe de défilement.`).join('\n\n');
const thinkChunk = (tag, n) =>
  `${Array.from({ length: n }, (_, i) => `${tag} ${i + 1} : réflexion en direct.`).join('\n\n')}\n\n`;
const toolSeed = Array.from(
  { length: 45 },
  (_, i) => `ligne de sortie ${String(i + 1).padStart(2, '0')} : résultat enregistré`,
).join('\n');

const fixture = await createIsolatedApp({
  prefix: 'prime-reasoning-scroll-',
  runtime,
  seed: async ({ cwd, sessionDir }) => {
    const { writeFile } = await import('node:fs/promises');
    const { join } = await import('node:path');
    for (const [id, title, prefix] of [
      [HOST, 'Conversation hote', 'Réflexion hote'],
      [PANE, 'Conversation volet', 'Réflexion volet'],
    ]) {
      const at = new Date('2026-10-01T12:00:00Z').toISOString();
      const rows = [
        { type: 'session', id, cwd, timestamp: at },
        { type: 'message', id: `${id}-user`, parentId: id, timestamp: at, message: { role: 'user', content: title } },
        {
          type: 'message',
          id: `${id}-assistant`,
          parentId: `${id}-user`,
          timestamp: at,
          message: {
            role: 'assistant',
            stopReason: 'stop',
            content: [
              { type: 'thinking', thinking: `${thinkSeed(prefix)}\n\n\`\`\`js\nconst temoin = 1;\n\`\`\`` },
              { type: 'toolCall', id: `${id}-tool`, name: 'ipython', arguments: { code: 'print(1)' } },
              { type: 'text', text: 'Réponse enregistrée.' },
            ],
          },
        },
        {
          type: 'message',
          id: `${id}-tool-result`,
          parentId: `${id}-assistant`,
          timestamp: at,
          message: { role: 'toolResult', toolCallId: `${id}-tool`, toolName: 'ipython', content: toolSeed },
        },
      ];
      await writeFile(join(sessionDir, `${id}.jsonl`), `${rows.map((r) => JSON.stringify(r)).join('\n')}\n`);
    }
  },
});
await fixture.app.store.project({ cwd: fixture.cwd });

const browser = await launchStudioBrowser();
const errors = [];
const checks = [];
try {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 2,
    colorScheme: 'dark',
    locale: 'fr-FR',
    reducedMotion: 'reduce',
  });
  await context.addInitScript(
    ({ cwd }) => {
      localStorage.setItem('prime-studio.selection', JSON.stringify({ cwd, sessionId: 'scroll-host', projectOverview: false }));
      localStorage.setItem('prime-studio.preferences', JSON.stringify({ reasoningMode: 'expanded' }));
      const group = (id, panels) => ({ kind: 'group', id, panels, active: panels[0] });
      localStorage.setItem(
        'prime-studio.docking.layout',
        JSON.stringify({
          version: 3,
          enabled: true,
          root: {
            kind: 'split',
            id: 'outer',
            dir: 'row',
            ratio: 0.78,
            first: {
              kind: 'split',
              id: 'vertical',
              dir: 'column',
              ratio: 0.5,
              first: group('top', ['conversation']),
              second: group('bottom', ['conv:pane']),
            },
            second: group('right', ['session']),
          },
        }),
      );
      localStorage.setItem(
        'prime-studio.docking.conversations',
        JSON.stringify({
          version: 1,
          activeId: 'conversation',
          entries: [
            { id: 'conversation', kind: 'session', nonce: 'scroll-host', sessionId: 'scroll-host', projectCwd: cwd, execCwd: cwd, viewRunId: null, gen: null },
            { id: 'conv:pane', kind: 'session', nonce: 'scroll-pane', sessionId: 'scroll-pane', projectCwd: cwd, execCwd: cwd, viewRunId: null, gen: null },
          ],
        }),
      );
    },
    { cwd: fixture.cwd },
  );
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  page.on('pageerror', (error) => { errors.push(error.message); console.error(error.message); });
  await page.goto(fixture.url);
  await page.evaluate(() => document.fonts?.ready).catch(() => {});

  const gap = (locator) => locator.evaluate((n) => n.scrollHeight - n.clientHeight - n.scrollTop);
  const room = (locator) => locator.evaluate((n) => n.scrollHeight - n.clientHeight);
  const isOpen = (locator) => locator.evaluate((n) => n.closest('details')?.open === true);
  const park = async (locator, top) => {
    await locator.evaluate((n, t) => {
      n.scrollTop = t;
    }, top);
    await page.evaluate(() => new Promise(requestAnimationFrame));
    assert.equal(await locator.evaluate((n) => n.scrollTop), top);
  };

  // Three primary cases on one surface. Interleaved thinking-after-text is
  // included: reasoningStreaming stays independent of the finished summary.
  async function driveSurface({ messages, liveSel, composer, send, tag, sessionId, seedThink, seedTool, stableRoots }) {
    await composer.fill(`Sonde ${tag}.`);
    await send.click();
    await expect.poll(() => controls.has(sessionId), { timeout: 15000 }).toBe(true);
    const control = controls.get(sessionId);
    const live = page.locator(liveSel);
    control.emit({ kind: 'thinking', delta: thinkChunk(`${tag}-A`, 12) });
    await expect(live).toBeVisible({ timeout: 15000 });
    await expect(messages).toContainText(`${tag}-A 12`);
    await expect.poll(() => gap(live)).toBeLessThanOrEqual(1);
    assert.ok((await room(live)) > 60, `${tag}: live thinking must scroll`);

    // 1. Bottom-follow while this block streams.
    control.emit({ kind: 'thinking', delta: thinkChunk(`${tag}-B`, 10) });
    await expect(messages).toContainText(`${tag}-B 10`);
    await expect.poll(() => gap(live), { timeout: 15000 }).toBeLessThanOrEqual(4);

    // 2. Scrolled up: exact position survives the next delta.
    await park(live, 60);
    control.emit({ kind: 'thinking', delta: thinkChunk(`${tag}-C`, 10) });
    await expect(messages).toContainText(`${tag}-C 10`);
    const held = await live.evaluate((n) => n.scrollTop);
    assert.ok(Math.abs(held - 60) <= 1, `${tag}: must hold 60px, got ${held}`);

    // 3. An answer delta does not touch this block (even inside the same message).
    const handle = await live.elementHandle();
    const selected = await live.evaluate((n) => {
      const p = n.querySelectorAll('p')[1];
      getSelection().setBaseAndExtent(p.firstChild, 4, p.firstChild, 1);
      return getSelection().toString();
    });
    const checkSelection = () => live.evaluate((n) => {
      const s = getSelection();
      return { text: s.toString(), inside: n.contains(s.anchorNode), backward: s.anchorOffset > s.focusOffset };
    });
    control.emit({ kind: 'text', delta: `Réponse ${tag} en direct. `.repeat(30) + '\n\n' });
    await expect(messages).toContainText(`Réponse ${tag} en direct.`);
    assert.equal(await live.evaluate(n => n.scrollTop), held, `${tag}: answer must not move this block`);
    assert.equal(await isOpen(live), true);
    assert.ok(await live.evaluate((el, original) => el === original, handle));
    assert.deepEqual(await checkSelection(), { text: selected, inside: true, backward: true });

    // Resume within the four-pixel tolerance, even with text and thinking interleaved.
    await live.evaluate(n => { n.scrollTop = n.scrollHeight - n.clientHeight - 3; });
    control.emit({ kind: 'thinking', delta: thinkChunk(`${tag}-D`, 8) });
    await expect(messages).toContainText(`${tag}-D 8`);
    await expect.poll(() => gap(live)).toBeLessThanOrEqual(1);
    assert.deepEqual(await checkSelection(), { text: selected, inside: true, backward: true });
    if (tag === 'VOLET' && process.env.PRIME_STUDIO_REASONING_SCROLL_SHOT) {
      await live.evaluate(n => n.scrollIntoView({ block: 'center' }));
      await page.screenshot({ path: '.local/b411x-thinking-scroll-docked.png' });
    }
    // A user collapse remains closed through the next reasoning delta.
    await live.evaluate(n => { n.closest('details').open = false; });
    control.emit({ kind: 'thinking', delta: thinkChunk(`${tag}-E`, 4) });
    await expect(messages).toContainText(`${tag}-E 4`);
    assert.equal(await isOpen(live), false);
    for (const [locator, top, label] of stableRoots) assert.equal(await locator.evaluate((n) => n.scrollTop), top, label);
    if (seedThink) assert.equal(await seedThink.evaluate((n) => n.scrollTop), 50, `${tag}: seed thinking holds`);
    if (seedTool) assert.equal(await seedTool.evaluate((n) => n.scrollTop), 40, `${tag}: seed tool holds`);

    // A changed generic tool result shares the same cause: preserve the actual
    // pre when appending output, including a detached reading position.
    const toolId = `bash-${tag}`;
    control.emit({ kind: 'tool_start', id: toolId, name: 'bash', args: { command: 'fixture' } });
    control.emit({ kind: 'tool_update', id: toolId, result: toolSeed });
    const tool = messages.locator('.tool-block').filter({ hasText: 'bash' }).last();
    await tool.locator('summary').click();
    const pre = tool.locator('pre').last();
    await park(pre, 38);
    control.emit({ kind: 'tool_update', id: toolId, result: `${toolSeed}\nMORE` });
    await expect(pre).toContainText('MORE');
    assert.equal(await pre.evaluate(n => n.scrollTop), 38);
    await pre.evaluate(n => { n.scrollTop = n.scrollHeight; });
    control.emit({ kind: 'tool_end', id: toolId, result: `${toolSeed}\nMORE\n${toolSeed}\nDONE` });
    await expect(pre).toContainText('DONE');
    await expect.poll(() => gap(pre)).toBeLessThanOrEqual(1);
    return control;
  }

  const hostMessages = page.locator('#messages');
  await expect(hostMessages).toContainText('Conversation hote', { timeout: 15000 });
  const hostSeedThink = hostMessages.locator('.thinking-content').first();
  const hostTool = hostMessages.locator('.tool-block').first();
  await hostTool.locator('summary').click();
  const hostSeedTool = hostTool.locator('.tool-content pre').last();
  await expect(hostSeedThink).toBeVisible();
  await expect(hostSeedTool).toBeVisible();
  assert.ok((await room(hostSeedThink)) > 60 && (await room(hostSeedTool)) > 60, 'host seeds must scroll');
  await park(hostSeedThink, 50);
  await park(hostSeedTool, 40);
  await driveSurface({
    messages: hostMessages,
    liveSel: '#messages .assistant-turn:last-of-type .thinking-content',
    composer: page.locator('#composer'),
    send: page.locator('#send-button'),
    tag: 'HOTE',
    sessionId: HOST,
    seedThink: null,
    seedTool: null,
    stableRoots: [
      [hostSeedThink, 50, 'host seed thinking holds during host run'],
      [hostSeedTool, 40, 'host seed tool holds during host run'],
    ],
  });
  checks.push('host: follow, exact hold, unrelated deltas, node+selection+open, seeds stable');

  await page.locator('[data-dock-tab="conv:pane"]').click();
  const shell = page.locator('.cvw-shell[data-view="conv:pane"]');
  await expect(shell.locator('.cvw-messages')).toContainText('Conversation volet', { timeout: 15000 });
  const paneSeedThink = shell.locator('.cvw-messages .thinking-content').first();
  await park(paneSeedThink, 50);
  await driveSurface({
    messages: shell.locator('.cvw-messages'),
    liveSel: '.cvw-shell[data-view="conv:pane"] .cvw-messages .assistant-turn:last-of-type .thinking-content',
    composer: shell.locator('[data-cvw="composer"]'),
    send: shell.locator('[data-cvw="send"]'),
    tag: 'VOLET',
    sessionId: PANE,
    seedThink: paneSeedThink,
    seedTool: null,
    stableRoots: [],
  });
  checks.push('pane: follow, exact hold, unrelated deltas, node+selection+open, live tool output');

  for (const control of controls.values()) control.finish();
  assert.deepEqual(errors, [], `page errors: ${errors.join(' | ')}`);
  console.log(JSON.stringify({ passed: true, checks }));
} finally {
  await browser.close().catch(() => {});
  await fixture.close();
}
