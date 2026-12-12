import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getAgentStartMs,
  getAgentDurationMs,
  getAgentElapsedMs,
  formatAgentDuration,
  sortAgentsByStart,
  orderAgentsForDisplay,
  agentDescendantCounts,
  agentLevelN,
  agentDisplayDepth,
} from '../public/inspector.js';

test('agent start prefers startedAt then spawnAt then createdAt', () => {
  assert.equal(getAgentStartMs({ startedAt: 100, spawnAt: 50, createdAt: 10 }), 100);
  assert.equal(getAgentStartMs({ spawnAt: 50, createdAt: 10 }), 50);
  assert.equal(getAgentStartMs({ createdAt: 10 }), 10);
  assert.equal(getAgentStartMs({}), null);
  assert.equal(getAgentStartMs(null), null);
  assert.equal(getAgentStartMs({ startedAt: Infinity }), null);
});

test('agent duration keeps live then endedAt-startedAt', () => {
  assert.equal(getAgentDurationMs({ durationMs: 1234, startedAt: 0, endedAt: 9999 }), 1234);
  assert.equal(getAgentDurationMs({ startedAt: 1000, endedAt: 2500 }), 1500);
  assert.equal(getAgentDurationMs({ startedAt: 2500, endedAt: 1000 }), null);
  assert.equal(getAgentDurationMs({ startedAt: 1000 }), null);
  assert.equal(getAgentElapsedMs({ startedAt: 1000 }, 2500), 1500);
  assert.equal(getAgentElapsedMs({ startedAt: 1000, durationMs: 400 }, 9999), 400);
  assert.equal(getAgentElapsedMs({ startedAt: 5000 }, 1000), null);
});

test('agent duration formats dense units', () => {
  assert.equal(formatAgentDuration(0), '0 s');
  assert.equal(formatAgentDuration(59000), '59 s');
  assert.equal(formatAgentDuration(60000), '1 min');
  assert.equal(formatAgentDuration(150000), '2 min 30 s');
  assert.equal(formatAgentDuration(3600000), '1 h');
  assert.equal(formatAgentDuration(3900000), '1 h 5 min');
  assert.equal(formatAgentDuration(-1), '');
});

test('agent sort is newest first, nulls last, stable', () => {
  const a = { id: 'a', startedAt: 100 };
  const b = { id: 'b', startedAt: 300 };
  const c = { id: 'c', startedAt: 200 };
  const d = { id: 'd' };
  const e = { id: 'e', startedAt: 300 };
  assert.deepEqual(sortAgentsByStart([a, b, c, d]).map((x) => x.id), ['b', 'c', 'a', 'd']);
  // Stable ties: original order for equal starts.
  assert.deepEqual(sortAgentsByStart([b, e]).map((x) => x.id), ['b', 'e']);
});

test('agent N-level prefers DTO level and stays uncapped', () => {
  assert.equal(agentLevelN(0, { level: 1 }), 1);
  assert.equal(agentLevelN(5, { level: 6 }), 6);
  assert.equal(agentLevelN(0, {}), 1);
  assert.equal(agentLevelN(1, {}), 2);
  assert.equal(agentLevelN(2, {}), 3);
  assert.equal(agentLevelN(6, {}), 7);
  assert.equal(agentDisplayDepth({ depth: 6 }, 0), 6);
  assert.equal(agentDisplayDepth({ depth: 2 }, 0), 2);
});

test('agent tree orders roots/children newest first, orphans at root end', () => {
  const root = { id: 'root', root: true, startedAt: 100 };
  const oldChild = { id: 'old', parentId: 'root', startedAt: 110 };
  const newChild = { id: 'new', parentId: 'root', startedAt: 130 };
  const grand = { id: 'grand', parentId: 'new', startedAt: 140 };
  const orphan = { id: 'orphan', parentId: 'missing', startedAt: 120 };
  const ordered = orderAgentsForDisplay([oldChild, orphan, grand, root, newChild]);
  // Roots first, children newest first (DESC), orphans at root end.
  assert.deepEqual(ordered.map((x) => x.agent.id), ['root', 'new', 'grand', 'old', 'orphan']);
  assert.deepEqual(ordered.map((x) => x.depth), [0, 1, 2, 1, 1]);
  // Uncapped depth for N>5.
  const deep = orderAgentsForDisplay([
    { id: 'r', root: true, startedAt: 1 },
    { id: 'd6', parentId: 'r', depth: 6, startedAt: 2 },
  ]);
  assert.equal(deep.find((x) => x.agent.id === 'd6').depth, 6);
  assert.equal(agentLevelN(6, { depth: 6 }), 7);
});

test('display parent is only a real ancestor, so no branch line is invented', () => {
  const root = { id: 'root', root: true, startedAt: 100 };
  const child = { id: 'child', parentId: 'root', startedAt: 130 };
  const grand = { id: 'grand', parentId: 'child', startedAt: 140 };
  const orphan = { id: 'orphan', parentId: 'missing', startedAt: 120 };
  const loopA = { id: 'loopA', parentId: 'loopB', startedAt: 90 };
  const loopB = { id: 'loopB', parentId: 'loopA', startedAt: 80 };
  const rows = orderAgentsForDisplay([child, orphan, grand, root, loopA, loopB]);
  const parents = Object.fromEntries(rows.map((row) => [row.agent.id, row.parentId]));
  assert.deepEqual(parents, {
    root: null,
    child: 'root',
    grand: 'child',
    orphan: null,
    loopA: null,
    loopB: 'loopA',
  });
});

test('descendant counts cover the whole hidden branch', () => {
  const rows = orderAgentsForDisplay([
    { id: 'root', root: true, startedAt: 100 },
    { id: 'child', parentId: 'root', startedAt: 130 },
    { id: 'grand', parentId: 'child', startedAt: 140 },
    { id: 'grand2', parentId: 'child', startedAt: 135 },
    { id: 'sibling', parentId: 'root', startedAt: 120 },
    { id: 'orphan', parentId: 'missing', startedAt: 110 },
  ]);
  const counts = agentDescendantCounts(rows);
  assert.equal(counts.get('root'), 4);
  assert.equal(counts.get('child'), 2);
  assert.equal(counts.get('grand'), 0);
  assert.equal(counts.get('sibling'), 0);
  assert.equal(counts.get('orphan'), 0);
  assert.deepEqual([...agentDescendantCounts([]).keys()], []);
});
