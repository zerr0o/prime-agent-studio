// The browser of a server, where it differs from the one of the Windows application.
// In a real Chromium: scripts/test-server-browser-ui.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { duplexPair } from 'node:stream';
import { setImmediate } from 'node:timers/promises';
import { createChromium } from '../lib/browser-chromium.mjs';
import { createBrowserManager } from '../lib/browser.mjs';
import { fakeBrowserPipe } from './helpers.mjs';

test('nothing that a browser says can stop Studio', async () => {
  const [studio, browser] = duplexPair();
  browser.once('data', () => browser.write('{"method":"Target.attachedToTarget"}\0'));
  const link = { watch: (changed) => changed(true), open: () => studio, close() {}, forget() {} };
  const native = createChromium({ link, downloads: '', memory: '' }).connectNative(() => {});
  const opened = native.call('open', 'a'.repeat(32), 1, { sid: 'one', projectKey: 'project', proxyPort: 1 });
  await assert.rejects(opened, { nativeCode: 'stale' });
  assert.ok(studio.destroyed, 'this browser is left');
});

test('a page that closes under a click leaves nothing waiting', async () => {
  const [studio, browser] = duplexPair();
  const tell = (message) => browser.write(`${JSON.stringify(message)}\0`);
  browser.setEncoding('utf8').on('data', (texts) => {
    for (const { id, method } of texts.split('\0').filter(Boolean).map((text) => JSON.parse(text))) {
      if (method === 'Input.dispatchMouseEvent') return tell({ method: 'Target.detachedFromTarget', params: { sessionId: 'page' } });
      if (method === 'Target.createTarget')
        tell({ method: 'Target.attachedToTarget', params: { sessionId: 'page', targetInfo: { targetId: 'one' } } });
      tell({ id, result: { targetId: 'one' } });
    }
  });
  const link = { watch: (changed) => changed(true), open: () => studio, close() {}, forget() {} };
  const native = createChromium({ link, downloads: '', memory: '' }).connectNative(() => {});
  const tab = 'a'.repeat(32);
  await native.call('open', tab, 1, { sid: 'one', projectKey: 'project', proxyPort: 1 });
  const click = native.call('cdp', tab, 1, { method: 'Input.dispatchMouseEvent' });
  await assert.rejects(click, { nativeCode: 'stale' });
});

test('a page that nobody uses leaves the memory of a server, and can be opened again', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: Date.now() });
  const pipe = fakeBrowserPipe();
  const manager = createBrowserManager({
    connectNative: (heard) => Object.assign(pipe.connectNative(heard), { offscreen: true }),
  });
  t.after(() => manager.shutdown());
  await manager.open('one', '.', 'https://example.com/');
  t.mock.timers.tick(59 * 60000);
  await manager.snapshot('one');
  t.mock.timers.tick(59 * 60000);
  assert.equal(manager.list('one').tabs[0].evicted, undefined, 'used less than an hour ago');
  t.mock.timers.tick(2 * 60000);
  await setImmediate();
  const [{ evicted, evictionReason, url }] = manager.list('one').tabs;
  assert.deepEqual([evicted, evictionReason, url], [true, 'memory', 'https://example.com/']);
  await assert.rejects(manager.snapshot('one'), /Reopen it/);
});
