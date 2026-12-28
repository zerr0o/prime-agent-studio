import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createBrowserManager } from '../lib/browser.mjs';
import { createStudioBrowser } from '../lib/browser-studio.mjs';
import { createUploads, projectFiles } from '../lib/browser-site.mjs';
import { fakeBrowserPipe } from './helpers.mjs';

const soon = () => delay(90);
const SAVED = process.platform === 'win32' ? 'C:\\Dossier\\rapport.pdf' : '/dossier/rapport.pdf';
/** A page open in front of the user, who has it. */
async function browsing({ viewer = null, intercept, ...options } = {}) {
  let receive;
  const proxy = [];
  const pipe = fakeBrowserPipe({ intercept: (call) => intercept?.(call) });
  const api = createBrowserManager({
    connectNative: (listener) => pipe.connectNative((receive = listener)),
    createEgress: async () => ({ port: 3330, set: (origins, open) => proxy.push(open ? 'open' : [...origins]), close() {} }),
    ...options,
  });
  await api.mount('s', pipe.offerMount('s'), viewer);
  await api.open('s', '.', 'https://page.test/', { user: true });
  await api.setControl('s', 'user');
  return {
    api,
    pipe,
    proxy,
    asks: (id, kind, user = true) => pipe.event('permissionRequested', { id, kind, origin: 'https://page.test/', user }),
    visits: (url) => pipe.event('Page.frameNavigated', { frame: { id: 'main', url } }),
    follow: (id, state, received = 10, path = SAVED) =>
      receive({ event: 'download', tab: '', epoch: 0, params: { id, path, received, total: 20, state } }),
    answers: () => pipe.calls.filter(({ op }) => op === 'site/answer').map(({ id, allow, keep }) => [id, allow, keep]),
  };
}
const kinds = (api) => api.state('s').siteAsks?.kinds;
const answer = (api, choice) => api.site.answer('s', api.state('s').siteAsks.id, choice);

test('a call is one question, the next one waits for its turn, and each choice lasts as long as it says', async () => {
  const { api, pipe, asks, visits, answers } = await browsing();
  try {
    asks(1, 'microphone');
    asks(2, 'camera');
    assert.equal(kinds(api), undefined);
    await soon();
    assert.deepEqual(kinds(api), ['microphone', 'camera']);
    assert.equal(api.state('s').siteAsks.site, 'https://page.test');
    asks(3, 'geolocation');
    await soon();
    assert.deepEqual([kinds(api), answers()], [['microphone', 'camera'], []]);
    const { id } = api.state('s').siteAsks;
    answer(api, 'once');
    await soon();
    assert.deepEqual(answers(), [[1, true, false], [2, true, false]]);
    assert.throws(() => api.site.answer('s', id, 'always'), { status: 409 }, 'not for the question that came after');
    assert.deepEqual(kinds(api), ['geolocation']);
    answer(api, 'deny');
    await soon();
    asks(4, 'camera');
    asks(5, 'geolocation');
    assert.deepEqual(answers().slice(2), [[3, false, true], [4, true, false], [5, false, false]]);
    visits('https://page.test/elsewhere');
    asks(6, 'camera');
    assert.deepEqual(answers().at(-1), [6, true, false], 'another page of the same site');
    visits('https://other.test/');
    asks(7, 'camera');
    await soon();
    assert.deepEqual(kinds(api), ['camera'], 'another site asks again');
    asks(8, 'midi');
    visits('https://page.test/');
    await soon();
    assert.equal(kinds(api), undefined);
    assert.deepEqual(answers().slice(-2).sort(), [[7, false, false], [8, false, false]], 'left without an answer, it may ask again');
    asks(9, 'midi');
    await soon();
    pipe.event('Page.frameNavigated', { frame: { id: 'main', url: 'chrome-error://chromewebdata/', unreachableUrl: 'https://gone.test/' } });
    await soon();
    assert.deepEqual([kinds(api), answers().at(-1)], [undefined, [9, false, false]], 'an error page asks for nothing');
  } finally {
    await api.shutdown();
  }
});

test('a page cannot ask for notifications on arrival', async () => {
  const { api, asks, answers } = await browsing();
  try {
    asks(1, 'notifications', false);
    assert.deepEqual(answers(), [[1, false, false]]);
    asks(2, 'notifications');
    await soon();
    assert.deepEqual(kinds(api), ['notifications']);
  } finally {
    await api.shutdown();
  }
});

