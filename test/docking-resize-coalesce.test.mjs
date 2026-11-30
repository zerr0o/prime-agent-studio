// Regression: half-screen snap/drag must not do per-event frame work.
// Owns docking-module coalescing contract only (no CSS/layout, no app.js).
// - split drag: pointermove coalesced to one paint per frame, splitter cached,
//   final release flushes the exact ratio and persists once; Escape restores.
// - ResizeObserver: burst coalesced to one onResize per frame (re-checked).
// Pure Node (no browser): guards the patched source contract + pure clamp/no-op.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile } from 'node:fs/promises';
import { createDefaultLayout, resizeSplit, MIN_RATIO, MAX_RATIO } from '../public/docking-layout.js';

const src = await readFile(new URL('../public/docking.js', import.meta.url), 'utf8');

// Drag path: rAF coalescing with cached splitter and synchronous trailing flush.
test('split drag coalesces pointermove and flushes exact ratio on release', () => {
  assert.ok(src.includes('let pendingRatio = initial'), 'missing pendingRatio');
  assert.ok(src.includes('let paintQueued = false'), 'missing paintQueued');
  assert.ok(src.includes('requestAnimationFrame(paint)'), 'drag must schedule paint via rAF');
  assert.ok(src.includes('cancelAnimationFrame(paintId)'), 'release/escape must cancel pending paint');
  assert.ok(src.includes('const splitter = node.querySelector'), 'splitter must be cached once per drag');
  assert.ok(src.includes('setSplitStyle(node, pendingRatio, splitter)'), 'release must flush latest ratio synchronously');
  assert.ok(src.includes('setSplitStyle(node, initial, splitter)'), 'escape must restore initial synchronously');
});

// Observer path: at most one onResize per frame, re-validated at paint time.
test('resize observer coalesces bursts to one onResize per frame', () => {
  assert.ok(src.includes('let resizeQueued = false'), 'missing resizeQueued');
  assert.ok(src.includes('if (!active || resizeQueued) return'), 'must drop redundant notifications while queued');
  const idx = src.indexOf('let resizeQueued = false');
  const block = src.slice(idx, idx + 600);
  assert.ok(block.includes('requestAnimationFrame'), 'observer must defer onResize to next frame');
  assert.ok(block.includes('if (active && visiblePanels().some(isConversationPanel)) onResize?.()'), 'must re-check visibility at paint time');
});

// Pure geometry: clamping + no-op identity keep commits cheap and exact.
test('resizeSplit clamps and no-ops without touching focus/composer/session', () => {
  const doc = createDefaultLayout();
  const findSplit = (n) => (n.kind === 'split' ? n : findSplit(n.first));
  const split = findSplit(doc.root);
  const lo = resizeSplit(doc, split.id, 0.02);
  assert.equal(findSplit(lo.root).ratio, MIN_RATIO);
  const hi = resizeSplit(doc, split.id, 0.98);
  assert.equal(findSplit(hi.root).ratio, MAX_RATIO);
  assert.equal(resizeSplit(doc, 'no-such-split', 0.5), doc);
  assert.equal(resizeSplit(doc, split.id, NaN), doc);
  const same = resizeSplit(hi, split.id, 0.98);
  assert.equal(same, hi, 'clamped-equal value must return same doc (no render/persist)');
});
