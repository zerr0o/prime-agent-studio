// Independent browsers: for the user alone, never lost, never confused with a conversation.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createStudioBrowser } from '../lib/browser-studio.mjs';
import { createFreePages, FREE_PROFILE, isFreeBrowser } from '../lib/browser-free.mjs';
import { validId } from '../lib/store.mjs';
import {
  createToolViews,
  freeSession,
  isFreeBrowser as isFreePanel,
  validateToolBindings,
} from '../public/tool-views.js';
import { fakeBrowserPipe } from './helpers.mjs';

const free = (digit) => `_free-${String(digit).repeat(32)}`;
const TOOLS = [
  'tabs',
  'tab_new',
  'tab_select',
  'tab_close',
  'open',
  'snapshot',
  'screenshot',
  'click',
  'type',
  'press',
  'navigate',
];

async function studio(t, { file, runs = new Map() } = {}) {
  const pipe = fakeBrowserPipe();
  const store = { history: async (id) => ({ id, cwd: '.' }), knowledgeProject: async () => ({}) };
  const freePages = file && createFreePages(file);
  // Asking before a new domain is for the agents: the user went there on purpose.
  const browser = createStudioBrowser({
    store,
    runs,
    pushEvent() {},
    connectNative: pipe.connectNative,
    askBeforeNewDomain: true,
    freePages,
  });
  t.after(() => browser.close());
  const call = (method, action, data) =>
    browser.http({
      path: `/api/browser/${action}`,
      method,
      url: new URL(`http://x/?${new URLSearchParams(data)}`),
      readBody: () => data,
      json: (_, status, body) => ({ status, body }),
    });
  const post = (action, sessionId, data) => call('POST', action, { sessionId, ...data });
  const mount = async (sid) => {
    const ticket = pipe.offerMount(sid);
    await post('mount', sid, { ticket });
    return ticket;
  };
  return { browser, manager: browser.manager, pipe, call, post, mount };
}

test('its identifier is never the one of a conversation', () => {
  assert.ok(isFreeBrowser(free(1)));
  assert.equal(validId(free(1)), false);
  for (const id of ['_free-', `${free(1)}0`, free('g'), 'free-1', `x${free(1)}`, null, [free(1)]])
    assert.equal(isFreeBrowser(id), false);
});

test('no agent tool lists, reads, captures or drives it, even for a run that claims it', async (t) => {
  const sid = free(1);
  const run = { id: 'run', sessionId: sid, browser: true, cwd: '.', status: 'running' };
  const other = { id: 'other', sessionId: 'chat', browser: true, cwd: '.', status: 'running' };
  const { browser, manager, pipe, post, mount } = await studio(t, {
    runs: new Map([
      ['run', run],
      ['other', other],
    ]),
  });
  const ticket = await mount(sid);
  await post('navigate', sid, { ticket, url: 'https://music.test/' });
  const id = manager.state(sid).activeTab;
  const before = pipe.calls.length;
  for (const tool of TOOLS)
    await assert.rejects(
      browser.tool(
        `browser_${tool}`,
        { ownerId: 'run', rootSessionId: sid },
        { id, url: 'https://x.test/', ref: 'e1', key: 'Enter', text: 'x' },
      ),
      { status: 403 },
      tool,
    );
  for (const act of [
    () => manager.open(sid, '.', 'https://x.test/'),
    () => manager.snapshot(sid),
    () => manager.snapshot(sid, { watching: true }),
    () => manager.screenshot(sid),
    () => manager.click(sid, 'e1'),
    () => manager.press(sid, 'Enter'),
    () => manager.pickAt(sid, 1, 1, id),
  ])
    await assert.rejects(act(), { status: 403 });
  assert.equal(pipe.calls.length, before, 'nothing reached the page');
  // Nor does another conversation see it.
  assert.deepEqual(
    (await browser.tool('browser_tabs', { ownerId: 'other', rootSessionId: 'chat' }, {})).tabs,
    [],
  );
  assert.equal(manager.state(sid).control, 'user');
  assert.ok(pipe.calls.some((c) => c.op === 'inputOwner' && c.owner === 'human'));
});

test('only the window that shows it can ask anything', async (t) => {
  const { manager, call, post, mount } = await studio(t);
  const sid = free(1),
    foreign = await mount(free(2)),
    ticket = await mount(sid);
  await post('navigate', sid, { ticket, url: 'https://music.test/' });
  const { activeTab: id, generation } = manager.state(sid);
  for (const bad of [undefined, '', 'x', foreign, [ticket]])
    for (const [action, data] of [
      ['navigate', { url: 'https://x.test/' }],
      ['tab-new', {}],
      ['tab-close', { id }],
      ['mute', { muted: true }],
      ['end', {}],
      ['click-at', { x: 1, y: 1, tabId: id, generation }],
    ])
      await assert.rejects(post(action, sid, { ...data, ticket: bad }), { status: 403 }, action);
  await assert.rejects(post('watch', sid, { streamId: 'x' }), { status: 403 });
  // What reads or drives a page does not exist for it, ticket or not.
  for (const action of ['permission', 'approval', 'overlay', 'control', 'pick', 'describe-picked'])
    await assert.rejects(
      post(action, sid, { ticket, enabled: true, control: 'agent' }),
      { status: 400 },
      action,
    );
  for (const action of ['state', 'snapshot'])
    await assert.rejects(
      call('GET', action, { sessionId: sid, ticket, presence: '1' }),
      { status: 400 },
      action,
    );
  assert.equal(manager.state(sid).url, 'https://music.test/');
  // And a conversation cannot borrow its routes.
  const chat = await mount('chat');
  for (const action of ['mute', 'end'])
    await assert.rejects(post(action, 'chat', { ticket: chat, muted: true }), { status: 404 });
});

