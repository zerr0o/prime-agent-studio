import assert from 'node:assert/strict';
import test from 'node:test';
import { createDocking } from '../public/docking.js';
import { createDefaultLayout, groupsOf } from '../public/docking-layout.js';

// Exercise the real startup and settings handlers without mounting the workspace.
function start(layout = null, presets = null) {
  const nodes = [];
  function element() {
    const node = {
      childNodes: [],
      classList: { toggle() {}, remove() {} },
      addEventListener() {},
      append() {},
      remove() {},
      replaceChildren(...children) {
        this.childNodes = children;
      },
      setAttribute() {},
      getAttribute() {},
    };
    nodes.push(node);
    return node;
  }
  globalThis.document = {
    body: element(),
    createElement: element,
    createComment: element,
    createTextNode: element,
    querySelector: element,
    getElementById: element,
    addEventListener() {},
  };
  globalThis.window = { addEventListener() {} };
  globalThis.matchMedia = () => ({ matches: false, addEventListener() {} });
  globalThis.ResizeObserver = class {
    observe() {}
  };
  globalThis.Option = class {
    constructor(text, value) {
      this.value = value;
    }
  };
  const panels = Object.fromEntries(
    groupsOf(createDefaultLayout()).flatMap((g) => g.panels.map((id) => [id, element()])),
  );
  const storage = { 'docking.layout': layout, 'docking.presets': presets };
  const before = JSON.stringify(storage);
  const writes = [],
    errors = [];
  const dock = createDocking({
    panels,
    read: (key) => storage[key],
    write: (key, value) => writes.push([key, value]),
    toast: (message, error) => errors.push(error),
  });
  assert.equal(JSON.stringify(storage), before);
  assert.deepEqual(writes, []);
  const byId = (id) => nodes.find((node) => node.id === 'docking-' + id);
  return { layout: dock.getLayout(), toggle: byId('toggle'), byId, writes, errors };
}

const old = (version) => ({
  version,
  root: { kind: 'group', id: 'old', panels: ['conversation'], active: 'conversation' },
});

for (const version of [1, 2, 3]) {
  test(`V${version} falls back silently and writes V4 only on change`, () => {
    const fresh = start();
    assert.deepEqual(fresh.layout, createDefaultLayout());
    assert.equal(fresh.toggle.checked, true);
    for (const enabled of [true, false]) {
      const state = start({ ...old(version), enabled });
      assert.deepEqual(state.layout, fresh.layout);
      assert.equal(state.toggle.checked, enabled);
      assert.deepEqual(state.errors, []);
      state.toggle.checked = !enabled;
      state.toggle.onchange();
      assert.deepEqual(state.writes, [['docking.layout', { ...fresh.layout, enabled: !enabled }]]);
    }
  });
}

test('corrupt, unknown and mode-only records retain their recovery toast and mode', () => {
  for (const stored of [
    { version: 4, root: {} },
    { ...createDefaultLayout(), version: 5 },
    { enabled: false },
  ]) {
    const state = start(stored);
    assert.deepEqual(state.layout, createDefaultLayout());
    assert.equal(state.toggle.checked, stored.enabled !== false);
    assert.deepEqual(state.errors, [true]);
  }
});

test('preset load skips only retired layouts and removes them on the next save', () => {
  const first = { name: 'Z', layout: createDefaultLayout() };
  const last = { name: 'A', layout: createDefaultLayout() };
  const retired = [1, 2, 3].map((version) => ({ name: `Old ${version}`, layout: old(version) }));
  for (const [items, kept] of [
    [
      [first, retired[1], last],
      [first, last],
    ],
    [retired, []],
    [
      [first, last],
      [first, last],
    ],
  ]) {
    const { byId, errors, writes } = start(null, { version: 1, items });
    assert.deepEqual(errors, []);
    assert.deepEqual(
      byId('preset-choice').childNodes.map((option) => option.value),
      ['', ...kept.map((item) => item.name)],
    );
    byId('preset-name').value = 'New';
    byId('save-layout').onclick();
    assert.equal(writes.length, 1);
    const [[key, saved]] = writes;
    assert.equal(key, 'docking.presets');
    assert.equal(JSON.stringify(saved.items.slice(0, -1)), JSON.stringify(kept));
    assert.equal(saved.items.at(-1).name, 'New');
  }
});
