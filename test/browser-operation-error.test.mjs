import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { browserOperationErrorKey, browserToolDeadline } from '../public/browser-operation-error.js';
import { formatMessage } from '../public/i18n-core.js';
import { createComputerUseBridge } from '../lib/computer-use-bridge.mjs';
import { createStudioBrowser } from '../lib/browser-studio.mjs';
import { fakeBrowserPipe } from './helpers.mjs';

register('./typebox-hook.mjs', import.meta.url);
const cancelled = 'browser.operationCancelled', timeout = 'browser.operationTimeout';
const nativeFailure = nativeCode => Object.assign(new Error('Native operation failed'), { nativeCode });
const nativeFailures = Object.entries({ host:'browser.nativeHost', invalid:'browser.nativeInvalid', denied:'browser.nativeDenied',
  limit:'browser.nativeLimit', stale:'browser.nativeStale', timeout, hidden:'browser.paneRequired', capture_size:'browser.captureSize', capture_busy:'browser.captureBusy' })
  .map(([code,key]) => [nativeFailure(code),key]);

test('tool budgets include admission and queue time, not just individual native commands', () => {
  for (const [action,ms] of Object.entries({open:20000,navigate:20000,tab_new:20000,snapshot:15000,
    screenshot:10000,press:10000,type:10000,click:10000,tabs:10000,tab_close:10000,tab_select:10000}))
    assert.equal(browserToolDeadline('browser_'+action), ms);
});

test('browser fetch, navigation and native deadlines are distinct from cancellation and denial', () => {
  assert.equal(browserOperationErrorKey(AbortSignal.abort().reason), cancelled);
  assert.equal(browserOperationErrorKey(new Error('This operation was aborted')), cancelled);
  assert.equal(browserOperationErrorKey(new Error('Navigation failed: net::ERR_ABORTED.')), cancelled);
  assert.equal(browserOperationErrorKey(new DOMException('Deadline reached', 'TimeoutError')), timeout);
  for (const [failure,key] of nativeFailures) {
    assert.equal(browserOperationErrorKey(failure), key);
    assert.notEqual(formatMessage(key, {}, 'fr'), formatMessage(key, {}, 'en'));
    assert.equal(browserOperationErrorKey(new Error(failure.nativeCode)), undefined); // Not website text.
  }
  assert.equal(browserOperationErrorKey(new Error('Navigation blocked: timeout.example.')), undefined);
});

test('browser tool local signal and private bridge failures reach the tool in the run language', async t => {
  const caller = { ownerId: 'owner', rootSessionId: 'sid', sessionId: 'sid', cwd: '.' };
  let failure;
  const bridge = createComputerUseBridge({ manager: { status: () => ({}) }, resolveCaller: async () => caller,
    browserTool: async () => { throw failure; } });
  t.after(() => bridge.close()); await bridge.ready;
  const registerBrowser = (await import('../runtime/studio-browser-extension.mjs')).default;
  const ctx = { cwd: '.', sessionManager: { getSessionId: () => 'sid', getSessionFile: () => '' } };
  const keys = ['PRIME_STUDIO_COMPUTER_USE_CONFIG','PRIME_STUDIO_BROWSER_LANGUAGE'];
  const prev = keys.map(k => process.env[k]);
  try {
    process.env[keys[0]] = JSON.stringify(bridge.config);
    for (const language of ['fr','en']) {
      process.env[keys[1]] = language;
      const tools = new Map(); registerBrowser({ registerTool: t => tools.set(t.name, t) });
      const open = signal => tools.get('browser_open').execute('t', { url: 'about:blank' }, signal, undefined, ctx);
      for (const [error, signal, key] of [...nativeFailures.map(([error,key]) => [error,undefined,key]),
        ...['browser.userHasControl','browser.paneRequired'].map(code => [Object.assign(new Error(),{code}),undefined,code]),
        [AbortSignal.abort().reason, undefined, cancelled], [null, AbortSignal.abort(), cancelled],
        [null, AbortSignal.abort(new DOMException('', 'TimeoutError')), timeout]]) {
        failure = error;
        await assert.rejects(open(signal), e => e.message.endsWith(formatMessage(key, {}, language)));
      }
    }
  } finally { keys.forEach((k,i) => { if (prev[i] === undefined) delete process.env[k]; else process.env[k] = prev[i]; }); }
});

test('a stalled identity resolver cannot keep a tool open or dispatch it after Stop', async t => {
  const caller = { ownerId:'owner', rootSessionId:'sid', sessionId:'sid', cwd:'.' };
  let entered, finish, calls = 0;
  const pending = new Promise(resolve => { entered = resolve; });
  const bridge = createComputerUseBridge({ manager:{status:()=>({})},
    resolveCaller: () => { entered(); return new Promise(resolve => { finish = resolve; }); },
    browserTool: () => { calls++; } });
  t.after(() => bridge.close()); await bridge.ready;
  const previous = process.env.PRIME_STUDIO_COMPUTER_USE_CONFIG;
  process.env.PRIME_STUDIO_COMPUTER_USE_CONFIG = JSON.stringify(bridge.config);
  t.after(() => { if (previous === undefined) delete process.env.PRIME_STUDIO_COMPUTER_USE_CONFIG;
    else process.env.PRIME_STUDIO_COMPUTER_USE_CONFIG = previous; });
  const tools = new Map(), controller = new AbortController();
  (await import('../runtime/studio-browser-extension.mjs')).default({registerTool:t=>tools.set(t.name,t)});
  const tool = tools.get('browser_screenshot'); assert.equal(tool.executionMode, 'parallel');
  const result = tool.execute('t',{},controller.signal,undefined,{cwd:'.',sessionManager:{getSessionId:()=>'sid',getSessionFile:()=>''}});
  await pending; controller.abort(); await assert.rejects(result);
  // Wait for the bridge to see the disconnect before allowing identity lookup to finish.
  await new Promise(resolve => setTimeout(resolve, 25)); finish(caller);
  await new Promise(resolve => setImmediate(resolve)); assert.equal(calls,0);
});

test('browser pane HTTP route translates the typed failure before JSON drops its name', async t => {
  const run = { id: 'run', sessionId: 'sid', status: 'running', cwd: '.' };
  const browser = createStudioBrowser({ store: {}, runs: new Map([[run.id,run]]), connectNative: fakeBrowserPipe().connectNative });
  t.after(() => browser.close());
  for (const language of ['en','fr']) for (const [error,key] of [...nativeFailures,[AbortSignal.abort().reason,cancelled]]) {
    browser.manager.open = async () => { throw error; };
    await assert.rejects(browser.http({ path: '/api/browser/navigate', method: 'POST',
      req: { headers: { cookie: `prime_studio_language=${language}` } }, readBody: () => ({ sessionId: 'sid', url: 'about:blank' }) }),
      { message: formatMessage(key, {}, language), status: key === timeout ? 504 : 409 });
  }
});
