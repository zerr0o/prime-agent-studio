import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_PRESETS,
  MAX_PRESET_NAME,
  validatePresets,
  createPresetLayout,
  presetConversationCount,
  presetToolNeeds,
  applyPresetLayout,
  sameArrangement,
} from '../public/docking-presets.js';
import {
  activatePanel,
  createDefaultLayout,
  groupsOf,
  movePanel,
  resizeSplit,
  validateLayout,
} from '../public/docking-layout.js';

const openPanels = (doc) => groupsOf(doc).flatMap((g) => g.panels);
const payloadOf = (doc) => JSON.stringify(doc);

test('validatePresets accepts an empty doc and freezes it', () => {
  const clean = validatePresets({ version: 1, items: [] });
  assert.deepEqual(clean, { version: 1, items: [] });
  assert.ok(Object.isFrozen(clean) && Object.isFrozen(clean.items), 'frozen');
});

test('validatePresets normalizes entries: trims names, canonicalizes v4 layouts', () => {
  const clean = validatePresets({
    version: 1,
    items: [
      {
        name: '  Review  ',
        layout: {
          version: 4,
          title: 'strip me',
          root: { kind: 'group', id: 'r', panels: ['conversation'], active: 'conversation' },
        },
      },
    ],
  });
  assert.equal(clean.version, 1);
  assert.equal(clean.items.length, 1);
  assert.equal(clean.items[0].name, 'Review', 'trimmed, display case preserved');
  assert.equal(clean.items[0].layout.version, 4, 'layout remains v4');
  assert.ok(!('title' in clean.items[0].layout), 'layout extras stripped');
  assert.deepEqual(validatePresets(clean), clean, 'revalidates identically');
});

test('validatePresets rejects malformed docs and bounds', () => {
  assert.equal(validatePresets(null), null);
  assert.equal(validatePresets(42), null);
  assert.equal(validatePresets({ version: 2, items: [] }), null, 'bad version rejects');
  assert.equal(validatePresets({ version: 1 }), null, 'missing items');
  assert.equal(validatePresets({ version: 1, items: 'x' }), null, 'items not array');
  const many = [];
  for (let i = 0; i <= MAX_PRESETS; i += 1) {
    many.push({
      name: `layout-${i}`,
      layout: createDefaultLayout(),
    });
  }
  assert.equal(many.length, MAX_PRESETS + 1);
  assert.equal(validatePresets({ version: 1, items: many }), null, 'over the preset cap');
  const twenty = many.slice(0, MAX_PRESETS);
  assert.ok(validatePresets({ version: 1, items: twenty }), 'exactly the cap validates');
});

test('validatePresets rejects bad names and case-insensitive duplicates', () => {
  const layout = createDefaultLayout();
  const bad = ['', '   ', 'x'.repeat(MAX_PRESET_NAME + 1), 42, null];
  for (const name of bad) {
    assert.equal(
      validatePresets({ version: 1, items: [{ name, layout }] }),
      null,
      `name ${String(name).slice(0, 8)}`,
    );
  }
  assert.equal(
    validatePresets({
      version: 1,
      items: [
        { name: 'Review', layout },
        { name: '  review ', layout },
      ],
    }),
    null,
    'duplicate names fold case and trim',
  );
  assert.equal(
    validatePresets({
      version: 1,
      items: [
        { name: 'Review', layout },
        { name: 'REVIEW', layout },
      ],
    }),
    null,
    'duplicate names fold case',
  );
});