test('what was decided for a site can be read and asked again', async () => {
  const saved = [
    { kind: 'microphone', origin: 'https://page.test/', allow: true },
    { kind: 'geolocation', origin: 'https://page.test/', allow: false },
    { kind: 'camera', origin: 'https://other.test/', allow: true },
  ];
  const { api, asks, answers, pipe } = await browsing({ intercept: ({ op }) => (op === 'site/choices' ? Promise.resolve(saved) : undefined) });
  try {
    asks(1, 'clipboard');
    await soon();
    answer(api, 'once');
    await soon();
    assert.deepEqual(await api.site.choices('s'), {
      site: 'https://page.test',
      choices: [{ kind: 'clipboard', choice: 'once' }, { kind: 'microphone', choice: 'always' }, { kind: 'geolocation', choice: 'deny' }],
    });
    await api.site.forget('s', 'geolocation');
    await api.site.forget('s', 'clipboard');
    assert.deepEqual(pipe.calls.filter(({ op }) => op === 'site/forget').map(({ kind, origin }) => [kind, origin]), [['geolocation', 'https://page.test/']]);
    asks(2, 'clipboard');
    await soon();
    assert.deepEqual([kinds(api), answers().length], [['clipboard'], 1]);
  } finally {
    await api.shutdown();
  }
});

test('the user downloads, the agent is told that it cannot', async () => {
  const { api, pipe, follow, answers } = await browsing();
  try {
    pipe.event('downloadRequested', { id: 1 });
    assert.deepEqual([answers(), api.state('s').downloads], [[[1, true, false]], []]);
    follow(1, 'running');
    assert.deepEqual(api.state('s').downloads, [{ id: 1, name: 'rapport.pdf', received: 10, total: 20, state: 'running' }]);
    assert.equal(api.downloaded('s', 1), null, 'not before its end');
    follow(1, 'done', 20);
    assert.equal(api.downloaded('s', 1).path, SAVED);
    assert.equal(api.downloaded('other', 1), null, 'only for its conversation');
    await api.dismissDownload('s', 1);
    assert.deepEqual(api.state('s').downloads, []);
    pipe.event('downloadRequested', { id: 2 });
    follow(2, 'running');
    await api.dismissDownload('s', 2);
    assert.deepEqual(pipe.calls.at(-1), { op: 'download/cancel', tab: '0'.repeat(32), epoch: 1, id: 2 });
    follow(2, 'failed');
    assert.equal(api.state('s').downloads[0].state, 'failed');

    await api.setControl('s', 'agent');
    const { refs } = await api.snapshot('s');
    const click = api.click('s', refs[0].ref);
    await delay(50);
    pipe.event('downloadRequested', { id: 3 });
    pipe.event('screenRequested', { id: 4 });
    assert.match((await click).download, /^Refused/);
    assert.equal((await api.snapshot('s')).download, undefined, 'told once');
    assert.deepEqual(answers().slice(-2), [[3, false, false], [4, false, false]]);
    assert.equal(api.state('s').downloads.length, 1);
  } finally {
    await api.shutdown();
  }
});

test('the address of a file leaves the page where it is, and a tab opened for it goes away', async () => {
  const file = 'https://page.test/file.zip';
  let id = 0;
  const { api, pipe, answers } = await browsing({
    intercept({ payload }) {
      if (payload.method !== 'Page.navigate' || payload.params.url !== file) return;
      setTimeout(() => pipe.event('downloadRequested', { id: ++id }), 150);
      return Promise.resolve({ errorText: 'net::ERR_ABORTED', isDownload: true });
    },
  });
  try {
    await api.open('s', '.', file, { user: true });
    assert.equal(api.state('s').url, 'https://page.test/');
    const { activeTab } = api.state('s');
    await api.tabNew('s', '.', file, { user: true });
    assert.deepEqual([api.state('s').activeTab, api.state('s').tabs.length, api.state('s').control], [activeTab, 1, 'user']);
    assert.deepEqual(answers(), [[1, true, false], [2, true, false]], 'however long the download takes to be asked for');

    await api.setControl('s', 'agent');
    assert.match((await api.open('s', '.', file)).download, /^Refused/);
    assert.match((await api.tabNew('s', '.', file)).download, /^Refused/);
    pipe.event('popupRequested', { url: file });
    await delay(300);
    assert.match((await api.snapshot('s')).download, /^Refused/, 'a link that opens its own tab');
    assert.equal(api.state('s').tabs.length, 1);
  } finally {
    await api.shutdown();
  }
});

