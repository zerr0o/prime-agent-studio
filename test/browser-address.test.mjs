import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeBrowserAddress as address } from '../public/browser-address.js';
import { createBrowserManager } from '../lib/browser.mjs';
import { fakeBrowserPipe } from './helpers.mjs';

test('address entry supplies a protocol without changing an explicit URL', () => {
  for (const [raw, href] of [
    [' google.com ', 'https://google.com/'], ['bücher.example/a?b#c', 'https://xn--bcher-kva.example/a?b#c'],
    ['localhost', 'http://localhost/'], ['127.0.0.1/x', 'http://127.0.0.1/x'], ['[::1]', 'http://[::1]/'],
    ['test.local', 'http://test.local/'], ['a.localhost', 'http://a.localhost/'], ['server:443/p', 'http://server:443/p'],
    ['host.example:8080', 'http://host.example:8080/'], ['https://localhost:3000', 'https://localhost:3000/'],
    [' HTTP://Example.com ', 'http://example.com/'], ['about:blank', 'about:blank'],
  ]) assert.equal(address(raw), href, raw);
  for (const ip of ['10.0.1.1', '172.16.0.1', '172.31.255.255', '192.168.8.2']) assert.equal(address(ip), `http://${ip}/`);
  for (const ip of ['11.0.1.1', '172.15.0.1', '172.32.0.1', '192.169.8.2']) assert.equal(address(ip), `https://${ip}/`);
});

test('invalid address text is not a search, a path or a credentials shortcut', () => {
  for (const raw of [null, '', '  ', 'words here', 'localhost x', 'fruit', '42', '/path', '//intranet',
    'my..example', '999.0.0.1', 'h.example:65536', 'login:pass@host.test', 'file:///path', 'javascript:1', 'data:text/plain,x', 'about:srcdoc']) {
    assert.equal(address(raw), '', String(raw));
  }
});

test('agent open and tab-new use the address bar rules before navigation', async () => {
  const pipe = fakeBrowserPipe(), manager = createBrowserManager({connectNative: pipe.connectNative});
  try {
    await manager.mount('s', pipe.offerMount('s'));
    await manager.open('s', '.', ' example.org ');
    await manager.tabNew('s', '.', 'host.local:8080');
    assert.deepEqual(manager.state('s').tabs.map(tab => tab.url), ['https://example.org/', 'http://host.local:8080/']);
  } finally { await manager.shutdown(); }
});
