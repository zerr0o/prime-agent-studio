import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { commandCatalog, createCommandService, parseCommand, validateCommand } from '../lib/commands.mjs';
import { normalizeEvent } from '../lib/agent.mjs';

test('commands distinguish Studio actions, native commands, skills and unknown commands', () => {
  const catalog = commandCatalog({
    builtins: [{ name: 'goal' }, { name: 'compact' }],
    commands: [
      { name: 'skill:example', source: 'skill' },
      { name: 'review', source: 'prompt' },
    ],
  });
  assert.equal(parseCommand('/thinking high').name, 'effort');
  assert.equal(parseCommand('/constructor').name, 'constructor');
  assert.equal(parseCommand('/tmp/file'), null);
  assert.doesNotThrow(() => validateCommand('/goal status', catalog, { live: true }));
  assert.doesNotThrow(() =>
    validateCommand('/skill:example hello\nworld', catalog, { live: true, attachments: true }),
  );
  for (const text of ['/share', '/unknown', '/settings', '/compact keep\nthis', `/goal ${'x'.repeat(4001)}`])
    assert.throws(() => validateCommand(text, catalog), { status: 400 });
  assert.doesNotThrow(() => validateCommand(`/goal ${'x'.repeat(4000)}`, catalog));
  assert.doesNotThrow(() => validateCommand('/goal first line\nsecond line', catalog));
  assert.throws(() => validateCommand('/goal status', catalog, { attachments: true }), { status: 400 });
  assert.doesNotThrow(() => validateCommand('/review "quoted argument"', catalog));
  assert.equal(
    normalizeEvent({
      type: 'message_end',
      message: { role: 'custom', display: true, content: 'Goal: idle' },
    })[0].message.role,
    'system',
  );
  assert.equal(
    normalizeEvent({ type: 'message_end', message: { role: 'custom', display: false, content: 'hidden' } })[0]
      .message.role,
    'custom',
  );
  assert.equal(
    normalizeEvent({
      type: 'message_end',
      message: {
        role: 'custom',
        customType: 'session_slash_command',
        display: true,
        content: '/goal status',
      },
    })[0].message.role,
    'user',
  );
});

test('the resources of a folder are read once for a burst of requests, and again after a failure', async (t) => {
  let reads = 0;
  const service = createCommandService({
    readNative: async () => {
      if (++reads === 1) throw new Error('Broken');
      return { commands: [{ name: 'skill:notes', source: 'skill' }], builtins: [], diagnostics: [] };
    },
  });
  t.after(() => service.close());
  const cwd = process.cwd();
  await assert.rejects(service.list({ cwd }), { status: 503, message: 'Broken' });
  const [catalog] = await Promise.all([service.list({ cwd }), service.list({ cwd })]);
  assert.ok(catalog.commands.some((command) => command.name === 'skill:notes'));
  assert.equal(reads, 2);
  await assert.rejects(createCommandService().list({ cwd }), { status: 503 });
  const renamed = resolve('renamed-by-an-agent');
  await assert.rejects(service.list({ cwd: renamed }), ({ status, message }) => status === 400 && message.includes(renamed));
});
