import test from 'node:test';
import assert from 'node:assert/strict';
import { thinkingScroll } from '../public/reasoning.js';

function block() {
  const details = { open: true };
  const content = Object.assign(new EventTarget(), {
    isConnected: true, clientHeight: 300, scrollHeight: 1000, scrollTop: 0,
  });
  return { details, content, scroll: thinkingScroll(details, content) };
}

test('new reasoning follows its own tail; a reader within four pixels keeps following', () => {
  const { content, scroll } = block();
  scroll.restore();
  assert.equal(content.scrollTop, content.scrollHeight);
  content.scrollTop = 696;
  scroll.remember();
  content.scrollHeight += 180;
  scroll.restore();
  assert.equal(content.scrollTop, content.scrollHeight);
});

test('reading position is exact, private to the disclosure, and survives hidden updates', () => {
  const { content, details, scroll } = block();
  const other = block();
  content.scrollTop = 38.5;
  content.dispatchEvent(new Event('scroll'));
  details.open = false;
  content.scrollTop = 0;
  scroll.remember();
  scroll.restore();
  assert.equal(content.scrollTop, 0);
  other.scroll.restore();
  details.open = true;
  scroll.restore();
  assert.equal(content.scrollTop, 38.5);
  content.scrollTop = 700;
  content.dispatchEvent(new Event('scroll'));
  content.scrollHeight += 250;
  scroll.restore();
  assert.equal(content.scrollTop, content.scrollHeight);
});