test('it has its own profile, shared by all of them, and no domain question', async (t) => {
  const { pipe, post, mount } = await studio(t);
  for (const digit of [1, 2])
    await post('navigate', free(digit), { ticket: await mount(free(digit)), url: 'https://music.test/' });
  const opened = pipe.calls.filter((c) => c.op === 'open');
  assert.deepEqual(
    opened.map((c) => c.projectKey),
    [FREE_PROFILE, FREE_PROFILE],
  );
  assert.ok(opened.every((c) => c.askBeforeNewDomain === false));
  await post('navigate', 'chat', { ticket: await mount('chat'), url: 'about:blank' });
  const chat = pipe.calls.findLast((c) => c.op === 'open');
  assert.notEqual(chat.projectKey, FREE_PROFILE);
  assert.equal(chat.askBeforeNewDomain, true);
});

test('memory pressure and the domain setting never close it; muting, closing pages and ending do what they say', async (t) => {
  const { manager, pipe, post, mount } = await studio(t);
  const sid = free(1),
    ticket = await mount(sid);
  await post('navigate', sid, { ticket, url: 'https://music.test/' });
  const page = manager.state(sid).activeTab;
  pipe.event('audioChanged', { playing: true });
  assert.deepEqual([manager.state(sid).playing, manager.state(sid).muted], [true, false]);
  await post('mute', sid, { ticket, muted: true });
  assert.ok(pipe.calls.some((c) => c.op === 'mute' && c.muted === true && c.tab === page));
  assert.equal(manager.state(sid).muted, true);
  pipe.offerMount(''); // Its window is not on screen any more.
  await manager.setAskBeforeNewDomain(false);
  for (let i = 0; i < 12; i++) await manager.open(`chat-${i}`, `p${i}`, 'about:blank');
  assert.equal(manager.state(sid).tabs[0].evicted, undefined);
  assert.equal(manager.state(sid).activeTab, page);
  assert.ok(manager.state('chat-0').tabs[0].evicted, 'conversations still make room');
  await post('end', sid, { ticket: await mount(sid) });
  assert.deepEqual(manager.state(sid).tabs, []);
  assert.ok(pipe.calls.some((c) => c.op === 'close' && c.tab === page));
});

test('its pages come back after a restart, once asked for, and are forgotten with its window', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'studio-free-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'independent-browsers.json'),
    sid = free(1);
  const first = await studio(t, { file });
  const ticket = await first.mount(sid);
  await first.post('navigate', sid, { ticket, url: 'https://music.test/a' });
  await first.post('tab-new', sid, { ticket, url: 'https://video.test/' });
  await first.post('tab-new', sid, { ticket, url: 'about:blank' });
  await first.browser.close();
  assert.deepEqual(
    JSON.parse(await readFile(file, 'utf8'))[sid].map((p) => p.url),
    ['https://music.test/a', 'https://video.test/'],
  );

  const next = await studio(t, { file });
  const { tabs, url } = next.manager.state(sid);
  assert.deepEqual(
    tabs.map((p) => [p.url, p.evicted, p.evictionReason]),
    [
      ['https://music.test/a', true, 'restart'],
      ['https://video.test/', true, 'restart'],
    ],
  );
  assert.equal(next.pipe.calls.length, 0, 'nothing plays by itself');
  assert.equal(url, 'https://music.test/a');
  const again = await next.mount(sid);
  await next.post('tab-reopen', sid, { ticket: again, id: tabs[1].id });
  assert.equal(next.manager.state(sid).url, 'https://video.test/');
  assert.equal(next.pipe.calls.find((c) => c.op === 'open').projectKey, FREE_PROFILE);
  // The application stops under the server: addresses are kept, as for a restart.
  next.pipe.disconnect();
  assert.deepEqual(
    next.manager
      .state(sid)
      .tabs.map((p) => p.url)
      .sort(),
    ['https://music.test/a', 'https://video.test/'],
  );
  next.pipe.reconnect();
  await next.post('end', sid, { ticket: await next.mount(sid) });
  await next.browser.close();
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), {});
});

test('a damaged file never stops Studio and never brings a strange address back', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'studio-free-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'pages.json');
  await writeFile(file, '{');
  assert.deepEqual(createFreePages(file).all(), []);
  await writeFile(
    file,
    JSON.stringify({
      chat: [{ url: 'https://x.test/' }],
      [free(1)]: [{ url: 'file:///C:/x' }, { url: 7 }, null, { url: 'https://ok.test/', title: 7 }],
      [free(2)]: 'x',
    }),
  );
  assert.deepEqual(
    createFreePages(file)
      .all()
      .map((p) => [p.sid, p.url, p.title]),
    [[free(1), 'https://ok.test/', '7']],
  );
});

test('its panel is a plain browser for the layouts, never lent to a conversation', () => {
  let saved = null;
  const views = createToolViews({
    read: () => null,
    write: (_, value) => (saved = value),
    getSnapshot: () => ({}),
    create: () => ({ root: {} }),
  });
  const { id, kind, locked } = views.createView('free_browser');
  assert.deepEqual([isFreePanel(id), kind, locked], [true, 'browser', false]);
  assert.ok(isFreeBrowser(freeSession(id)));
  assert.equal(isFreePanel(views.createView('browser').id), false);
  // 5.0.0-beta.1 reads the same document and keeps every entry.
  assert.ok(validateToolBindings(saved).entries.some((entry) => entry.id === id));
  while (views.entries.size < 66) views.createView('browser');
  assert.equal(views.createView('free_browser'), null);
  for (let i = 0; i < 3; i++) assert.equal(isFreePanel(views.createView('browser').id), false);
});