test('validatePresets rejects smuggled session/draft/run payload and dangerous keys', () => {
  const layout = createDefaultLayout();
  const smuggled = [
    { name: 'a', layout, sessionId: 'abc' },
    { name: 'a', layout, session: 'abc' },
    { name: 'a', layout, draft: 'hello' },
    { name: 'a', layout, drafts: {} },
    { name: 'a', layout, runId: 'x' },
    { name: 'a', layout, messages: [] },
    { name: 'a', layout, content: 'x' },
  ];
  for (const entry of smuggled) {
    assert.equal(validatePresets({ version: 1, items: [entry] }), null, `key ${Object.keys(entry).pop()}`);
  }
  const proto = JSON.parse('{"name":"a","layout":null,"__proto__":{"polluted":true}}');
  proto.layout = createDefaultLayout();
  assert.equal(validatePresets({ version: 1, items: [proto] }), null, '__proto__ rejected');
  assert.equal({}.polluted, undefined, 'no prototype pollution');
  assert.equal(
    validatePresets({ version: 1, items: [{ name: 'a', layout: { version: 9, root: {} } }] }),
    null,
    'invalid layout rejected',
  );
});

test('stored presets carry no session/draft/run metadata', () => {
  const live = validateLayout({
    version: 4,
    root: {
      kind: 'split',
      id: 'main',
      dir: 'row',
      ratio: 0.5,
      first: { kind: 'group', id: 'a', panels: ['conv:live-9'], active: 'conv:live-9' },
      second: { kind: 'group', id: 'b', panels: ['roadmap'], active: 'roadmap' },
    },
  });
  const clean = validatePresets({ version: 1, items: [{ name: 'Solo', layout: createPresetLayout(live) }] });
  const payload = payloadOf(clean);
  for (const leak of ['live-9', 'sessionId', 'draft', 'runId', 'messages']) {
    assert.ok(!payload.includes(leak), `no leak of ${leak}`);
  }
  assert.ok(payload.includes('conv:slot') || payload.includes('"conversation"'), 'anonymous slots stored');
});

test('validatePresets anonymizes live conv refs and strips layout extras', () => {
  const live = {
    version: 4,
    title: 'strip me',
    root: {
      kind: 'split',
      id: 'main',
      dir: 'row',
      ratio: 0.5,
      note: 'strip me too',
      first: {
        kind: 'group',
        id: 'a',
        panels: ['conv:actualSessionRef'],
        active: 'conv:actualSessionRef',
        x: 1,
      },
      second: { kind: 'group', id: 'b', panels: ['roadmap'], active: 'roadmap' },
    },
  };
  const clean = validatePresets({ version: 1, items: [{ name: 'Imported', layout: live }] });
  assert.ok(clean, 'imported layout accepted');
  const stored = clean.items[0].layout;
  assert.equal(stored.version, 4, 'normalized to v4');
  assert.deepEqual(
    groupsOf(stored).flatMap((g) => g.panels),
    ['conversation', 'roadmap'],
  );
  assert.ok(!payloadOf(clean).includes('actualSessionRef'), 'live ref anonymized away');
  assert.ok(!('title' in clean.items[0].layout) && !('title' in stored), 'doc extras stripped');
  assert.ok(!('note' in stored.root) && !('x' in stored.root.first), 'node extras stripped');
  assert.deepEqual(validatePresets(clean), clean, 'stored form is a fixed point');
});

test('createPresetLayout anonymizes in position order', () => {
  const anon = createPresetLayout(createDefaultLayout());
  assert.deepEqual(openPanels(anon).sort(), ['agents', 'browser', 'conversation', 'files', 'roadmap', 'session']);
  const live = validateLayout({
    version: 4,
    root: {
      kind: 'split',
      id: 'main',
      dir: 'row',
      ratio: 0.5,
      first: { kind: 'group', id: 'a', panels: ['conv:zzz', 'roadmap'], active: 'conv:zzz' },
      second: { kind: 'group', id: 'b', panels: ['conv:aaa', 'session'], active: 'conv:aaa' },
    },
  });
  const preset = createPresetLayout(live);
  // Position order: conv:zzz (first group) then conv:aaa.
  assert.deepEqual(openPanels(preset), ['conversation', 'roadmap', 'conv:slot-1', 'session']);
  assert.equal(preset.version, 4);
  assert.ok(Object.isFrozen(preset), 'frozen');
  assert.equal(createPresetLayout(null), null, 'invalid input');
  assert.equal(createPresetLayout({ version: 9, root: {} }), null, 'unknown version');
});

