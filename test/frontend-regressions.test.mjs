import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { part } from './helpers.mjs';
import { formatMessage } from '../public/i18n-core.js';
import { formatFileStat } from '../public/files-workspace.js';
import { createSyncSettings, subscribeSync, setSyncSnapshot } from '../public/sync-settings.js';

const source = (name) => readFileSync(new URL(`../public/${name}.js`, import.meta.url), 'utf8');

test('token wizard checks the same UTC instant at Next and submit', () => {
  const api = source('api-settings');
  const nameInput = { value: 'test' },
    expiryInput = { value: '2030-01-01' },
    all = { checked: false };
  const controls = {
    'public-api-name': nameInput,
    'public-api-expiry': expiryInput,
    'public-api-all-projects': all,
  };
  const now = Date.parse('2030-01-01T12:00:00Z');
  const context = {
    next: {},
    formError: {},
    nameInput,
    expiryInput,
    $: (id) => controls[id],
    OPTIONAL_SCOPES: [],
    CSS: { escape: String },
    scopedId: String,
    content: { querySelectorAll: () => [] },
    tr: String,
    Date: class extends Date {
      static now() {
        return now;
      }
    },
    step: () => {
      context.advanced = true;
    },
    advanced: false,
  };
  runInNewContext(
    part(api, 'function readForm(', 'async function createToken(') +
      part(api, 'next.onclick =', 'form.onsubmit ='),
    context,
  );
  context.next.onclick();
  assert.equal(context.advanced, true);
  assert.equal(context.readForm().error, 'api.form_projects_required');
  all.checked = true;
  assert.equal(context.readForm().expiresAt, '2030-01-01T23:59:59.000Z');
  context.advanced = false;
  context.Date.now = () => Date.parse('2030-01-01T23:59:59Z');
  context.next.onclick();
  assert.equal(context.advanced, false);
  assert.equal(context.formError.textContent, 'api.form_expiry_invalid');
});

test('roadmap export preserves JSON errors and reports status for a non-JSON body', async () => {
  const code = part(source('roadmap'), 'async function exportDocument()', 'function form(spec)');
  for (const [body, expected] of [
    ['{"error":"Denied"}', 'Denied'],
    ['<html>Unavailable</html>', 'Error 503'],
    ['', 'Error 503'],
  ]) {
    const context = {
      cwd: '',
      query: String,
      fetch: async () => new Response(body, { status: 503 }),
      i18nT: (key, params) => formatMessage(key, params, 'en'),
      failureMessage: (e) => e.message,
      renderStatus() {},
      error: '',
    };
    await runInNewContext(code + 'exportDocument()', context);
    assert.equal(context.error, expected);
  }
});

function syncPanel(t) {
  const controls = new Map();
  const getElement = (id) => {
    if (['sync-roadmap-conflicts', 'sync-projects', 'sync-devices-list'].includes(id)) return null;
    if (!controls.has(id))
      controls.set(id, {
        nodeType: 3,
        dataset: {},
        setAttribute() {},
        querySelectorAll: () => [],
        querySelector: () => ({ nodeType: 3 }),
      });
    return controls.get(id);
  };
  // Keep the shared monitor idle, then allow user actions.
  const context = { readOnly: true };
  const request = Promise.withResolvers();
  const api = t.mock.fn(() => request.promise);
  const panel = createSyncSettings({ api, getContext: () => context, getElement });
  t.after(panel.dispose);
  context.readOnly = false;
  const pending = panel.refresh();
  return { panel, api, getElement, pending, request };
}

test('sync ignores a second refresh while a request is pending', (t) => {
  const { panel, api } = syncPanel(t);
  panel.refresh();
  assert.equal(api.mock.callCount(), 1);
});

test('busy sync panel consumes a shared snapshot without broadcasting it again', async (t) => {
  let deliveries = 0;
  t.after(
    subscribeSync(() => {
      if (++deliveries > 1) panel.dispose(); // Stop a recursive broadcast on regression.
    }),
  );
  const { panel, getElement, request, pending } = syncPanel(t);
  setSyncSnapshot({ configured: true, running: true });
  assert.equal(deliveries, 1);
  assert.equal(getElement('sync-status').dataset.state, 'running');
  assert.equal(getElement('sync-refresh').disabled, true);
  request.reject(new Error('offline'));
  await pending;
  assert.equal(getElement('sync-refresh').disabled, false);
  assert.equal(getElement('sync-run').disabled, true);
});

test('sync can run once the shared monitor reports completion after a refresh', async (t) => {
  const { getElement, request, pending, api } = syncPanel(t);
  globalThis.document = { activeElement: null };
  t.after(() => delete globalThis.document);
  request.resolve({ configured: true, running: true });
  await pending;
  const run = getElement('sync-run');
  assert.equal(getElement('sync-form').hidden, false);
  assert.equal(run.disabled, true);
  run.onclick();
  assert.equal(api.mock.callCount(), 1);
  setSyncSnapshot({ configured: true, running: false });
  assert.equal(run.disabled, false);
  run.onclick();
  run.onclick();
  assert.deepEqual(
    api.mock.calls.map((call) => call.arguments[0]),
    ['/api/sync', '/api/sync/run'],
  );
});

test('command filter labels use the current language, not the initial one', () => {
  const filterButtons = new Map();
  // Actual FR and EN strings currently coincide for all three specific filters.
  let language = 'fr';
  runInNewContext(part(source('commands'), 'folderScope.onchange =', 'filters.append(refresh)'), {
    folderScope: {},
    filters: { append() {} },
    filterButtons,
    node: (_tag, _cls, label) => ({ label }),
    tr: (key) => `${language}:${key}`,
  });
  language = 'en';
  assert.deepEqual(
    [...filterButtons.values()].map((b) => b.label()),
    ['en:common.all', 'en:commands.skills', 'en:commands.prompts', 'en:commands.terminal'],
  );
});

test('inspector binary file stat is translated in both languages', () => {
  let language = 'fr';
  const stats = {};
  runInNewContext(
    part(source('inspector'), "const stats = node('span', 'files-line-stats');", 'button.append(stats)'),
    {
      entry: { binary: true },
      node: () => stats,
      formatFileStat,
      tr: (key) => formatMessage(key, {}, language),
      bindText: (element, label) => {
        Object.defineProperty(element, 'textContent', { get: label });
      },
    },
  );
  assert.equal(stats.textContent, 'binaire');
  language = 'en';
  assert.equal(stats.textContent, 'binary');
});
