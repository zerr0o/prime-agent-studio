// Long-conversation FIRST DISPLAY regression (real app, isolated fixture).
// Guards the reported mobile defect: a long conversation used to build up to
// maxMounted blocks of a full 80-message page before showing anything, so the
// reader waited seconds and the transcript appeared to load from the top.
// Checks, per binding and per shell (mobile host, docked panes):
//   - the first frame that shows the transcript is already at the bottom;
//   - the newest message is in that very first frame;
//   - the mounted window stays bounded by the viewport, not by maxMounted;
//   - the first request is the short newest page;
//   - no later frame drifts away from the bottom while following;
//   - older pages load upward and keep the reading anchor;
//   - a fast session switch restarts at the bottom of the new conversation.
// Synthetic data only: no user Studio, no model call, no real provider.
import assert from 'node:assert/strict';
import { mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { expect } from '@playwright/test';
import { createApp } from '../server.mjs';
import { launchStudioBrowser } from './fixtures/browser.mjs';
import { createLongFixture, buildSessionRows } from './fixtures/long-conversation.mjs';
import { HISTORY_FIRST_PAGE_SIZE, HISTORY_PAGE_SIZE } from '../public/history-pages.js';
import { WINDOW_DEFAULTS } from '../public/conversation-window.js';

const out = resolve('test-results/history-first-paint');
await mkdir(out, { recursive: true });
const TURNS = Number(process.env.FIXTURE_TURNS || 300);
const RESULT_LINES = Number(process.env.RESULT_LINES || 1200);
const CPU = Number(process.env.CPU_THROTTLE || 4);
// Measured first-display budget. maxMounted (80) is the cap this guards against.
const MOUNT_BUDGET = 24;

const main = 'long-main';
const other = 'long-other';
const fixture = await createLongFixture({
  turns: TURNS,
  id: main,
  resultLines: RESULT_LINES,
  thinkingRepeat: 120,
  textRepeat: 60,
});
await writeFile(
  join(fixture.sessionDir, `${other}.jsonl`),
  buildSessionRows(other, fixture.cwd, TURNS, { resultLines: RESULT_LINES, thinkingRepeat: 120, textRepeat: 60 })
    .map((row) => JSON.stringify(row))
    .join('\n') + '\n',
);
let modelCalls = 0;
const app = createApp({
  initialCwd: fixture.cwd,
  sessionDir: fixture.sessionDir,
  dataDir: join(fixture.temp, 'data'),
  agentHome: join(fixture.temp, 'agent'),
  commands: { list: async () => ({ commands: [] }) },
  runtime: {
    getStatus: async () => ({ available: true, version: 'fixture' }),
    getModels: async () => ({
      models: [{ id: 'fixture/model', name: 'Fixture', provider: 'fixture' }],
      default: { model: 'fixture/model' },
    }),
    start: async () => {
      modelCalls += 1;
      throw Error('No models allowed');
    },
    close: async () => {},
  },
});

// Per-frame transcript probe. Installed before the app so the very first
// painted frame of every shell is recorded, not a post-hoc snapshot.
const probeScript = ({ cwd, sessionId }) => {
  localStorage.setItem(
    'prime-studio.selection',
    JSON.stringify({ cwd, sessionId, projectOverview: false }),
  );
  const frames = [];
  window.__frames = frames;
  const t0 = performance.now();
  const sample = (scroller, root, pane) => {
    const mounted = [...root.querySelectorAll(':scope > .message')];
    const last = mounted.at(-1) || null;
    return {
      pane,
      t: Math.round(performance.now() - t0),
      mounted: mounted.length,
      scrollTop: Math.round(scroller.scrollTop),
      scrollHeight: Math.round(scroller.scrollHeight),
      clientHeight: Math.round(scroller.clientHeight),
      bottomGap: Math.round(scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight),
      firstId: mounted[0]?.dataset?.messageId || '',
      lastId: last?.dataset?.messageId || '',
      hidden: Boolean(root.hidden),
    };
  };
  const tick = () => {
    const host = document.getElementById('conversation-scroll');
    const hostRoot = document.getElementById('messages');
    if (host && hostRoot) frames.push(sample(host, hostRoot, 'host'));
    for (const scroller of document.querySelectorAll('.cvw-scroller')) {
      const root = scroller.querySelector('.cvw-messages');
      if (root) frames.push(sample(scroller, root, scroller.closest('[data-dock-panel]')?.dataset.dockPanel || 'pane'));
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
};

// Negative control: OLD_UI_DIR serves the pre-fix copies of the paging/window
// modules (git show HEAD:<path>) so the guard can be proven to fail on them.
// Unused by a normal run.
const OLD_UI_DIR = process.env.OLD_UI_DIR || '';
const OLD_UI_FILES = ['conversation.js', 'conversation-window.js', 'history-pages.js'];
const serveOldUi = async (target) => {
  if (!OLD_UI_DIR) return;
  for (const name of OLD_UI_FILES)
    await target.route(`**/${name}*`, async (route) => {
      await route.fulfill({
        contentType: 'text/javascript; charset=utf-8',
        body: await readFile(join(resolve(OLD_UI_DIR), name), 'utf8'),
      });
    });
};

const checks = [];
const check = (name) => {
  checks.push(name);
  console.log('PASS', name);
};
const report = { turns: TURNS, resultLines: RESULT_LINES, cpuThrottle: CPU, passes: {} };
let browser;
const errors = [];
const requests = [];

// First frame that really shows this conversation, then every frame after it.
function firstDisplay(frames, pane, lastId) {
  const index = frames.findIndex((f) => f.pane === pane && !f.hidden && f.mounted > 0 && f.lastId === lastId);
  assert.ok(index >= 0, `no displayed frame for ${pane} / ${lastId}`);
  return { frame: frames[index], after: frames.slice(index).filter((f) => f.pane === pane) };
}
function assertBottomFirstDisplay(frames, pane, lastId, label) {
  const { frame, after } = firstDisplay(frames, pane, lastId);
  assert.ok(
    frame.bottomGap < 4,
    `${label}: first displayed frame must already be at the bottom (${JSON.stringify(frame)})`,
  );
  assert.ok(
    frame.mounted <= MOUNT_BUDGET,
    `${label}: first display mounted ${frame.mounted} blocks, budget ${MOUNT_BUDGET} (cap ${WINDOW_DEFAULTS.maxMounted})`,
  );
  const drifted = after.find((f) => f.mounted > 0 && f.bottomGap > f.clientHeight);
  assert.equal(
    drifted,
    undefined,
    `${label}: transcript drifted away from the bottom while following (${JSON.stringify(drifted)})`,
  );
  return frame;
}

try {
  await app.store.project({ cwd: fixture.cwd });
  await new Promise((done) => app.server.listen(0, '127.0.0.1', done));
  const url = `http://127.0.0.1:${app.server.address().port}`;
  browser = await launchStudioBrowser();

  // ---------------------------------------------------------------- mobile
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 3,
    isMobile: true,
    hasTouch: true,
    locale: 'fr-FR',
    reducedMotion: 'reduce',
    serviceWorkers: 'block',
  });
  await context.addInitScript(probeScript, { cwd: fixture.cwd, sessionId: main });
  const page = await context.newPage();
  page.setDefaultTimeout(30000);
  page.on('pageerror', (error) => errors.push(String(error?.message || error)));
  await serveOldUi(page);
  page.on('response', async (response) => {
    const parsed = new URL(response.url());
    if (parsed.pathname !== '/api/history') return;
    const entry = {
      id: parsed.searchParams.get('id'),
      limit: Number(parsed.searchParams.get('limit')),
      before: Boolean(parsed.searchParams.get('before')),
      status: response.status(),
    };
    try {
      const body = await response.body();
      entry.bytes = body.length;
    } catch {}
    requests.push(entry);
  });
  if (CPU > 1) {
    const cdp = await context.newCDPSession(page);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: CPU });
  }
  const started = Date.now();
  await page.goto(url);
  const host = page.locator('#messages');
  await expect(host).toContainText(`ANSWER ${TURNS - 1}`, { timeout: 60000 });
  const frames = () => page.evaluate(() => window.__frames);
  const newest = `${main}-a${TURNS - 1}`;
  const firstFrames = await frames();
  const firstFrame = assertBottomFirstDisplay(firstFrames, 'host', newest, 'mobile first display');
  report.passes.mobile = {
    wallMs: Date.now() - started,
    firstDisplay: firstFrame,
    firstRequest: requests[0],
    requests: requests.length,
  };
  const newestPage = requests.find((r) => r.id === main && !r.before);
  assert.ok(newestPage, 'the first display must fetch a newest page');
  assert.ok(
    newestPage.limit <= HISTORY_FIRST_PAGE_SIZE,
    `first page must be short (${newestPage.limit} > ${HISTORY_FIRST_PAGE_SIZE})`,
  );
  check(`mobile first display is bottom-anchored (${firstFrame.mounted} blocks, ${firstFrame.bottomGap}px from bottom, ${newestPage.limit}-message page)`);

  // Older pages still arrive upward, 80 at a time, without moving the reader.
  const anchor = () =>
    page.locator('#conversation-scroll').evaluate((scroller) => {
      const box = scroller.getBoundingClientRect();
      const node = [...scroller.querySelectorAll('.messages > .message')].find((n) => {
        const b = n.getBoundingClientRect();
        return b.bottom > box.top + 10 && b.top < box.bottom;
      });
      return node ? { id: node.dataset.messageId, top: node.getBoundingClientRect().top - box.top } : null;
    });
  await page.locator('#conversation-scroll').hover();
  await page.mouse.wheel(0, -100000);
  const before = await anchor();
  assert.ok(before?.id, 'a visible message must anchor the upward load');
  await expect
    .poll(() => requests.filter((r) => r.id === main && r.before && r.status === 200).length, { timeout: 30000 })
    .toBeGreaterThan(0);
  const older = requests.filter((r) => r.id === main && r.before).at(-1);
  assert.equal(older.limit, HISTORY_PAGE_SIZE, 'older pages keep the full page size');
  const after = await page.locator('#conversation-scroll').evaluate((scroller, id) => {
    const node = [...scroller.querySelectorAll('[data-message-id]')].find((n) => n.dataset.messageId === id);
    return node ? node.getBoundingClientRect().top - scroller.getBoundingClientRect().top : null;
  }, before.id);
  assert.ok(
    after !== null && Math.abs(after - before.top) < 4,
    `upward load moved the reader: ${JSON.stringify({ before, after })}`,
  );
  const deep = (await frames()).filter((f) => f.pane === 'host').at(-1);
  assert.ok(
    deep.mounted <= WINDOW_DEFAULTS.maxMounted,
    `mounted window must stay bounded after paging (${deep.mounted})`,
  );
  check(`older page loads upward and keeps the reading anchor (${Math.round(Math.abs(after - before.top))}px)`);

  // Fast session switch: the new conversation must restart at its bottom.
  await page.evaluate(() => window.__frames.splice(0, window.__frames.length));
  const switchStart = Date.now();
  await page.locator('#toggle-sidebar').click();
  const otherRow = page.locator(`#session-list .session-row[data-session-id="${other}"] .session-select`);
  await expect(otherRow).toBeVisible({ timeout: 30000 });
  await otherRow.click();
  await expect(host).toContainText(`ANSWER ${TURNS - 1}`, { timeout: 60000 });
  const switchFrames = await frames();
  const switchFrame = assertBottomFirstDisplay(switchFrames, 'host', `${other}-a${TURNS - 1}`, 'session switch');
  const switchPage = requests.filter((r) => r.id === other && !r.before).at(-1);
  assert.ok(switchPage && switchPage.limit <= HISTORY_FIRST_PAGE_SIZE, 'a switch fetches the short first page');
  report.passes.switch = { wallMs: Date.now() - switchStart, firstDisplay: switchFrame, sessionId: other, page: switchPage };
  check(`fast session switch displays the newest messages at the bottom (${switchFrame.mounted} blocks, ${switchFrame.bottomGap}px)`);
  await page.screenshot({ path: join(out, 'first-paint-mobile.png') });
  await context.close();

  // --------------------------------------------------- desktop + docked pane
  const deskContext = await browser.newContext({
    viewport: { width: 1680, height: 1000 },
    locale: 'fr-FR',
    reducedMotion: 'reduce',
    serviceWorkers: 'block',
  });
  await deskContext.addInitScript(probeScript, { cwd: fixture.cwd, sessionId: main });
  await deskContext.addInitScript(
    ({ cwd, main: first, other: second }) => {
      const group = (id, panel) => ({ kind: 'group', id, panels: [panel], active: panel });
      localStorage.setItem(
        'prime-studio.docking.layout',
        JSON.stringify({
          version: 4,
          enabled: true,
          root: {
            kind: 'split',
            id: 'outer',
            dir: 'column',
            ratio: 0.5,
            first: group('top', 'conversation'),
            second: group('bottom', 'conv:second'),
          },
        }),
      );
      localStorage.setItem(
        'prime-studio.docking.conversations',
        JSON.stringify({
          version: 1,
          activeId: 'conversation',
          entries: [first, second].map((sessionId, index) => ({
            id: index ? 'conv:second' : 'conversation',
            kind: 'session',
            nonce: sessionId,
            sessionId,
            projectCwd: cwd,
            execCwd: cwd,
            viewRunId: null,
            gen: null,
          })),
        }),
      );
    },
    { cwd: fixture.cwd, main, other },
  );
  const deskPage = await deskContext.newPage();
  deskPage.setDefaultTimeout(30000);
  deskPage.on('pageerror', (error) => errors.push(String(error?.message || error)));
  await serveOldUi(deskPage);
  if (CPU > 1) {
    const cdp = await deskContext.newCDPSession(deskPage);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: CPU });
  }
  const deskStart = Date.now();
  await deskPage.goto(url);
  await expect(deskPage.locator('#messages')).toContainText(`ANSWER ${TURNS - 1}`, { timeout: 60000 });
  await expect(deskPage.locator('.cvw-messages').last()).toContainText(`ANSWER ${TURNS - 1}`, { timeout: 60000 });
  const deskFrames = await deskPage.evaluate(() => window.__frames);
  const primary = assertBottomFirstDisplay(deskFrames, 'host', `${main}-a${TURNS - 1}`, 'docked primary');
  const dockPane = [...new Set(deskFrames.map((f) => f.pane))].find((p) => p !== 'host');
  const second = assertBottomFirstDisplay(deskFrames, dockPane, `${other}-a${TURNS - 1}`, 'docked pane');
  report.passes.docked = { wallMs: Date.now() - deskStart, primary, second, pane: dockPane };
  check(`docked primary and second pane both open at the bottom (${primary.mounted} / ${second.mounted} blocks)`);
  await deskPage.screenshot({ path: join(out, 'first-paint-docked.png') });
  await deskContext.close();

  assert.deepEqual(errors, []);
  assert.equal(modelCalls, 0);
  report.checks = checks;
  report.requests = requests;
  console.log(JSON.stringify(report, null, 1));
} finally {
  await writeFile(join(out, 'first-paint-proof.json'), JSON.stringify({ ...report, checks, requests, errors }, null, 1));
  await browser?.close().catch(() => {});
  await app.close?.().catch?.(() => {});
  await new Promise((done) => app.server.close(done));
  await rm(fixture.temp, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 }).catch(() => {});
}
