import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import { missingComponentKey } from '../public/desktop-update-state.js';
import { part } from './helpers.mjs';

const app = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
const source = part(app, 'function componentsBanner(result)', 'async function api(');
const ready = {
  ready: true,
  appVersion: '6.0.0',
  server: { running: true, version: '6.0.0', canRestart: true },
};
async function bannerFor(result, { global = true, desktop = true, readOnly = false } = {}) {
  const nodes = { 'update-banner': { hidden: true }, 'update-banner-text': {}, 'global-banner': { hidden: global } };
  let probes = 0;
  const context = vm.createContext({
    $: (id) => nodes[id],
    state: { readOnly },
    bindText: (node, text) => (node.text = text()),
    tr: (key, params) => (params ? `${key} ${params.version} ${params.active}` : key),
    isDesktopApp: () => desktop,
    missingComponentKey,
    readComponentsStatus: async () => {
      probes++;
      if (result instanceof Error) throw result;
      return result;
    },
  });
  vm.runInContext(source, context);
  await vm.runInContext('checkComponentsUpdateBanner()', context);
  return { text: nodes['update-banner'].hidden ? null : nodes['update-banner-text'].text, probes };
}

test('nothing to say about a current server, or about a check that failed', async () => {
  for (const result of [ready, { failure: { error: 'preparation_failed' } }, null, new Error('update_busy')])
    assert.equal((await bannerFor(result)).text, null);
  const unreadable = { ...ready, needsRestart: true, server: { managed: false, error: 'server_status_failed' } };
  assert.equal((await bannerFor(unreadable)).text, null);
});

test('an older server: both versions, or why Studio cannot restart it', async () => {
  const old = { ...ready, serverUpdatePending: true, server: { ...ready.server, version: '5.1.0' } };
  assert.equal((await bannerFor(old)).text, 'updates.banner_studio_restart 6.0.0 5.1.0');
  assert.equal(
    (await bannerFor({ ...old, server: { ...old.server, canRestart: false } })).text,
    'updates.banner_unverified',
  );
  const stopped = { ...ready, needsStart: true, server: { running: false } };
  assert.equal((await bannerFor(stopped)).text, 'updates.banner_server_start');
});

test('something to install is explained first', async () => {
  const bash = { ...ready, ready: false, reason: 'bash_missing', serverUpdatePending: true };
  assert.equal((await bannerFor(bash)).text, 'components.error_bash');
});

test('only the Windows application asks, and never over another message', async () => {
  const old = { ...ready, serverUpdatePending: true, server: { ...ready.server, version: '5.1.0' } };
  for (const options of [{ desktop: false }, { readOnly: true }, { global: false }])
    assert.deepEqual(await bannerFor(old, options), { text: null, probes: 0 });
});
