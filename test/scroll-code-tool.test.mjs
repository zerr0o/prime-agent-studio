import test from 'node:test';
import assert from 'node:assert/strict';
import { selectionInside } from '../public/code-highlight.js';

test('deferred highlighting skips a code block with an active text selection', () => {
  let intersects = true;
  const selection = { rangeCount: 1, isCollapsed: false, getRangeAt: () => ({ intersectsNode: () => intersects }) };
  const code = { ownerDocument: { getSelection: () => selection } };
  assert.equal(selectionInside(code), true);
  intersects = false;
  assert.equal(selectionInside(code), false);
  intersects = true;
  selection.isCollapsed = true;
  assert.equal(selectionInside(code), false);
});
