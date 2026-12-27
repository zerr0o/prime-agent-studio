// Files of this PC in the browser: opened by the user or the agent, never by a page of the web.
import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import { browserUrl, createBrowserManager } from '../lib/browser.mjs';
import { createStudioBrowser } from '../lib/browser-studio.mjs';
import { pickedUrl } from '../lib/browser-pick.mjs';
import { isLocalFile, normalizeBrowserAddress as address } from '../public/browser-address.js';
import { browserReference } from '../public/browser.js';
import { fakeBrowserPipe } from './helpers.mjs';

const page = 'file:///C:/dossier/page.html';
const web = 'https://site.test/';

async function browser(t, options = {}, intercept) {
  const pipe = fakeBrowserPipe({ intercept });
  const manager = createBrowserManager({ connectNative: pipe.connectNative, ...options });
  t.after(() => manager.shutdown());
  await manager.mount('s', pipe.offerMount('s'));
  const commit = (url, more) => pipe.event('Page.frameNavigated', { frame: { id: 'main', url, ...more } });
  const sent = (method) => pipe.calls.filter((c) => c.method === method || c.op === method);
  return { ...pipe, manager, commit, sent, state: () => manager.state('s') };
}

test('a path copied from Windows, with or without quotes, becomes an address', () => {
  for (const [raw, href] of [
    [page, page],
    ['C:\\dossier\\page.html', page],
    [' "C:\\dossier\\page.html" ', page],
    ['c:/dossier/page.html', page],
    ['FILE:///c:/dossier/page.html', page],
    ['file:///C|/dossier/page.html', page],
    ['file://localhost/C:/dossier/page.html', page],
    ['C:\\dossier\\ma page é #1 100%.html', 'file:///C:/dossier/ma%20page%20%C3%A9%20%231%20100%25.html'],
    ['C:\\dossier\\a%20b?.html', 'file:///C:/dossier/a%2520b%3F.html'],
    ['file:///C:/dossier/ma page 100%.html?a=1#b', 'file:///C:/dossier/ma%20page%20100%25.html?a=1#b'],
    ['file:///C:/dossier/%C3%A9%20%23.html', 'file:///C:/dossier/%C3%A9%20%23.html'],
    ['C:\\..\\\\serveur\\x', 'file:///C://serveur/x'], // Still on the drive.
    ['Z:\\', 'file:///Z:/'],
  ])
    assert.equal(address(raw), href, raw);
});

test('no spelling leads to a network share, a device or a shortcut', () => {
  const refused = [
    'file://serveur/partage/x.html',
    'file:////serveur/x',
    'file://///serveur/x',
    'file:\\\\serveur\\x',
    'file://localhost//serveur/x',
    'file://127.0.0.1/c$/x',
    'file:///%5C%5Cserveur/x',
    'file:///C:/%5C%5Cserveur/x',
    'file:///C:/a%2Fb',
    'file://./pipe/x',
    'file:///%3F/C:/x',
    'file:///C:/a.lnk',
    'file:///C:/a.LNK?x#y',
    'file:///C:/a.%6Cnk',
    'file:///C:/a%2Elnk',
    'file:///C:/a.lnk.',
    'file:///C:/a.lnk%20',
    'file:///C:/a.lnk%00',
    'file:///C:/a.lnk/',
    'file:///C:/a.lnk::$DATA',
    'file:///C:/a.html:b.lnk',
    'file:///C:/a.html%3Ab.lnk',
    'file:///C:/a.html:b',
    'file:///dossier/x',
    'file:///',
  ];
  for (const raw of refused) {
    assert.equal(address(raw), '', raw);
    assert.equal(isLocalFile(new URL(raw)), false, raw);
    assert.throws(() => browserUrl(raw), raw);
  }
  for (const raw of ['\\\\serveur\\partage\\x', '"\\\\serveur\\x"', '//serveur/x', '\\\\?\\C:\\x', '\\\\.\\pipe\\x', 'C:page.html', 'C:', 'C:\\a.lnk'])
    assert.equal(address(raw), '', raw);
  assert.equal(address('C:\\a.lnk.html'), 'file:///C:/a.lnk.html');
});

