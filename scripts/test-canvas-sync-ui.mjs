// One layout for every device: a computer, a tablet and a guest in consultation, open at
// the same time on one Studio. Only the native bridge is simulated.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createLanGateway, hashAccessCode } from '../lib/lan.mjs';
import { launchStudioBrowser } from './fixtures/browser.mjs';
import { createCanvasSandbox } from './canvas-sandbox.mjs';

const root = await mkdtemp(join(tmpdir(), 'prime-canvas-sync-'));
const sandbox = await createCanvasSandbox({ root });
const browser = await launchStudioBrowser();
const cwd = (index) => sandbox.projects[index].cwd;
const FREE = `tool:browser:free-${'a1'.repeat(16)}`;
const errors = [];
let checks = 0;
const ok = (message) => {
  checks++;
  console.log(`ok - ${message}`);
};
function desktop() {
  window.__PRIME_STUDIO_DESKTOP__ = true;
  window.__TAURI__ = {
    core: {
      async invoke(op, p) {
        if (op === 'native_pane_mount') {
          if (p.sessionId && p.paneId === 'browser-end') window.ended = [...(window.ended || []), p.sessionId];
          return p.sessionId ? `ticket ${p.sessionId}` : '';
        }
        if (op === 'native_pane_layout') return p.seq;
        if (op === 'native_browser_directory_ticket') return 'directory';
        throw new Error(op);
      },
    },
  };
}
const talk = (sessionId, project, x, y) => ({
  id: `i${sessionId}`, type: 'conversation', cwd: cwd(project), sessionId, title: '', x, y, w: 864, h: 1050,
});
// As the 5.0.0-beta.2 wrote it, before any layout was shared.
const before = {
  version: 1,
  open: true,
  camera: { cx: 900, cy: 500, z: 0.3 },
  back: null,
  projects: [{ cwd: cwd(1), x: 40, y: 60 }, { cwd: cwd(2), x: 3000, y: 80 }],
  items: [
    talk('demo-1-0', 1, 0, 0),
    talk('demo-1-1', 1, 900, 0),
    talk('demo-2-0', 2, 0, 0),
    { id: 'itool', type: 'tool', cwd: cwd(1), tool: 'tool:roadmap:v1', title: '', x: 1800, y: 0, w: 560, h: 740 },
    { id: 'ifree', type: 'tool', cwd: '', tool: FREE, title: '', x: 100, y: 1500, w: 960, h: 680 },
  ],
};
const target = { projectCwd: cwd(1), execCwd: cwd(1), sessionId: 'demo-1-0', viewRunId: null, viewId: null, nonce: null };
const tools = {
  version: 1,
  entries: [
    { id: 'tool:roadmap:v1', locked: true, target },
    { id: FREE, locked: false, target: null },
  ],
};

