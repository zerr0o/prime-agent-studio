import assert from 'node:assert/strict';
import test from 'node:test';
import { createAgentCommands } from '../lib/agent-commands.mjs';

const row = (id, durationMs, extra = {}) => ({
  id,
  activeSessionId: 'live',
  command: `commande ${id}`,
  startedAt: '2026-12-26T09:00:00Z',
  status: 'running',
  exitCode: null,
  durationMs,
  ...extra,
});
const ended = (id, exitCode = 0) => row(id, 5000, { status: 'finished', exitCode });

test('only the commands that last are shown, and each change is told once', () => {
  const commands = createAgentCommands();
  assert.equal(commands.update([row('a', 200)]), null);
  assert.equal(commands.update([ended('a')]), null, 'over before anybody could read it');
  const [shown] = commands.update([ended('a'), row('b', 3100, { agent: 'aide' })]);
  assert.deepEqual(shown, { id: 'b', agent: 'aide', command: 'commande b', startedAt: '2026-12-26T09:00:00Z', running: true });
  assert.equal(commands.update([ended('a'), row('b', 5100, { agent: 'aide' })]), null);
  assert.equal(commands.owner('b'), 'live');
});

test('a command that ended stays with its result, ten of them at most', () => {
  const commands = createAgentCommands();
  commands.update([row('a', 3000)]);
  const [done] = commands.update([ended('a', 2)]);
  assert.deepEqual([done.running, done.exitCode, done.durationMs], [false, 2, 5000]);
  const many = Array.from({ length: 14 }, (_, index) => `c${index}`);
  commands.update([ended('a', 2), ...many.map((id) => row(id, 4000))]);
  const kept = commands.update([ended('a', 2), ...many.map((id) => ended(id))]);
  assert.deepEqual(kept.map(({ id }) => id), many.slice(-10));
});

test('the commands of an agent that left go with it', () => {
  const commands = createAgentCommands();
  commands.update([row('a', 3000), row('b', 3000)]);
  assert.deepEqual(commands.update([row('b', 5000)]).map(({ id }) => id), ['b']);
  assert.equal(commands.owner('a'), undefined);
});