test('the user and the agent open a file; the host hears of it before the page moves', async (t) => {
  const { manager, calls, commit, sent, state } = await browser(t, {}, ({ payload }) => {
    if (payload.method === 'Page.reload') commit(page);
  });
  await manager.open('s', '.', 'C:\\dossier\\page.html');
  assert.equal(state().url, page);
  await manager.navigate('s', 'reload');
  await manager.tabNew('s', '.', page, { user: true });
  assert.deepEqual(sent('policy/file').map((c) => c.url), [page, page, page]);
  assert.ok(calls.findIndex((c) => c.op === 'policy/file') < calls.findIndex((c) => c.method === 'Page.navigate'));
  const before = calls.length;
  for (const raw of ['\\\\serveur\\x', 'file://serveur/x', 'C:\\a.lnk'])
    for (const open of ['open', 'tabNew']) await assert.rejects(async () => manager[open]('s', '.', raw));
  assert.equal(calls.length, before, 'nothing reached the page');
});

test('a page of the web leads to no file: link, window, frame, unannounced page', async (t) => {
  let href;
  const { manager, event, commit, sent, state } = await browser(t, {}, ({ payload }) =>
    href && payload.method === 'DOM.describeNode' ? { node: { localName: 'a', attributes: ['href', href] } } : undefined,
  );
  const window = async (url) => { event('popupRequested', { url }); for (let i = 0; i < 20; i++) await setImmediate(); return state().tabs.length; };
  // Also after a page of this PC, in the same tab: the site inherits nothing.
  await manager.open('s', '.', page);
  await manager.open('s', '.', web);
  assert.equal(await window('file:///C:/secret.html'), 1);
  href = 'file:///C:/secret.html';
  const [{ ref }] = (await manager.snapshot('s')).refs;
  await assert.rejects(manager.click('s', ref), /a web page cannot open a file/);
  assert.deepEqual(sent('policy/file').map((c) => c.url), [page]);
  commit('file:///C:/secret.html');
  assert.deepEqual(state().tabs, [], 'its tab is closed');
});

test('a page of this PC leads to its neighbours, never to a share', async (t) => {
  const { manager, event, commit, state } = await browser(t);
  await manager.open('s', '.', page);
  commit('file:///C:/dossier/suite.html');
  assert.equal(state().url, 'file:///C:/dossier/suite.html');
  await manager.setControl('s', 'user');
  for (const url of ['file://serveur/x', 'file:///C:/a.lnk', 'file:///C:/dossier/nouvelle.html']) {
    event('popupRequested', { url });
    for (let i = 0; i < 20; i++) await setImmediate();
  }
  assert.deepEqual(state().tabs.map((tab) => tab.url), ['file:///C:/dossier/suite.html', 'file:///C:/dossier/nouvelle.html']);
});

test('asking before a new domain: files of this PC are one more domain, and a page of the web never asks for them', async (t) => {
  const asked = [], remembered = [];
  let choice = 'deny';
  const { manager, event, commit, sent, state } = await browser(t, {
    askBeforeNewDomain: true,
    protectedPorts: () => [3333],
    ask: ({ host }) => (asked.push(host), choice),
    rememberHost: (_, origin) => remembered.push(origin),
  });
  const request = async (requestId, url, resourceType = 'Image') => {
    event('Fetch.requestPaused', { requestId, frameId: 'main', resourceType, request: { url } });
    await setImmediate();
    return sent('Fetch.continueRequest').some((c) => c.params.requestId === requestId);
  };
  await assert.rejects(manager.open('s', '.', page), /Navigation blocked: file:/);
  assert.equal(sent('Page.navigate').length, 0);
  assert.equal(await request('blank', page), false);
  choice = 'always';
  await manager.open('s', '.', page);
  assert.deepEqual([asked, remembered], [['file://', 'file://'], ['file://']]);
  assert.deepEqual(sent('policy/grant').map((c) => [c.origin, c.scope]), [['file://', 'top'], ['file://', 'frame']]);
  assert.equal(await request('near', 'file:///C:/dossier/image.png'), true);
  for (const url of ['file://serveur/x.png', 'file:///C:/a.lnk', 'http://127.0.0.1:3333/api/sessions']) assert.equal(await request(url, url), false);
  await manager.open('s', '.', web);
  assert.equal(await request('site', page), false);
  assert.equal(await request('frame', page, 'Document'), false);
  assert.deepEqual(asked, ['file://', 'file://', 'site.test']);
  commit(page);
  assert.deepEqual(state().tabs, []);
});