async function device(name, { url = sandbox.url, init, storage = {}, viewport = { width: 1600, height: 1000 }, cookie } = {}) {
  const context = await browser.newContext({ viewport, locale: 'fr-FR' });
  if (cookie) await context.addCookies([{ ...cookie, url }]);
  if (init) await context.addInitScript(init);
  await context.addInitScript((entries) => {
    if (localStorage.getItem('sync-test')) return;
    localStorage.setItem('sync-test', '1');
    for (const [key, value] of Object.entries(entries)) localStorage.setItem(`prime-studio.${key}`, JSON.stringify(value));
  }, storage);
  const page = await context.newPage();
  page.on('pageerror', (error) => errors.push(`${name}: ${error.stack || error}`));
  const it = { context, page, sent: [] };
  page.on('request', (request) => {
    if (request.method() !== 'GET') it.sent.push(`${request.method()} ${new URL(request.url()).pathname}`);
  });
  await page.goto(url);
  await page.locator('.session-row').first().waitFor();
  await page.waitForTimeout(1200);
  it.layoutWrites = () => it.sent.filter((line) => line.endsWith('/api/canvas')).length;
  it.doc = () => page.evaluate(() => JSON.parse(localStorage.getItem('prime-studio.canvas')));
  it.places = async () => {
    const { items, projects } = await it.doc();
    const at = (item) => projects.find((project) => project.cwd === item.cwd) || { x: 0, y: 0 };
    return Object.fromEntries(items.map((item) => [item.tool || item.sessionId || 'draft', [item.x + at(item).x, item.y + at(item).y]]));
  };
  it.window = (id) => page.locator(`.canvas-window[data-item="${id}"]`);
  it.idOf = async (key) => (await it.doc()).items.find((item) => (item.tool || item.sessionId) === key)?.id;
  // The next reading of the overview, without its ten seconds.
  it.refresh = async () => {
    await page.evaluate(() => dispatchEvent(new Event('online')));
    await page.waitForTimeout(700);
  };
  it.grab = async (key) => {
    const title = it.window(await it.idOf(key)).locator('.canvas-window-icon');
    // Taken in use first: only then does it follow the pointer.
    await title.click();
    await page.waitForTimeout(1000);
    const box = await title.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    return [box.x + box.width / 2, box.y + box.height / 2];
  };
  it.drag = async (key, dx, dy) => {
    const [x, y] = await it.grab(key);
    await page.mouse.move(x + dx, y + dy, { steps: 6 });
    await page.mouse.up();
    await page.waitForTimeout(1500);
  };
  // By the keyboard, which works from any distance.
  it.push = async (key, arrow, times = 3) => {
    const node = it.window(await it.idOf(key));
    await node.focus();
    for (let turn = 0; turn < times; turn++) await node.press(`Shift+${arrow}`);
    await page.waitForTimeout(1500);
  };
  it.fit = async () => {
    await page.click('#canvas-fit');
    await page.waitForTimeout(600);
  };
  it.close = async (key) => {
    const node = it.window(await it.idOf(key));
    await node.focus();
    await node.press('Delete');
    await page.waitForTimeout(1500);
  };
  it.toasts = () => page.locator('.toast').allInnerTexts();
  return it;
}
const shared = async () => JSON.parse(await readFile(join(root, 'studio', 'canvas-layout.json'), 'utf8'));

