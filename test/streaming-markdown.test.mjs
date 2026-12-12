import test from 'node:test';
import assert from 'node:assert/strict';
import { remapSelection } from '../public/streaming-markdown.js';

test('collapsed clamps to new length', () => {
  assert.deepEqual(remapSelection({ a: 5, f: 5, text: '' }, 'hi'), { anchor: 2, focus: 2 });
  assert.deepEqual(remapSelection({ a: 0, f: 0, text: '' }, 'hello'), { anchor: 0, focus: 0 });
});

test('finds saved string after delimiter shift', () => {
  // Old "*hello" (6 chars) -> new "hello" (5 chars): offsets shift left by 1.
  const mapped = remapSelection({ a: 1, f: 6, text: 'hello' }, 'hello world');
  assert.deepEqual(mapped, { anchor: 0, focus: 5 });
});

test('preserves backward direction', () => {
  const mapped = remapSelection({ a: 5, f: 0, text: 'hello' }, 'xxhelloxx');
  assert.deepEqual(mapped, { anchor: 7, focus: 2 });
});

test('keeps the nearest occurrence of repeated selected text', () => {
  assert.deepEqual(remapSelection({ a: 12, f: 15, text: 'one' }, 'one two one one'), { anchor: 12, focus: 15 });
});

test('falls back to clamped offsets when text vanished', () => {
  assert.deepEqual(remapSelection({ a: 2, f: 7, text: 'gone' }, 'hi'), { anchor: 2, focus: 2 });
});
