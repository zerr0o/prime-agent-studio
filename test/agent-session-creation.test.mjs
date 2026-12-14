import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { messages } from '../public/translations.js';

// Isolated proof for the global "conversations created by the agent" policy
// (studio preference `agentSessionCreation`, values allow/ask/deny). No
// Studio, no browser, no network: a minimal DOM stub backs the settings row.

function makeElement(tag = 'div') {
  return {
    tag,
    nodeType: 1,
    childNodes: [],
    dataset: {},
    attributes: {},
    hidden: false,
    disabled: false,
    checked: false,
    value: '',
    textContent: '',
    onchange: null,
    setAttribute(key, value) {
      this.attributes[String(key)] = String(value);
    },
    getAttribute(key) {
      return Object.hasOwn(this.attributes, key) ? this.attributes[key] : null;
    },
    append(...nodes) {
      for (const node of nodes) {
        this.childNodes.push(node);
        if (node && typeof node === 'object') node.parentNode = this;
      }
      return this;
    },
    replaceChildren(...nodes) {
      this.childNodes = [];
      return this.append(...nodes);
    },
    get firstChild() {
      return this.childNodes[0];
    },
    get isConnected() {
      return false;
    },
  };
}

globalThis.window = globalThis;
globalThis.addEventListener = () => {};
globalThis.removeEventListener = () => {};
globalThis.document = {
  nodeType: 9,
  documentElement: { lang: '' },
  createElement: (tag) => makeElement(tag),
  createTextNode: (text) => ({ nodeType: 3, data: String(text), parentNode: null }),
  getElementById: () => null,
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener: () => {},
  removeEventListener: () => {},
  createTreeWalker: () => ({ nextNode: () => null }),
};
globalThis.NodeFilter = { SHOW_ALL: 4294967295 };
globalThis.MutationObserver = class {
  observe() {}
  disconnect() {}
};

const { createInteractionSettings, normalizeAgentSessionCreation, AGENT_SESSION_CREATION_MODES } =
  await import('../public/interaction-settings.js');

function scope() {
  const nodes = new Map();
  const getElement = (id) => {
    if (!nodes.has(id)) nodes.set(id, makeElement(id === 'agent-session-creation' ? 'select' : 'div'));
    return nodes.get(id);
  };
  return {
    getElement,
    select: () => getElement('agent-session-creation'),
    errorNode: () => getElement('agent-session-creation-error'),
    questions: () => getElement('default-allow-questions'),
  };
}

// The module keeps one shared revision watermark for every instance, so each
// fixture reads with a newer revision than the previous test.
let revisionSeed = 1000;
const nextRevision = () => (revisionSeed += 10);

function mount({ prefs = {}, fail = false, readOnly = false } = {}) {
  const dom = scope();
  const calls = [];
  const state = {
    allowQuestionsByDefault: true,
    agentSessionCreation: 'allow',
    revision: nextRevision(),
    ...prefs,
  };
  const api = async (path, options = {}) => {
    calls.push({ path, method: options.method || 'GET', body: options.body });
    if (options.method === 'PATCH') {
      if (fail) throw new Error('offline');
      Object.assign(state, options.body);
      state.revision += 1;
    }
    return { ...state };
  };
  const ui = createInteractionSettings({
    api,
    getContext: () => ({ readOnly, remote: false }),
    onStudioPreferences: () => {},
    getElement: dom.getElement,
    isPrimary: false,
  });
  return { dom, calls, state, ui };
}

test('the agent session policy normalizes to allow for missing or unknown values', () => {
  assert.deepEqual(AGENT_SESSION_CREATION_MODES, ['allow', 'ask', 'deny']);
  assert.equal(normalizeAgentSessionCreation(undefined), 'allow');
  assert.equal(normalizeAgentSessionCreation(null), 'allow');
  assert.equal(normalizeAgentSessionCreation(''), 'allow');
  assert.equal(normalizeAgentSessionCreation('Deny'), 'allow');
  assert.equal(normalizeAgentSessionCreation(true), 'allow');
  assert.equal(normalizeAgentSessionCreation('allow'), 'allow');
  assert.equal(normalizeAgentSessionCreation('ask'), 'ask');
  assert.equal(normalizeAgentSessionCreation('deny'), 'deny');
});