test('presetConversationCount counts slots, 0 when none or invalid', () => {
  assert.equal(presetConversationCount(createDefaultLayout()), 1);
  const preset = createPresetLayout(
    validateLayout({
      version: 4,
      root: {
        kind: 'split',
        id: 'main',
        dir: 'row',
        ratio: 0.5,
        first: { kind: 'group', id: 'a', panels: ['conversation', 'conv:slot-1'], active: 'conversation' },
        second: { kind: 'group', id: 'b', panels: ['roadmap'], active: 'roadmap' },
      },
    }),
  );
  assert.equal(presetConversationCount(preset), 2);
  const bare = validateLayout({
    version: 4,
    root: { kind: 'group', id: 'r', panels: ['roadmap'], active: 'roadmap' },
  });
  assert.equal(presetConversationCount(bare), 0);
  assert.equal(presetConversationCount(null), 0, 'invalid input');
  assert.equal(presetConversationCount({ version: 9 }), 0, 'unknown version');
});

test('applyPresetLayout binds matching ids in position order', () => {
  const preset = createPresetLayout(
    validateLayout({
      version: 4,
      root: {
        kind: 'split',
        id: 'main',
        dir: 'row',
        ratio: 0.5,
        first: { kind: 'group', id: 'a', panels: ['conv:x', 'roadmap'], active: 'conv:x' },
        second: { kind: 'group', id: 'b', panels: ['conv:y'], active: 'conv:y' },
      },
    }),
  );
  const bound = applyPresetLayout(preset, ['conv:live-1', 'conv:live-2']);
  assert.ok(bound, 'matching ids bind');
  assert.deepEqual(openPanels(bound), ['conv:live-1', 'roadmap', 'conv:live-2']);
  assert.equal(bound.version, 4);
  assert.ok(Object.isFrozen(bound), 'frozen');
});

test('applyPresetLayout ignores spare ids and rejects deficits or bad ids', () => {
  const preset = createPresetLayout(createDefaultLayout());
  const spare = applyPresetLayout(preset, ['conv:a', 'conv:b', 'conv:c']);
  assert.ok(spare, 'spare ids ignored');
  assert.ok(openPanels(spare).includes('conv:a'), 'first id binds the single slot');
  assert.ok(!payloadOf(spare).includes('conv:b'), 'unused ids stripped');
  assert.equal(applyPresetLayout(preset, []), null, 'deficit rejected');
  assert.equal(applyPresetLayout(preset, ['agents']), null, 'non-conversation id rejected');
  assert.equal(applyPresetLayout(preset, 'conv:a'), null, 'non-array rejected');
  const two = createPresetLayout(
    validateLayout({
      version: 4,
      root: { kind: 'group', id: 'r', panels: ['conversation', 'conv:slot-1'], active: 'conversation' },
    }),
  );
  assert.equal(applyPresetLayout(two, ['conv:a', 'conv:a']), null, 'duplicate ids rejected');
  assert.equal(applyPresetLayout(two, ['conv:a']), null, 'deficit of one rejected');
  assert.equal(applyPresetLayout(null, ['conv:a']), null, 'invalid layout');
  const slotless = validateLayout({
    version: 4,
    root: { kind: 'group', id: 'r', panels: ['roadmap'], active: 'roadmap' },
  });
  assert.deepEqual(applyPresetLayout(slotless, []), slotless, 'slot-free layout passes through');
});

test('validatePresets rejects inner v1, v2 and v3 layouts, even in a mixed collection', () => {
  const current = { name: 'Current', layout: createDefaultLayout() };
  for (const version of [1, 2, 3]) {
    const active = version === 3 ? 'session' : 'inspector';
    const layout = { version, root: { kind: 'group', id: 'a', panels: ['conversation', active], active } };
    const old = { name: 'Old', layout };
    assert.equal(validatePresets({ version: 1, items: [old] }), null);
    assert.equal(validatePresets({ version: 1, items: [current, old] }), null);
    assert.equal(createPresetLayout(layout), null);
    assert.equal(presetConversationCount(layout), 0);
    assert.deepEqual(presetToolNeeds(layout), []);
    assert.equal(applyPresetLayout(layout, ['conversation']), null);
  }
});