try {
  // The tablet comes first, with nothing.
  const tablet = await device('tablet', { viewport: { width: 1180, height: 820 } });
  await tablet.page.locator('.session-row[data-session-id="demo-1-0"] .session-select').click();
  await tablet.page.waitForTimeout(600);
  await tablet.page.click('#toggle-canvas');
  await tablet.page.waitForTimeout(1800);
  assert.deepEqual(Object.keys(await tablet.places()), ['demo-1-0']);
  const pc = await device('pc', { init: desktop, storage: { canvas: before, 'docking.tools': tools } });
  await pc.page.waitForTimeout(1500);
  const expected = {
    'demo-1-0': [40, 60], 'demo-1-1': [940, 60], 'demo-2-0': [3000, 80], 'tool:roadmap:v1': [1840, 60], [FREE]: [100, 1500],
  };
  assert.deepEqual(await pc.places(), expected);
  assert.deepEqual((await pc.doc()).camera, before.camera);
  await tablet.refresh();
  assert.deepEqual(await tablet.places(), expected);
  assert.equal(await tablet.page.locator('.canvas-links line').count(), 1);
  assert.notDeepEqual((await tablet.doc()).camera, before.camera);
  ok('Opened after another device, the computer keeps its whole layout, and the other one takes it.');

  // Browsers: only their place travels.
  const card = tablet.window(await tablet.idOf(FREE));
  assert.match(await card.innerText(), /Le navigateur s’affiche sur l’ordinateur/);
  assert.equal(await card.locator('.browser-panel').count(), 0);
  assert.equal(await pc.page.locator('.canvas-window .browser-panel').count(), 1);
  const ended = () => pc.page.evaluate(() => window.ended || []);
  assert.deepEqual(await ended(), []);
  ok('An independent browser keeps its place on the tablet, as a card, and nothing ends it.');

  await pc.fit();
  await pc.drag('demo-2-0', 120, 40);
  await tablet.refresh();
  assert.deepEqual(await tablet.places(), await pc.places());
  assert.notDeepEqual((await pc.places())['demo-2-0'], expected['demo-2-0']);
  await Promise.all([pc.drag('demo-1-1', 30, 90), tablet.push('demo-2-0', 'ArrowRight')]);
  await pc.refresh();
  await tablet.refresh();
  const both = await pc.places();
  assert.deepEqual(await tablet.places(), both);
  assert.notDeepEqual(both['demo-1-1'], expected['demo-1-1']);
  ok('Moved at the same time on two devices, two windows keep both places.');

  // Nothing more to say: no exchange, whatever is clicked or zoomed.
  await pc.page.waitForTimeout(1500);
  const quiet = [pc.layoutWrites(), tablet.layoutWrites(), (await shared()).revision];
  await pc.window(await pc.idOf('demo-1-0')).locator('.canvas-window-icon').click();
  await pc.page.mouse.move(800, 900);
  await pc.page.mouse.wheel(0, 300);
  for (let turn = 0; turn < 3; turn++) for (const each of [pc, tablet]) await each.refresh();
  assert.deepEqual([pc.layoutWrites(), tablet.layoutWrites(), (await shared()).revision], quiet);
  ok('The stacking order and the zoom stay on their device; two open devices never answer each other.');

  // Held, a window does not follow the others.
  await pc.fit();
  const [x, y] = await pc.grab('demo-1-0');
  await pc.page.mouse.move(x + 60, y + 60, { steps: 4 });
  const held = await pc.window(await pc.idOf('demo-1-0')).boundingBox();
  await tablet.push('demo-1-0', 'ArrowDown');
  await tablet.push('demo-2-0', 'ArrowDown');
  await pc.refresh();
  assert.deepEqual(await pc.window(await pc.idOf('demo-1-0')).boundingBox(), held);
  await pc.page.mouse.up();
  await pc.page.waitForTimeout(1500);
  await pc.refresh();
  await tablet.refresh();
  const after = await pc.places();
  assert.deepEqual(await tablet.places(), after);
  assert.deepEqual(await pc.window(await pc.idOf('demo-1-0')).boundingBox(), held);
  assert.notDeepEqual(after['demo-2-0'], both['demo-2-0']);
  ok('A window held on the computer stays under the pointer, and its place wins once dropped.');

  // Added, untied, removed
  await tablet.page.locator('.session-row[data-session-id="demo-2-1"] .session-select').click();
  await tablet.page.waitForTimeout(1800);
  await pc.refresh();
  assert.deepEqual(await pc.places(), await tablet.places());
  assert.ok((await pc.places())['demo-2-1']);
  await tablet.close('demo-1-0');
  await pc.refresh();
  assert.ok(!('demo-1-0' in (await pc.places())));
  assert.equal(await pc.page.locator('.canvas-links line').count(), 0);
  assert.deepEqual(await pc.places(), await tablet.places());
  const free = (await pc.page.evaluate(() => JSON.parse(localStorage.getItem('prime-studio.docking.tools')))).entries.find((entry) => entry.id === 'tool:roadmap:v1');
  assert.equal(free.locked, false);
  ok('Added or removed on one device, a window is on the other one, and its tool is let go.');

  await tablet.close(FREE);
  assert.ok(!tablet.sent.some((line) => line.includes('/api/browser/')));
  assert.deepEqual(await tablet.toasts(), []);
  assert.deepEqual(await ended(), []);
  await pc.refresh();
  await pc.page.waitForTimeout(500);
  assert.deepEqual(await ended(), [`_free-${'a1'.repeat(16)}`]);
  assert.ok(!(FREE in (await pc.places())));
  ok('Closing the card of an independent browser ends it on the computer, by the computer.');

  // Offline
  await tablet.context.setOffline(true);
  await tablet.push('demo-1-1', 'ArrowRight');
  await tablet.close('demo-2-1');
  await pc.fit();
  await pc.drag('demo-2-0', 0, -60);
  const moved = [(await tablet.places())['demo-1-1'], (await pc.places())['demo-2-0']];
  await tablet.context.setOffline(false);
  await tablet.refresh();
  await tablet.page.waitForTimeout(800);
  await pc.refresh();
  const joined = await pc.places();
  assert.deepEqual(await tablet.places(), joined);
  assert.deepEqual([joined['demo-1-1'], joined['demo-2-0'], joined['demo-2-1']], [...moved, undefined]);
  ok('Back online, a device sends what it changed and keeps what the others did.');

  // Behind the tabs, or not even opened since the start, the canvas of the computer follows.
  await pc.page.click('#toggle-canvas');
  await pc.page.waitForTimeout(1200);
  await tablet.push('demo-1-1', 'ArrowDown');
  await pc.refresh();
  assert.deepEqual(await pc.places(), await tablet.places());
  await pc.page.reload();
  await pc.page.locator('.session-row').first().waitFor();
  await pc.page.waitForTimeout(1500);
  assert.equal(await pc.page.locator('.canvas-window').count(), 0);
  await tablet.push('demo-1-1', 'ArrowDown');
  await pc.refresh();
  assert.deepEqual(await pc.places(), await tablet.places());
  assert.equal((await pc.doc()).open, false);
  await pc.page.click('#toggle-canvas');
  await pc.page.waitForTimeout(1500);
  assert.deepEqual(await pc.places(), await tablet.places());
  assert.equal(await pc.page.locator('.canvas-window').count(), Object.keys(await tablet.places()).length);
  ok('In the Windows mode, a computer follows the layout and finds it when it opens the canvas.');

  // Consultation
  const salt = '7'.repeat(32);
  const gateway = createLanGateway({
    host: '127.0.0.1',
    upstreamPort: Number(new URL(sandbox.url).port),
    config: { salt, codeHash: hashAccessCode('49283175', salt), readOnly: true },
  });
  await new Promise((done) => gateway.listen(0, '127.0.0.1', done));
  const url = `http://127.0.0.1:${gateway.address().port}`;
  const login = await fetch(`${url}/lan/login`, {
    method: 'POST', redirect: 'manual', body: 'code=49283175',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: url },
  });
  const [cookieName, value] = login.headers.get('set-cookie').split(';')[0].split('=');
  const guest = await device('guest', { url, cookie: { name: cookieName, value } });
  await guest.page.click('#toggle-canvas');
  await guest.page.waitForTimeout(1800);
  const seen = await guest.places();
  assert.deepEqual(seen, await pc.places());
  const { revision } = await shared();
  await guest.push('demo-1-1', 'ArrowDown');
  assert.notDeepEqual((await guest.places())['demo-1-1'], seen['demo-1-1']);
  await guest.refresh();
  assert.equal(guest.layoutWrites(), 0);
  assert.equal((await shared()).revision, revision);
  assert.deepEqual(await guest.toasts(), []);
  const refused = await fetch(`${url}/api/canvas`, { method: 'PATCH', body: '{}', headers: { Cookie: `${cookieName}=${value}`, Origin: url, 'Content-Type': 'application/json' } });
  assert.notEqual(refused.status, 200);
  await pc.fit();
  await pc.drag('demo-2-0', 40, 0);
  await guest.refresh();
  assert.deepEqual((await guest.places())['demo-2-0'], (await pc.places())['demo-2-0']);
  gateway.closeAllConnections();
  await new Promise((done) => gateway.close(done));
  ok('In consultation the layout is read, followed, and never written, without an error.');

  // The tools of a device lost, and they alone: it opens, and gets them back, tied as before.
  const loose = await tablet.places();
  assert.ok(Object.keys(loose).some((key) => key.startsWith('tool:')));
  await tablet.page.evaluate(() => {
    const forget = () => localStorage.removeItem('prime-studio.docking.tools');
    addEventListener('pagehide', forget);
  });
  await tablet.page.reload();
  await tablet.page.locator('.session-row').first().waitFor();
  await tablet.page.waitForTimeout(2000);
  assert.deepEqual(await tablet.places(), await pc.places());
  assert.equal(await tablet.page.locator('.canvas-window').count(), Object.keys(await pc.places()).length);
  ok('A device that lost its tools opens all the same, and finds them again.');

  // Opened again, the computer starts from what it had, in the same document as before.
  const last = await pc.places();
  await pc.page.reload();
  await pc.page.locator('.session-row').first().waitFor();
  await pc.page.waitForTimeout(1500);
  assert.deepEqual(await pc.places(), last);
  const { version, projects, items } = await pc.doc();
  assert.deepEqual([version, projects.length, items.length], [1, 2, Object.keys(last).length]);
  assert.deepEqual(errors, []);
  ok('Reloaded, the computer shows the same layout, still readable by the previous version.');
  console.log(JSON.stringify({ checks }));
} catch (error) {
  console.error(errors.join('\n'));
  throw error;
} finally {
  await browser.close();
  await sandbox.close();
  await rm(root, { recursive: true, force: true, maxRetries: 5 }).catch(() => {});
}