test('a site already allowed shows in the frames of a local page, beside the others, until the page changes', async (t) => {
  const asked = [], other = 'https://other.test/';
  const { manager, event, sent, calls } = await browser(t, { askBeforeNewDomain: true, ask: ({ host }) => (asked.push(host), 'once') });
  const frame = async (url) => {
    event('Fetch.requestPaused', { requestId: url, frameId: 'child', resourceType: 'Document', request: { url } });
    for (let i = 0; i < 20; i++) await setImmediate();
    assert.ok(sent('Fetch.continueRequest').some((c) => c.params.requestId === url));
  };
  const reachable = () => {
    const held = new Set();
    for (const { op, origin, scope } of calls) if (/^policy\/[gr]/.test(op)) held[op === 'policy/grant' ? 'add' : 'delete'](`${scope} ${origin}`);
    return [...held];
  };
  await manager.open('s', '.', web);
  await manager.open('s', '.', page);
  assert.deepEqual(reachable(), ['top file://', 'frame file://']);
  await frame(web);
  await frame(other);
  assert.deepEqual(asked, ['site.test', 'file://', 'other.test']);
  assert.deepEqual(reachable(), ['top file://', 'frame file://', 'frame https://site.test', 'frame https://other.test']);
  await manager.open('s', '.', other);
  assert.deepEqual(reachable().sort(), ['frame https://other.test', 'top https://other.test']);
  assert.deepEqual(sent('policy/revoke').slice(-3).map((c) => [c.origin, c.scope]), [['file://', 'top'], ['file://', 'frame'], ['https://site.test', 'frame']]);
});

test('an address typed by the user asks nothing, even then', async (t) => {
  const { manager, state } = await browser(t, { askBeforeNewDomain: true, ask: () => assert.fail('no question') });
  await manager.open('s', '.', page, { user: true });
  assert.equal(state().url, page);
});

test('the question names the files of this PC', async (t) => {
  const pipe = fakeBrowserPipe();
  const run = { id: 'run', sessionId: 's', browser: true, cwd: '.', status: 'running', browserLanguage: 'fr' };
  let title;
  const studio = createStudioBrowser({
    store: { knowledgeProject: async () => ({}) }, runs: new Map([['run', run]]), connectNative: pipe.connectNative, askBeforeNewDomain: true,
    pushEvent: (_, { request }) => { title ??= request.title; if (request.status === 'pending') queueMicrotask(() => studio.revoke(run)); },
  });
  t.after(() => studio.close());
  await assert.rejects(studio.tool('browser_open', { ownerId: 'run', rootSessionId: 's' }, { url: page }));
  assert.equal(title, 'Ouvrir un nouveau domaine : fichiers de ce PC ?');
});

test('a missing file says so, keeps its address, and leaves with the next page', async (t) => {
  const absent = 'file:///C:/absent.html';
  let order = 'commit';
  const { manager, commit, state } = await browser(t, {}, ({ payload }) => {
    if (payload.params?.url !== absent) return;
    if (order === 'commit') commit('chrome-error://chromewebdata/', { unreachableUrl: absent });
    return { errorText: 'net::ERR_FILE_NOT_FOUND' };
  });
  for (order of ['commit', 'reply']) await assert.rejects(manager.open('s', '.', absent), { code: 'browser.fileUnavailable' });
  assert.deepEqual([state().missing, state().url], [absent, 'about:blank']);
  await manager.open('s', '.', page);
  assert.equal(state().missing, '');
  // A dead link inside the page.
  commit('chrome-error://chromewebdata/', { unreachableUrl: absent });
  assert.equal(state().missing, absent);
  commit('chrome-error://chromewebdata/', { unreachableUrl: web });
  assert.equal(state().missing, '');
});

test('a selected element names its file, without query or fragment', () => {
  assert.equal(pickedUrl(`${page}?a=1#b`), page);
  assert.equal(browserReference({ ref: 'e1', role: 'link' }, `${page}?a=1#b`).description, page);
});