test('a download goes on without its tab, and holds the browser open until its end', async () => {
  const { api, pipe, proxy, follow } = await browsing();
  try {
    pipe.event('downloadRequested', { id: 1 });
    follow(1, 'running');
    await api.tabClose('s', api.state('s').activeTab, { user: true });
    assert.deepEqual([proxy, api.state('s').tabs], [['open'], []]);
    follow(1, 'running', 15);
    assert.equal(api.state('s').downloads[0].received, 15);
    follow(1, 'done', 20);
    assert.deepEqual([proxy, api.state('s').downloads[0].state], [['open', []], 'done']);
    pipe.event('environmentExited', pipe.calls.find(({ op }) => op === 'open'));

    // Closed all at once, the browser of a conversation takes its downloads with it.
    await api.open('s', '.', 'https://page.test/', { user: true });
    await api.setControl('s', 'user');
    pipe.event('downloadRequested', { id: 2 });
    follow(2, 'running');
    await api.close('s', true);
    assert.deepEqual([proxy.slice(2), api.state('s').downloads, pipe.calls.some(({ op, id }) => op === 'download/cancel' && id === 2)], [['open', []], [], true]);
  } finally {
    await api.shutdown();
  }
});

test('Windows opens its own window only for the user of this PC', async () => {
  const intercepted = (pipe) => pipe.calls.filter(({ method }) => method === 'Page.setInterceptFileChooserDialog').map(({ params }) => params.enabled);
  const here = await browsing();
  const afar = await browsing({ viewer: 'device' });
  try {
    assert.deepEqual(intercepted(here.pipe), [true, false]);
    const { params } = here.pipe.calls.findLast(({ method }) => method === 'Target.setAutoAttach');
    assert.deepEqual(params, { autoAttach: false, waitForDebuggerOnStart: false, flatten: true }, 'the frames too, and Chromium takes no filter to stop');
    here.pipe.event('screenRequested', { id: 1 });
    assert.deepEqual(here.answers(), [[1, true, false]]);
    await here.api.setControl('s', 'agent');
    assert.deepEqual(intercepted(here.pipe), [true, false, true]);

    assert.deepEqual(intercepted(afar.pipe), [true]);
    afar.pipe.event('screenRequested', { id: 1 });
    assert.deepEqual(afar.answers(), [[1, false, false]]);
  } finally {
    await here.api.shutdown();
    await afar.api.shutdown();
  }
});

const field = (attributes) => ({ method }) =>
  method === 'DOM.describeNode' ? Promise.resolve({ node: { localName: 'input', attributes: ['type', 'file', ...attributes] } }) : undefined;
const given = (pipe) => pipe.calls.filter(({ method }) => method === 'DOM.setFileInputFiles').map(({ params, sessionId }) => [params.files, params.backendNodeId, sessionId]);

test('another device gives its files to the field that asked for them, even in a frame of another site', async () => {
  const { api, pipe } = await browsing({ viewer: 'device', intercept: ({ payload }) => field(['multiple', '', 'accept', 'image/*'])(payload) });
  try {
    const attached = (sessionId) => pipe.event('Target.attachedToTarget', { sessionId, targetInfo: { type: 'iframe', targetId: 'frame' }, waitingForDebugger: false });
    attached('before');
    await soon();
    pipe.event('Page.fileChooserOpened', { backendNodeId: 7, mode: 'selectMultiple' }, 'before');
    await soon();
    // The PC had the page for a while: the frame was no longer followed.
    pipe.event('Target.detachedFromTarget', { sessionId: 'before' });
    attached('after');
    const { chooser } = api.state('s');
    assert.deepEqual([chooser.multiple, chooser.accept], [true, 'image/*']);
    assert.throws(() => api.chooser('s', 'other'), { status: 409 });
    await api.choose('s', chooser.id, ['C:\\a.png']);
    assert.deepEqual([given(pipe), api.state('s').chooser], [[[['C:\\a.png'], 7, 'after']], null]);
    pipe.event('Page.fileChooserOpened', { backendNodeId: 8, mode: 'selectSingle' });
    await soon();
    await api.setControl('s', 'agent');
    await api.setControl('s', 'user');
    assert.equal(api.state('s').chooser, null, 'it was not for the other one');
  } finally {
    await api.shutdown();
  }
});

