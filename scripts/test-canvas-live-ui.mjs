// Real conversations inside the windows of the canvas: draft, send, stream,
// questions, scrolling, menus, resizing, and what survives when a window is
// freed. Sandbox of canvas-sandbox.mjs: scripted agent, no model, no account.
import assert from 'node:assert/strict';
import { mkdtemp, rm, mkdir, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { launchStudioBrowser } from './fixtures/browser.mjs';
import { createCanvasSandbox } from './canvas-sandbox.mjs';
import { freeSlot, frameOf, WINDOW_SIZE } from '../public/canvas-layout.js';

const root = await mkdtemp(join(tmpdir(), 'prime-canvas-live-'));
const captures = resolve('.local/canvas-ui');
await mkdir(captures, { recursive: true });
const sandbox = await createCanvasSandbox({ root });
const browser = await launchStudioBrowser();
const errors = [];
let checks = 0;
const ok = (message) => {
  checks++;
  console.log(`ok - ${message}`);
};
// Every conversation of the sandbox, project by project.
async function everything() {
  const { projects } = await (await fetch(`${sandbox.url}/api/overview`)).json();
  const saved = { version: 1, open: true, projects: [], items: [] };
  const frames = [];
  const size = WINDOW_SIZE;
  for (const project of projects) {
    const rects = [];
    for (const session of project.sessions) {
      rects.push({ ...freeSlot(rects, size), ...size });
      saved.items.push({
        id: `i-${session.id}`,
        type: 'conversation',
        cwd: project.cwd,
        sessionId: session.id,
        ...rects.at(-1),
      });
    }
    const frame = frameOf(rects);
    const at = freeSlot(frames, frame, { gap: 120 });
    frames.push({ ...frame, ...at });
    saved.projects.push({ cwd: project.cwd, x: at.x - frame.x, y: at.y - frame.y });
  }
  return saved;
}
try {
  const context = await browser.newContext({ viewport: { width: 1600, height: 1000 }, locale: 'fr-FR' });
  await context.addInitScript(
    (value) => {
      if (!localStorage.getItem('prime-studio.canvas')) localStorage.setItem('prime-studio.canvas', value);
      // Live event streams, counted where the page opens them.
      const Native = window.EventSource;
      window.__streams = new Set();
      window.EventSource = class extends Native {
        constructor(...args) {
          super(...args);
          window.__streams.add(this);
        }
        close() {
          window.__streams.delete(this);
          super.close();
        }
      };
    },
    JSON.stringify(await everything()),
  );
  let page;
  const visit = async (prepare) => {
    page = await context.newPage();
    page.on('pageerror', (error) => errors.push(String(error.stack || error)));
    page.on('dialog', (dialog) => {
      errors.push(`dialog: ${dialog.message()}`);
      void dialog.dismiss();
    });
    await prepare?.();
    await page.goto(sandbox.url);
  };
  await visit();
  await page.locator('.canvas-window').first().waitFor();
  await page.locator('.session-row').first().waitFor();
  const settle = () => page.waitForTimeout(900);
  const liveCount = () => page.locator('.canvas-window[data-live]').count();
  const win = (id) => page.locator(`.canvas-window[data-item="i-${id}"]`);
  const EDITOR = '#composer, [data-cvw="composer"]';
  const editor = (id) => win(id).locator(EDITOR);
  const row = (id) => page.locator(`.session-row[data-session-id="${id}"] .session-select`);
  const go = async (id) => {
    for (let turn = 0; turn < 30 && !(await row(id).count()); turn++)
      await page
        .locator('.project-show-more', { hasText: 'Afficher plus' })
        .nth(turn % 3)
        .click({ timeout: 500 })
        .catch(() => {});
    await row(id).click();
    await settle();
    await win(id).locator('.message').first().waitFor();
  };
  const post = (id, message) =>
    fetch(`${sandbox.url}/api/runs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: id, cwd: cwdOf(id), message }),
    });
  const { projects } = await (await fetch(`${sandbox.url}/api/overview`)).json();
  const cwdOf = (id) => projects.find((project) => project.sessions.some((session) => session.id === id)).cwd;
  const zoom = () =>
    page.evaluate(() => new DOMMatrix(getComputedStyle(document.querySelector('.canvas-world')).transform).a);
  const zoomTo = async (value) => {
    const box = await page.locator('#canvas').boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.keyboard.down('Control');
    for (let turn = 0; turn < 12 && Math.abs((await zoom()) / value - 1) > 0.02; turn++) {
      const step = (Math.log((await zoom()) / value) / 0.0018) | 0;
      await page.mouse.wheel(
        0,
        Math.max(-200, Math.min(200, Math.abs(step) < 60 ? Math.sign(step) * 60 : step)),
      );
      await page.waitForTimeout(350);
    }
    await page.keyboard.up('Control');
    await settle();
  };

  // Every window is the real thing, from the first look and for good
  await page.waitForFunction(() => document.querySelectorAll('.canvas-window[data-live]').length === 50);
  assert.equal(await page.locator('.canvas-window-still').count(), 0);
  const bodies = await page.locator('.canvas-window-live').elementHandles();
  const loads = [];
  page.on('request', (request) => /\/api\/sessions\/.*history/.test(request.url()) && loads.push(request.url()));
  for (const level of [0.24, 0.45, 1.4, 0.24]) {
    await zoomTo(level);
    assert.equal(await liveCount(), 50);
    const cut = await page.evaluate(
      () =>
        [...document.querySelectorAll('.canvas-window-title')].filter((title) => {
          const [bar, box] = [title.parentNode.getBoundingClientRect(), title.getBoundingClientRect()];
          return (
            box.width &&
            (box.height > bar.height || title.getClientRects().length > 1 || box.right > bar.right)
          );
        }).length,
    );
    assert.equal(cut, 0, `titles at ${level}`);
  }
  await page.click('#toggle-canvas');
  await settle();
  await page.click('#toggle-canvas');
  await settle();
  let same = 0;
  for (const body of bodies) same += await body.evaluate((node) => node.isConnected && !!node.firstElementChild);
  // The active conversation went to its tab and back: the same view, in a new window.
  assert.ok(same >= 49, `${same} windows untouched`);
  assert.deepEqual(loads, []);
  assert.ok(
    !JSON.stringify(await page.evaluate(() => ({ ...localStorage }))).includes('Voici les points à retenir'),
  );
  ok('All the conversations are real, near or far, and stay so across the modes: nothing is loaded again.');

  // Tags
  const tag = (body) =>
    fetch(`${sandbox.url}/api/tags`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  await tag({ kind: 'tag', label: 'Urgent', color: '#dc2626' });
  const { tags } = await (await fetch(`${sandbox.url}/api/overview`)).json();
  await tag({ kind: 'session', sessionId: 'demo-1-7', id: tags[0].id, checked: true });
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await go('demo-1-7');
  const capsule = win('demo-1-7').locator('.canvas-window-tags .tag-capsule');
  assert.equal(await capsule.innerText(), 'Urgent');
  assert.equal(
    await capsule.evaluate((node) => getComputedStyle(node).color),
    await row('demo-1-7')
      .locator('.tag-capsule')
      .evaluate((node) => getComputedStyle(node).color),
  );
  await win('demo-1-7')
    .locator('.canvas-window-bar')
    .click({ button: 'right', position: { x: 120, y: 12 } });
  await page.click('#session-tag-choices');
  await page.locator('#session-tag-list button', { hasText: 'Urgent' }).click();
  await capsule.waitFor({ state: 'detached', timeout: 3000 });
  await page.keyboard.press('Escape');
  await page.click('#canvas-fit');
  await settle();
  ok('The tags of a conversation show in its header, as in the sidebar, and follow at once.');

  // By the wheel alone: every window in view becomes real, active or not.
  await page.click('#canvas-fit');
  await settle();
  const frame = await page.locator('.canvas-frame-title', { hasText: 'Moteur de jeu' }).boundingBox();
  await page.mouse.move(frame.x + frame.width / 2, frame.y + frame.height / 2);
  for (let turn = 0; turn < 20 && (await zoom()) < 0.66; turn++) {
    await page.mouse.wheel(0, -120);
    await page.waitForTimeout(60);
  }
  await page.waitForTimeout(1800);
  const cards = await page.evaluate(() => {
    const view = document.querySelector('#canvas').getBoundingClientRect();
    return [...document.querySelectorAll('.canvas-window')]
      .filter((node) => {
        const box = node.getBoundingClientRect();
        return (
          box.right > view.left && box.left < view.right && box.bottom > view.top && box.top < view.bottom
        );
      })
      .map((node) => ({
        live: 'live' in node.dataset,
        messages: node.querySelectorAll('.message').length,
        composer: !!node.querySelector('.composer-form textarea'),
      }));
  });
  assert.ok(
    cards.length >= 4 && cards.every((card) => card.live && card.messages && card.composer),
    JSON.stringify(cards),
  );
  await page.screenshot({ path: join(captures, 'wheel-near.png') });
  ok(`Zooming with the wheel alone, the ${cards.length} windows in view all show their conversation.`);

  // Same thing as a tab: messages, look and message box.
  const look = (scope) =>
    page.locator(scope).evaluate((node) => {
      const style = (selector) => {
        const found = [...node.querySelectorAll(selector)].at(-1);
        const { fontSize, lineHeight, color, fontFamily, fontWeight, backgroundColor } =
          getComputedStyle(found);
        return {
          text: found.textContent,
          fontSize,
          lineHeight,
          color,
          fontFamily,
          fontWeight,
          backgroundColor,
        };
      };
      return {
        user: style('.message.user .message-body'),
        answer: style('.message.assistant .markdown'),
        editor: style('.composer-form textarea'),
        send: style('.send-button'),
        controls: [...node.querySelectorAll('.model-controls :is(button, select, input, label)')].map(
          (control) =>
            `${control.tagName} ${control.getClientRects().length > 0} ${getComputedStyle(control).fontSize}`,
        ),
      };
    });
  await go('demo-1-7');
  const onCanvas = await look('.canvas-window.is-active');
  await page.click('#toggle-canvas');
  await settle();
  const inTab = await look('#dock-workspace .dock-panel:not([hidden]):has(.composer-form)');
  await page.click('#toggle-canvas');
  await settle();
  assert.deepEqual(onCanvas, inTab);
  await go('demo-1-10');
  ok('A window shows exactly what the tab shows: messages, look, message box and its options.');

  // Drafts
  const box = editor('demo-1-10');
  await box.click();
  await page.keyboard.type('Brouillon du Canvas');
  await go('demo-1-7');
  await editor('demo-1-7').fill('Autre brouillon');
  await page.click('#canvas-fit');
  await settle();
  await go('demo-1-10');
  assert.equal(await editor('demo-1-10').inputValue(), 'Brouillon du Canvas');
  await page.click('#toggle-canvas');
  await settle();
  const pane = page.locator('#dock-workspace .dock-panel:visible').locator(EDITOR);
  assert.equal(await pane.inputValue(), 'Brouillon du Canvas');
  await pane.fill('Brouillon repris en mode Fenêtres');
  await page.click('#toggle-canvas');
  await settle();
  await go('demo-1-10');
  assert.equal(await editor('demo-1-10').inputValue(), 'Brouillon repris en mode Fenêtres');
  await page.reload();
  await editor('demo-1-10').waitFor();
  await settle();
  assert.equal(await editor('demo-1-10').inputValue(), 'Brouillon repris en mode Fenêtres');
  ok('A draft survives distance, both modes and a reload; two windows keep two drafts.');

  // Send and stream
  await editor('demo-1-10').fill('Réponds une fois');
  await page.keyboard.press('Enter');
  const mine = win('demo-1-10').locator('.message.user', { hasText: 'Réponds une fois' });
  await mine.waitFor();
  assert.equal(await editor('demo-1-10').inputValue(), '');
  const answer = win('demo-1-10').locator('.message.assistant').last();
  await page.waitForFunction((node) => node.textContent.length > 80, await answer.elementHandle());
  assert.equal(await win('demo-1-10').getAttribute('data-status'), 'running');
  await page.click('#toggle-canvas');
  await settle();
  await page.click('#toggle-canvas');
  await settle();
  await page.waitForFunction(
    () => document.querySelector('[data-item="i-demo-1-10"]').dataset.status !== 'running',
    null,
    {
      timeout: 60000,
    },
  );
  await go('demo-1-10');
  await settle();
  assert.equal(await mine.count(), 1);
  const text = await answer.innerText();
  for (const line of new Set(text.split('\n').filter((part) => part.length > 40)))
    assert.equal(text.split(line).length, 2, 'the answer is shown once');
  const history = await (
    await fetch(`${sandbox.url}/api/sessions/demo-1-10/history`).catch(() => null)
  )
    ?.json()
    .catch(() => null);
  if (history?.messages)
    assert.equal(history.messages.filter((m) => m.text === 'Réponds une fois').length, 1);
  ok('A message is sent and its answer streams in place, once, even across a change of mode.');

  // Scrolling and selection, zoomed out a little
  await zoomTo(0.8);
  assert.ok((await zoom()) < 0.95);
  const scroller = win('demo-1-10').locator('.conversation-scroll').last();
  const area = await scroller.boundingBox();
  await page.mouse.move(area.x + area.width / 2, area.y + area.height / 2);
  const z = await zoom();
  await page.mouse.wheel(0, -500);
  await page.waitForTimeout(400);
  assert.equal(await zoom(), z);
  const top = await scroller.evaluate((node) => node.scrollTop);
  assert.ok(
    top > 0 && top < (await scroller.evaluate((node) => node.scrollHeight - node.clientHeight - 100)),
  );
  await win('demo-1-10').locator('.markdown p').first().waitFor();
  const paragraph = win('demo-1-10').locator('.markdown p').last();
  await paragraph.scrollIntoViewIfNeeded();
  const line = await paragraph.boundingBox();
  await page.mouse.move(line.x + 4, line.y + 6);
  await page.mouse.down();
  await page.mouse.move(line.x + 160, line.y + 6, { steps: 5 });
  await page.mouse.up();
  assert.ok((await page.evaluate(() => getSelection().toString())).length > 5);
  assert.equal(await zoom(), z);
  ok('Inside a window the wheel scrolls and the mouse selects text; the surface does not move.');

  // Questions
  await go('demo-1-10');
  await editor('demo-1-10').fill('Pose une question');
  await page.keyboard.press('Enter');
  const form = win('demo-1-10').locator('.agent-question');
  await form.waitFor();
  await page.waitForFunction(
    () => document.querySelector('[data-item="i-demo-1-10"]').dataset.status === 'question',
  );
  await page.screenshot({ path: join(captures, 'question.png') });
  await form.locator('textarea').fill('Une réponse en cours');
  await page.click('#canvas-fit');
  await settle();
  assert.match(
    await page.locator('.canvas-frame-title', { hasText: 'Boutique en ligne' }).innerText(),
    /1 question en attente/,
  );
  await page.screenshot({ path: join(captures, 'question-far.png') });
  await go('demo-1-10');
  assert.equal(await form.locator('textarea').inputValue(), 'Une réponse en cours');
  await form.locator('.question-option').first().click();
  await form.locator('button[type="submit"]').click();
  await page.waitForFunction(
    () => document.querySelector('[data-item="i-demo-1-10"]').dataset.status === 'running',
  );
  ok('A question shows on the card and the project, keeps its unfinished answer, and is answered in place.');

  // Menus over a transformed surface
  await zoomTo(0.8);
  await go('demo-1-7');
  const input = editor('demo-1-7');
  await input.fill('');
  await input.pressSequentially('/');
  const popup = page.locator('.command-suggestions:visible');
  await popup.waitFor();
  const [menu, composer] = [
    await popup.boundingBox(),
    await win('demo-1-7').locator('form.composer-form').boundingBox(),
  ];
  assert.ok(
    Math.abs(menu.x - composer.x) < 3 && Math.abs(menu.y + menu.height - composer.y + 6) < 4,
    'command list on the composer',
  );
  await page.keyboard.press('Escape');
  await input.fill('');
  await win('demo-1-7').locator('.model-picker-button').click();
  await page.locator('#model-dialog[open]').waitFor();
  await page.keyboard.press('Escape');
  await win('demo-1-7')
    .locator('.canvas-window-bar')
    .click({ button: 'right', position: { x: 120, y: 12 } });
  const actions = page.locator('#session-menu:visible');
  await actions.waitFor();
  const [list, bar] = [
    await actions.boundingBox(),
    await win('demo-1-7').locator('.canvas-window-bar').boundingBox(),
  ];
  assert.ok(list.y >= bar.y && list.y < bar.y + 60);
  await page.keyboard.press('Escape');
  await input.click();
  await page.keyboard.press('Control+f');
  await page.locator('.conversation-find input').fill('point');
  await page.waitForFunction(() =>
    /1\/\d/.test(document.querySelector('.conversation-find output')?.textContent || ''),
  );
  const found = await page.evaluate(() => {
    const [range] = CSS.highlights.get('conversation-find');
    const hit = range.getBoundingClientRect();
    const view = range.startContainer.parentElement.closest('.conversation-scroll').getBoundingClientRect();
    return hit.top >= view.top && hit.bottom <= view.bottom;
  });
  assert.ok(found, 'the search result is in view');
  await page.keyboard.press('Escape');
  ok('Commands, model, conversation menu and search open at the right place at 80 %.');

  // Sub-agents: the number the page already reads for the active agent
  await context.route('**/api/inspector?*', async (route) => {
    const response = await route.fetch();
    const data = await response.json();
    await route.fulfill({ json: { ...data, session: { ...data.session, subagentCount: 3 } } });
  });
  await editor('demo-1-7').fill('Fais une analyse longue.');
  await page.keyboard.press('Enter');
  const helpers = win('demo-1-7').locator('.canvas-window-agents');
  await helpers.waitFor({ timeout: 20000 });
  assert.equal(await helpers.innerText(), '3');
  await helpers.click();
  await settle();
  const agents = page.locator('.canvas-window:has(.canvas-window-icon[data-dock-type="agents"])');
  assert.ok(await agents.locator('.inspector-refresh:visible').first().isVisible());
  assert.match(
    await agents.locator('.canvas-window-note').textContent(),
    /Corriger une erreur dans le panier/,
  );
  await agents.hover();
  await agents.locator('.canvas-window-action[aria-label^="Fermer"]').click();
  await go('demo-1-7');
  await win('demo-1-7').locator('.stop-button:visible').click();
  ok('The number of sub-agents shows on the window and opens the Agents view.');

  // Resize
  await page.keyboard.press('Escape');
  const target = win('demo-1-7');
  await target.locator('.canvas-window-bar').hover();
  const size = await target.boundingBox();
  const scale = await zoom();
  await page.mouse.move(size.x + size.width + 3, size.y + size.height + 3);
  await page.mouse.down();
  await page.mouse.move(size.x + size.width - 117, size.y + size.height - 77, { steps: 6 });
  await page.mouse.up();
  await settle();
  const smaller = await target.boundingBox();
  assert.ok(
    Math.abs(size.width - smaller.width - 120) < 2 && Math.abs(size.height - smaller.height - 80) < 2,
  );
  assert.ok(Math.abs(smaller.x - size.x) < 2 && Math.abs(smaller.y - size.y) < 2);
  assert.ok(await target.locator('.send-button').isVisible());
  await page.reload();
  await settle();
  const again = await page.evaluate(() =>
    JSON.parse(localStorage.getItem('prime-studio.canvas')).items.find((item) => item.id === 'i-demo-1-7'),
  );
  assert.ok(
    Math.abs(again.w - (WINDOW_SIZE.w - 120 / scale)) < 3 &&
      Math.abs(again.h - (WINDOW_SIZE.h - 80 / scale)) < 3,
  );
  ok('A window is resized from its corner, under the pointer, and the size is kept.');

  // New conversation, first message, session adopted
  await page.click('#new-session');
  await settle();
  const fresh = page.locator('.canvas-window.is-active');
  assert.ok(await fresh.locator(EDITOR).evaluate((node) => node === document.activeElement), 'ready to type');
  await page.keyboard.type('Bonjour');
  await page.keyboard.press('Enter');
  await fresh.locator('.message.user', { hasText: 'Bonjour' }).waitFor();
  await page.waitForFunction(() =>
    JSON.parse(localStorage.getItem('prime-studio.canvas')).items.every((item) => item.sessionId),
  );
  assert.equal(await page.locator('.canvas-window').count(), 51);
  ok('A new conversation can be typed at once and keeps its window when its session starts.');

  // Streams stay within the connections of the browser
  const busy = ['demo-1-0', 'demo-1-1', 'demo-1-2', 'demo-1-3', 'demo-1-4', 'demo-1-5'];
  for (const id of busy) assert.ok((await post(id, 'Fais une analyse longue.')).ok, id);
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await go('demo-1-2');
  for (let index = 0; index < 3; index++) {
    const count = await page.evaluate(() => window.__streams.size);
    assert.equal(count, 1);
    await page.waitForTimeout(300);
  }
  const quick = Date.now();
  await page.evaluate(() => fetch('/api/overview').then((response) => response.json()));
  assert.ok(Date.now() - quick < 2000, 'ordinary requests still go through');
  const written = () =>
    page.evaluate(
      (ids) => ids.map((id) => document.querySelector(`[data-item="i-${id}"] .messages`).textContent.length),
      busy,
    );
  const before = await written();
  await page.click('#canvas-fit');
  await page.waitForTimeout(2500);
  const after = await written();
  assert.ok(after.filter((length, index) => length > before[index]).length >= 4, `${before} ${after}`);
  // Cut, the connection comes back and nobody misses a word
  await page.evaluate(() => [...window.__streams][0].onerror());
  assert.equal(await page.evaluate(() => window.__streams.size), 0);
  await page.waitForFunction(() => window.__streams.size === 1);
  const resumed = await written();
  await page.waitForTimeout(1500);
  assert.ok((await written()).filter((length, index) => length > resumed[index]).length >= 4);
  // Runs end by themselves: read both sides until they speak of the same moment.
  let runs, title;
  for (let turn = 0; turn < 20; turn++) {
    ({ runs } = await (await fetch(`${sandbox.url}/api/overview`)).json());
    title = await page.locator('.canvas-frame-title', { hasText: 'Boutique en ligne' }).innerText();
    if (title.includes(`${runs.length} agents actifs`)) break;
    await page.waitForTimeout(1000);
  }
  assert.ok(runs.length >= 4 && title.includes(`${runs.length} agents actifs`), `${runs.length}: ${title}`);
  await page.screenshot({ path: join(captures, 'busy.png') });
  ok('Six agents at work, one connection: all of them are written live, also from afar.');

  // An agent that fails while no page follows it
  await page.evaluate(() => fetch('/api/overview').then((response) => response.json()));
  for (const run of runs)
    await fetch(`${sandbox.url}/api/runs/${run.id}/stop`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
  assert.ok((await post('demo-4-3', 'Provoque une erreur.')).ok);
  await page.waitForFunction(
    () => document.querySelector('[data-item="i-demo-4-3"]').dataset.status === 'error',
    null,
    { timeout: 40000 },
  );
  assert.match(await page.locator('.canvas-frame-title', { hasText: 'Domotique' }).innerText(), /1 erreur/);
  await page.reload();
  await page.waitForFunction(
    () => document.querySelector('[data-item="i-demo-4-3"]')?.dataset.status === 'error',
  );
  ok('A failure shows on the card and its project, even for an agent no page followed, and after a reload.');

  // More conversations than real windows: the furthest ones are pictures
  await page.close();
  await visit(() =>
    page.route('**/canvas-layout.js*', async (route) => {
      const source = await readFile(new URL('../public/canvas-layout.js', import.meta.url), 'utf8');
      assert.match(source, /MAX_LIVE = \d+/);
      await route.fulfill({
        contentType: 'text/javascript',
        body: source.replace(/MAX_LIVE = \d+/, 'MAX_LIVE = 8'),
      });
    }),
  );
  await page.click('#canvas-fit');
  await page.waitForFunction(
    () => {
      const windows = [...document.querySelectorAll('.canvas-window')];
      return (
        windows.filter((node) => node.querySelector('.canvas-window-still .message')).length >= 42 &&
        windows.every((node) => node.querySelector('.message'))
      );
    },
    null,
    { timeout: 40000 },
  );
  assert.equal(await liveCount(), 8);
  const pictures = await page.evaluate(() =>
    [...document.querySelectorAll('.canvas-window-still')].map((still) => ({
      inert: still.inert,
      ids: still.querySelectorAll('[id]').length,
      nodes: still.querySelectorAll('*').length,
      composer: !!still.querySelector('.composer-form textarea'),
    })),
  );
  assert.ok(
    pictures.every((still) => still.inert && !still.ids && still.composer && still.nodes < 400),
    JSON.stringify(pictures[0]),
  );
  ok('Beyond the limit, the furthest windows are light pictures of their conversation.');

  // From picture to conversation: nothing blank, nothing moves.
  await page.click('#canvas-fit');
  await settle();
  await page.evaluate(() => {
    const seen = (window.__seen = { frames: 0, blank: 0, swaps: [] });
    const last = new Map();
    const bottom = (node, root) => {
      const rows = root.querySelectorAll('.message');
      const box = node.getBoundingClientRect();
      const row = rows[rows.length - 1]?.getBoundingClientRect();
      return row && { at: ((row.bottom - box.top) * node.offsetHeight) / box.height };
    };
    const look = () => {
      seen.frames++;
      for (const node of document.querySelectorAll('.canvas-window')) {
        const still = node.querySelector('.canvas-window-still');
        const live = 'live' in node.dataset && node.querySelector('.canvas-window-live');
        const now = still ? bottom(node, still) : live && bottom(node, live);
        if (!now) seen.blank++;
        else if (live && last.get(node)?.still) seen.swaps.push(Math.round(now.at - last.get(node).at));
        last.set(node, now && { ...now, still: !!still });
      }
      window.__look = requestAnimationFrame(look);
    };
    look();
  });
  await go('demo-1-6');
  await go('demo-2-3');
  await page.click('#canvas-fit');
  await page.waitForTimeout(1500);
  const seen = await page.evaluate(() => {
    cancelAnimationFrame(window.__look);
    return window.__seen;
  });
  assert.equal(seen.blank, 0, JSON.stringify(seen));
  assert.ok(
    seen.swaps.length >= 1 && seen.swaps.every((gap) => Math.abs(gap) <= 2),
    JSON.stringify(seen.swaps),
  );
  ok('A picture gives way to its conversation without a blank frame or a jump, and back.');

  // A conversation that changes while it is only a picture
  assert.ok((await post('demo-5-1', 'Un mot de plus')).ok);
  await page.waitForFunction(
    () =>
      document
        .querySelector('[data-item="i-demo-5-1"] .canvas-window-still')
        ?.textContent.includes('Un mot de plus'),
    null,
    { timeout: 40000 },
  );
  ok('The picture follows a conversation that changes from afar.');

  // The reading position and the draft of a conversation freed meanwhile
  {
    const id = 'demo-1-6';
    await go(id);
    await editor(id).fill('Brouillon à garder');
    const pane = win(id).locator('.conversation-scroll').last();
    // One message, the first that starts in view, and its distance from the top.
    const readingAt = (known) =>
      pane.evaluate((node, id) => {
        const box = node.getBoundingClientRect();
        const row = [...node.querySelectorAll('[data-message-id]')].find((el) =>
          id ? el.dataset.messageId === id : el.getBoundingClientRect().top > box.top,
        );
        return {
          id: row?.dataset.messageId,
          offset: ((row?.getBoundingClientRect().top - box.top) * node.offsetWidth) / box.width,
        };
      }, known);
    await pane.evaluate((node) => (node.scrollTop = 300));
    await page.waitForTimeout(400);
    const reading = await readingAt();
    const shell = await pane.elementHandle();
    for (const other of ['demo-0-0', 'demo-2-0', 'demo-3-0', 'demo-4-0', 'demo-0-9', 'demo-2-6', 'demo-4-4', 'demo-3-5', 'demo-5-0']) await go(other);
    assert.equal(await shell.evaluate((node) => node.isConnected), false, 'its view was freed');
    await go(id);
    await settle();
    const returned = await readingAt(reading.id);
    assert.ok(
      returned.id === reading.id && Math.abs(returned.offset - reading.offset) < 4,
      JSON.stringify({ reading, returned }),
    );
    assert.equal(await editor(id).inputValue(), 'Brouillon à garder');
  }
  const views = await page.evaluate(() => document.querySelectorAll('.cvw-shell[data-view]').length);
  assert.ok(views <= 3 + (await liveCount()) + 4 + 1, `${views} views in memory`);
  ok('A conversation comes back where the reader left it, with its draft, and memory stays bounded.');

  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ checks, errors }));
} finally {
  await browser.close();
  await sandbox.close();
  await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