test('fixed primaries persist while dynamic tool refs anonymize per kind', () => {
  const live = validateLayout({
    version: 4,
    root: {
      kind: 'split',
      id: 'main',
      dir: 'row',
      ratio: 0.5,
      first: { kind: 'group', id: 'a', panels: ['roadmap', 'tool:roadmap:live1'], active: 'roadmap' },
      second: {
        kind: 'group',
        id: 'b',
        panels: ['tool:roadmap:live2', 'tool:files:live3', 'session'],
        active: 'tool:files:live3',
      },
    },
  });
  const preset = createPresetLayout(live);
  assert.deepEqual(openPanels(preset), [
    'roadmap',
    'tool:roadmap:slot-1',
    'tool:roadmap:slot-2',
    'tool:files:slot-1',
    'session',
  ]);
  assert.equal(preset.version, 4);
  assert.deepEqual(presetToolNeeds(preset), ['roadmap', 'roadmap', 'files']);
  assert.equal(presetConversationCount(preset), 0);
  assert.ok(!payloadOf(preset).includes('live'), 'no live nonce persists');
  // Fixed primaries need no live ids: the legacy 2-arg call still binds.
  const fixedOnly = createPresetLayout(createDefaultLayout());
  assert.deepEqual(presetToolNeeds(fixedOnly), []);
  const rebound = applyPresetLayout(fixedOnly, ['conv:fresh']);
  assert.ok(rebound, 'fixed-tool preset binds without a third arg');
  assert.ok(openPanels(rebound).includes('conv:fresh'));
});

test('applyPresetLayout binds tool slots with kind match, rejects deficits and mismatches', () => {
  const preset = createPresetLayout(
    validateLayout({
      version: 4,
      root: {
        kind: 'group',
        id: 'r',
        panels: ['conversation', 'tool:roadmap:a', 'tool:files:b'],
        active: 'conversation',
      },
    }),
  );
  assert.deepEqual(presetToolNeeds(preset), ['roadmap', 'files']);
  const bound = applyPresetLayout(preset, ['conv:x'], ['tool:roadmap:n1', 'tool:files:n2']);
  assert.ok(bound, 'matching kinds bind');
  assert.deepEqual(openPanels(bound), ['conv:x', 'tool:roadmap:n1', 'tool:files:n2']);
  assert.ok(Object.isFrozen(bound), 'frozen');
  // Surplus tool ids are stripped, never stored.
  const spare = applyPresetLayout(preset, ['conv:x'], ['tool:roadmap:n1', 'tool:files:n2', 'tool:files:n9']);
  assert.ok(spare, 'spare tool ids ignored');
  assert.ok(!payloadOf(spare).includes('n9'), 'unused tool ids stripped');
  // Every load remaps: no captured association between saves.
  assert.deepEqual(openPanels(createPresetLayout(bound)), openPanels(preset), 're-anonymizes to slots');
  assert.equal(applyPresetLayout(preset, ['conv:x'], ['tool:roadmap:n1']), null, 'tool deficit rejected');
  assert.equal(applyPresetLayout(preset, ['conv:x']), null, 'missing tool ids rejected when slots exist');
  assert.equal(
    applyPresetLayout(preset, ['conv:x'], ['tool:files:n1', 'tool:roadmap:n2']),
    null,
    'kind mismatch rejected',
  );
  assert.equal(
    applyPresetLayout(preset, ['conv:x'], ['tool:roadmap:n1', 'tool:roadmap:n1']),
    null,
    'duplicate tool ids rejected',
  );
  assert.equal(
    applyPresetLayout(preset, ['conv:x'], ['roadmap', 'tool:files:n2']),
    null,
    'fixed primary never binds a dynamic slot',
  );
});