test('the stored policy loads from the preferences read and enables the select', async () => {
  const { dom, calls, ui } = mount({ prefs: { agentSessionCreation: 'deny' } });
  assert.equal(dom.select().value, 'allow');
  await ui.refreshDefault();
  assert.equal(dom.select().value, 'deny');
  assert.equal(dom.select().disabled, false);
  assert.equal(dom.errorNode().hidden, true);
  assert.deepEqual(
    calls.map((call) => [call.path, call.method]),
    [['/api/studio-preferences', 'GET']],
  );
  ui.dispose();
});

test('a legacy or unknown stored value falls back to allow in the select', async () => {
  const { dom, ui } = mount({ prefs: { agentSessionCreation: 'maybe' } });
  await ui.refreshDefault();
  assert.equal(dom.select().value, 'allow');
  ui.dispose();
});

test('choosing a mode patches only that field and keeps the confirmed value', async () => {
  const { dom, calls, state, ui } = mount();
  await ui.refreshDefault();
  dom.select().value = 'ask';
  await dom.select().onchange();
  assert.deepEqual(calls.at(-1), {
    path: '/api/studio-preferences',
    method: 'PATCH',
    body: { agentSessionCreation: 'ask' },
  });
  assert.equal(state.agentSessionCreation, 'ask');
  assert.equal(state.allowQuestionsByDefault, true);
  assert.equal(dom.select().value, 'ask');
  assert.equal(dom.select().disabled, false);
  assert.equal(dom.errorNode().hidden, true);
  ui.dispose();
});

test('re-selecting the confirmed mode sends nothing', async () => {
  const { dom, calls, ui } = mount({ prefs: { agentSessionCreation: 'deny' } });
  await ui.refreshDefault();
  dom.select().value = 'deny';
  await dom.select().onchange();
  assert.equal(calls.filter((call) => call.method === 'PATCH').length, 0);
  ui.dispose();
});

test('a failed save restores the previous mode and shows the error', async () => {
  const { dom, ui } = mount({ prefs: { agentSessionCreation: 'ask' }, fail: true });
  await ui.refreshDefault();
  dom.select().value = 'deny';
  await dom.select().onchange();
  assert.equal(dom.select().value, 'ask');
  assert.equal(dom.select().disabled, false);
  assert.equal(dom.errorNode().hidden, false);
  ui.dispose();
});

test('a read-only viewer never writes the policy and keeps the select disabled', async () => {
  const { dom, calls, ui } = mount({ readOnly: true });
  await ui.refreshDefault();
  assert.equal(dom.select().disabled, true);
  dom.select().value = 'deny';
  await dom.select().onchange();
  assert.equal(calls.filter((call) => call.method === 'PATCH').length, 0);
  assert.equal(dom.select().value, 'deny');
  ui.dispose();
});

test('a late read with an older revision never rolls back the confirmed mode', async () => {
  const dom = scope();
  const base = nextRevision();
  const state = { allowQuestionsByDefault: true, agentSessionCreation: 'allow', revision: base + 5 };
  let stale = false;
  const api = async (path, options = {}) => {
    if (options.method === 'PATCH') {
      Object.assign(state, options.body);
      state.revision += 1;
      return { ...state };
    }
    return stale
      ? { allowQuestionsByDefault: true, agentSessionCreation: 'allow', revision: base + 4 }
      : { ...state };
  };
  const ui = createInteractionSettings({
    api,
    getContext: () => ({ readOnly: false, remote: false }),
    onStudioPreferences: () => {},
    getElement: dom.getElement,
    isPrimary: false,
  });
  await ui.refreshDefault();
  dom.select().value = 'deny';
  await dom.select().onchange();
  assert.equal(dom.select().value, 'deny');
  stale = true;
  await ui.refreshDefault();
  assert.equal(dom.select().value, 'deny');
  ui.dispose();
});

test('the settings row exposes the three modes and translated labels', async () => {
  const markup = await readFile('index.html', 'utf8');
  const row = markup.slice(markup.indexOf('<select id="agent-session-creation"'));
  assert.ok(markup.includes('for="agent-session-creation" data-i18n="agentSessions.label"'));
  assert.ok(markup.includes('id="agent-session-creation-error"'));
  for (const mode of AGENT_SESSION_CREATION_MODES)
    assert.ok(row.includes(`value="${mode}" data-i18n="agentSessions.${mode}"`), mode);
  for (const key of [
    'agentSessions.label',
    'agentSessions.note',
    'agentSessions.allow',
    'agentSessions.ask',
    'agentSessions.deny',
  ])
    for (const language of ['fr', 'en']) assert.ok(messages[key]?.[language]?.trim(), `${key}.${language}`);
});