test('an agent only gives files of its project, to a field that takes them', async () => {
  const folder = await realpath(await mkdtemp(join(tmpdir(), 'studio-site-')));
  const project = join(folder, 'project');
  await mkdir(join(project, 'sub'), { recursive: true });
  await mkdir(join(folder, 'project-secret'));
  for (const file of ['project/a.txt', 'project/sub/b.txt', 'project-secret/c.txt']) await writeFile(join(folder, file), file);
  await symlink(join(folder, 'project-secret'), join(project, 'link'), 'junction');
  const { api, pipe } = await browsing({ intercept: ({ payload }) => field([])(payload) });
  try {
    await api.setControl('s', 'agent');
    assert.deepEqual(await projectFiles(['a.txt', join(project, 'sub', 'b.txt')], project), [join(project, 'a.txt'), join(project, 'sub', 'b.txt')]);
    for (const file of ['../project-secret/c.txt', 'link/c.txt', 'sub', 'missing.txt', '//localhost/c$/Windows/win.ini', join(folder, 'project-secret', 'c.txt')])
      await assert.rejects(projectFiles([file], project), /Only a file of the project folder/, file);

    await assert.rejects(api.upload('s', ['a.txt'], { folder: project }), /No file field is open/);
    pipe.event('Page.fileChooserOpened', { backendNodeId: 9, mode: 'selectSingle' });
    await soon();
    assert.equal((await api.snapshot('s')).fileField, 'open');
    await assert.rejects(api.upload('s', ['a.txt', 'sub/b.txt'], { folder: project }), /takes a single file/);
    const result = await api.upload('s', ['a.txt'], { folder: project });
    assert.deepEqual([result.files, result.fileField], [1, undefined]);
    const { refs } = await api.snapshot('s');
    await api.upload('s', ['sub/b.txt'], { ref: refs[0].ref, folder: project });
    assert.deepEqual(given(pipe), [[[join(project, 'a.txt')], 9, undefined], [[join(project, 'sub', 'b.txt')], 1, undefined]]);
  } finally {
    await api.shutdown();
    await rm(folder, { recursive: true, force: true });
  }
});

test('files of a device come by pieces, in order, and leave with their tab', async () => {
  const folder = join(await mkdtemp(join(tmpdir(), 'studio-uploads-')), 'browser-uploads');
  await mkdir(join(folder, 'old'), { recursive: true });
  const uploads = createUploads(folder);
  const write = (index, name, offset, text) => uploads.write({ tab: 't', chooser: 'c', index, name, offset }, Buffer.from(text));
  try {
    for (let index = 0; index < 11; index++) assert.equal(await write(index, `${index}.txt`, 0, 'ab'), 2);
    assert.equal(await write(1, '1.txt', 0, 'ab'), 2, 'a piece whose answer was lost');
    assert.equal(await write(1, '1.txt', 9, 'zz'), 2, 'nor one from too far');
    assert.equal(await write(1, '1.txt', 2, 'cd'), 4);
    const files = await uploads.files('t', 'c');
    assert.deepEqual(files.map((path) => basename(path)), Array.from({ length: 11 }, (_, index) => `${index}.txt`));
    assert.equal(await readFile(files[1], 'utf8'), 'abcd');
    for (const [name, wanted] of [['..', '_'], ['a/..\\b?.png', 'a_.._b_.png'], ['nul.txt', '_nul.txt'], ['.env', '.env'], ['fin. ', 'fin'], ['é'.repeat(300), 'é'.repeat(process.platform === 'win32' ? 150 : 127)], ['e'.repeat(300), 'e'.repeat(150)]]) {
      await uploads.write({ tab: 'u', chooser: name === '..' ? 'x' : wanted.slice(0, 9), index: 0, name, offset: 0 }, Buffer.from('1'));
      assert.equal(basename((await uploads.files('u', name === '..' ? 'x' : wanted.slice(0, 9)))[0]), wanted);
    }
    assert.deepEqual((await readdir(folder)).sort(), ['t', 'u'], 'what a Studio that stopped had left is gone');
    uploads.closed('t');
    await delay(100);
    assert.deepEqual([await readdir(folder), await uploads.files('t', 'c')], [['u'], []]);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

test('only the window that shows a page answers for it', async () => {
  const pipe = fakeBrowserPipe();
  const opened = [];
  const browser = createStudioBrowser({ store: { history: async () => ({ cwd: '.' }) }, runs: new Map(), connectNative: pipe.connectNative, openDirectory: async (path) => opened.push(path) });
  const post = (route, body) =>
    browser.http({ path: `/api/browser/${route}`, method: 'POST', url: new URL('http://studio/'), readBody: () => ({ sessionId: 's', ...body }), json: (_, status, value) => ({ status, value }) });
  try {
    const ticket = pipe.offerMount('s');
    await post('mount', { ticket });
    await browser.manager.open('s', '.', 'https://page.test/', { user: true });
    pipe.event('permissionRequested', { id: 1, kind: 'camera', origin: 'https://page.test/', user: true });
    await soon();
    const { id } = browser.manager.state('s').siteAsks;
    for (const bad of [undefined, 'f'.repeat(64)]) await assert.rejects(post('site-answer', { id, choice: 'always', ticket: bad }), { status: 403 });
    await assert.rejects(post('site-answer', { id, choice: 'yes', ticket }), { status: 400 });
    await post('site-answer', { id, choice: 'always', ticket });
    await soon();
    assert.deepEqual(pipe.calls.filter(({ op }) => op === 'site/answer').map(({ allow, keep }) => [allow, keep]), [[true, true]]);
    await assert.rejects(post('download-show', { id: 1, ticket }), { status: 404 });
    assert.deepEqual(opened, []);
  } finally {
    await browser.close();
  }
});