test('a saved disposition with Preferences in a tab keeps the rest', () => {
  const layout = {
    version: 4,
    root: {
      kind: 'split', id: 'main', dir: 'row', ratio: 0.5,
      first: { kind: 'group', id: 'a', panels: ['conversation'], active: 'conversation' },
      second: { kind: 'group', id: 'b', panels: ['tool:preferences:slot-1', 'files', 'preferences'], active: 'preferences' },
    },
  };
  const [{ name, layout: kept }] = validatePresets({ version: 1, items: [{ name: 'Work', layout }] }).items;
  assert.equal(name, 'Work');
  assert.deepEqual(kept.root.second, { kind: 'group', id: 'b', panels: ['files'], active: 'files' });
});

test('Performance primary and extra instances round-trip without changing older presets', () => {
  const old = createDefaultLayout();
  assert.deepEqual(applyPresetLayout(createPresetLayout(old), ['conversation']), old);
  const layout = validateLayout({ version: 4, root: { kind: 'group', id: 'performance-group', panels: ['performance', 'tool:performance:one'], active: 'tool:performance:one' } });
  const preset = createPresetLayout(layout);
  assert.deepEqual(openPanels(preset), ['performance', 'tool:performance:slot-1']);
  const restored = applyPresetLayout(preset, [], ['tool:performance:new']);
  assert.deepEqual(openPanels(restored), ['performance', 'tool:performance:new']);
});

test('a media preset keeps the primary, remaps extra media tabs and rejects kind swaps', () => {
  const layout = validateLayout({ version: 4, root: { kind: 'group', id: 'tools',
    panels: ['media', 'tool:media:original', 'tool:agents:other'], active: 'tool:media:original' } });
  const preset = createPresetLayout(layout);
  assert.deepEqual(preset.root.panels, ['media', 'tool:media:slot-1', 'tool:agents:slot-1']);
  assert.deepEqual(presetToolNeeds(preset), ['media', 'agents']);
  const restored = applyPresetLayout(preset, [], ['tool:media:current', 'tool:agents:current']);
  assert.deepEqual(restored.root.panels, ['media', 'tool:media:current', 'tool:agents:current']);
  assert.equal(restored.root.active, 'tool:media:current');
  assert.equal(
    applyPresetLayout(preset, [], ['tool:agents:current', 'tool:media:current']),
    null,
    'positional kinds must match: a media slot never binds another kind',
  );
});

test('a browser preset retains primary placement and remaps extra browsers without storing pins', () => {
  const layout = validateLayout({ version: 4, root: { kind: 'group', id: 'tools',
    panels: ['browser', 'tool:browser:original'], active: 'tool:browser:original' } });
  const preset = createPresetLayout(layout);
  assert.deepEqual(preset.root.panels, ['browser', 'tool:browser:slot-1']);
  assert.deepEqual(presetToolNeeds(preset), ['browser']);
  const restored = applyPresetLayout(preset, [], ['tool:browser:current']);
  assert.deepEqual(restored.root.panels, ['browser', 'tool:browser:current']);
  assert.equal(restored.root.active, 'tool:browser:current');
});

test('sameArrangement compares places and sizes, whatever the ids and the tab in front', () => {
  const layout = createDefaultLayout();
  const other = movePanel(layout, { panel: 'conv:abc', targetGroupId: 'conversation-group' });
  assert.ok(sameArrangement(layout, activatePanel(layout, 'files')), 'another tab in front');
  assert.ok(sameArrangement(other, createPresetLayout(other)), 'a layout and what is saved of it');
  assert.ok(!sameArrangement(layout, other), 'one more conversation');
  assert.ok(!sameArrangement(layout, resizeSplit(layout, 'main', 0.5)), 'another size');
  assert.ok(
    !sameArrangement(layout, movePanel(layout, { panel: 'files', targetGroupId: 'tools-group', zone: 'bottom' })),
    'a panel elsewhere',
  );
});
