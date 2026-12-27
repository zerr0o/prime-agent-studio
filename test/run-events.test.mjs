import assert from 'node:assert/strict';
import test from 'node:test';
import { createRunEvents } from '../lib/run-events.mjs';

const kinds = ({ entries }) => entries.map(({ item }) => `${item.seq} ${item.kind}${item.id ? ` ${item.id}` : ''}`);
const say = (events, role, timestamp, text = role) => {
  events.add({ kind: 'message_start', role });
  if (role === 'assistant') events.add({ kind: 'text', delta: text });
  events.add({ kind: 'message', message: { role, text, timestamp } });
};

test('only the last output of a tool is kept, and none once it ends', () => {
  const events = createRunEvents();
  events.add({ kind: 'tool_start', id: 'a' });
  events.add({ kind: 'tool_start', id: 'b' });
  for (const result of ['1', '12', '123']) events.add({ kind: 'tool_update', id: 'a', result });
  events.add({ kind: 'tool_update', id: 'b', result: 'x' });
  assert.deepEqual(kinds(events.since(0)), ['1 tool_start a', '2 tool_start b', '5 tool_update a', '6 tool_update b']);
  assert.equal(events.since(0).entries[2].item.result, '123');
  events.add({ kind: 'tool_end', id: 'a', result: '1234' });
  // Nothing is missing for a page that saw the first outputs only.
  assert.deepEqual(events.since(3), { truncated: false, entries: events.since(3).entries });
  assert.deepEqual(kinds(events.since(3)), ['6 tool_update b', '7 tool_end a']);
  // The same tool name can work again under another call, never mixed with this one.
  events.add({ kind: 'tool_update', id: 'a', result: 'late' });
  assert.deepEqual(kinds(events.since(6)), ['7 tool_end a', '8 tool_update a']);
});

test('past the limit, the rest starts with a message and says when', () => {
  const events = createRunEvents(4000);
  say(events, 'user', 100, 'request');
  for (let n = 1; n <= 6; n++) {
    say(events, 'assistant', 100 + n);
    events.add({ kind: 'tool_end', id: `t${n}`, result: 'r'.repeat(900) });
  }
  const { truncated, from, entries } = events.since(0);
  assert.equal(truncated, true);
  assert.equal(entries[0].item.kind, 'message_start');
  const [first] = entries.filter(({ item }) => item.kind === 'message');
  assert.equal(from, first.item.message.timestamp);
  assert.ok(from > 101 && from < 106);
  // Whole messages up to the last one, without a hole.
  assert.deepEqual(
    entries.flatMap(({ item }) => (item.kind === 'message' ? [item.message.timestamp] : [])),
    Array.from({ length: 107 - from }, (_, n) => from + n),
  );
  // A page that already has what was lost only gets what follows.
  const { seq } = entries[0].item;
  assert.deepEqual(kinds(events.since(seq)), kinds({ entries: entries.slice(1) }));
  assert.equal(events.since(seq).truncated, false);
  assert.deepEqual(events.messages().at(-1), { role: 'assistant', text: 'assistant', timestamp: 106 });
});

test('a page that only needs the end gets it from the last whole answer', () => {
  const events = createRunEvents();
  say(events, 'user', 100, 'request');
  for (let n = 1; n <= 6; n++) {
    say(events, 'assistant', 100 + n);
    events.add({ kind: 'tool_end', id: `t${n}`, result: 'r'.repeat(900) });
  }
  // The next one has no time yet: a page could not tell where it goes.
  events.add({ kind: 'message_start', role: 'assistant' });
  events.add({ kind: 'text', delta: 'He' });
  const { truncated, from, entries } = events.since(0, 3000);
  assert.deepEqual([truncated, from], [true, 106]);
  assert.deepEqual(
    entries.map(({ item }) => item.kind),
    ['message_start', 'text', 'message', 'tool_end', 'message_start', 'text'],
  );
  // A page that has the start of it, or that lacks little, gets what it lacks.
  const { seq } = entries[0].item;
  for (const after of [seq, seq + 2]) assert.deepEqual(events.since(after, 100), events.since(after));
  assert.equal(events.since(0, 1e6).truncated, false);
});

test('the end never starts with a message that waited its turn: it has the time it was written at', () => {
  const events = createRunEvents();
  say(events, 'user', 100, 'request');
  for (let n = 1; n <= 6; n++) say(events, 'assistant', 100 + n, 'a'.repeat(900));
  say(events, 'user', 102, 'written during the second answer');
  events.add({ kind: 'message_start', role: 'assistant' });
  const { from, entries } = events.since(0, 3000);
  assert.equal(from, 106);
  assert.deepEqual(
    entries.flatMap(({ item }) => (item.kind === 'message' ? [item.message.timestamp] : [])),
    [106, 102],
  );
});

test('the message still being written has no time yet', () => {
  const events = createRunEvents(1000);
  say(events, 'user', 100);
  events.add({ kind: 'tool_end', id: 't', result: 'r'.repeat(980) });
  assert.deepEqual(events.since(0), { truncated: true, from: null, entries: [] });
  events.add({ kind: 'message_start', role: 'assistant' });
  events.add({ kind: 'text', delta: 'He' });
  const { truncated, from, entries } = events.since(0);
  assert.deepEqual([truncated, from, entries.length], [true, null, 2]);
});
