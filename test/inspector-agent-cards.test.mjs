import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getAgentStartMs,
  getAgentDurationMs,
  getAgentElapsedMs,
  formatAgentDuration,
  sortAgentsByStart,
  orderAgentsForDisplay,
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
