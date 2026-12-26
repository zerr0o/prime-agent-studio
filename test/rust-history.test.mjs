import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { forgetReasoning, keepContext, reasoningRefused, SIGNED_WITH_CONTEXT } from '../lib/rust-history.mjs';

const REFUSAL =
  'Provider rejected the request (invalid_request_error, 400): messages.1.content.0: Invalid `signature` in `thinking` block. The block is bound to a different conversation. Remove the block.';
const user = (id, parentId, text, timestamp) => ({
  type: 'message',
  id,
  parentId,
  timestamp: new Date(timestamp).toISOString(),
  message: { role: 'user', content: [{ type: 'text', text }], timestamp },
});
const answer = (id, parentId, timestamp, message = {}) => ({
  type: 'message',
  id,
  parentId,
  message: {
    role: 'assistant',
    api: 'anthropic-messages',
    model: 'claude-opus-5-6',
    content: [
      { type: 'thinking', thinking: 'Réfléchi', thinkingSignature: 'c2lnbmVk' },
      { type: 'text', text: `réponse ${id}` },
    ],
    timestamp,
    ...message,
  },
});
const custom = (customType, content, details) => ({ role: 'custom', customType, content, display: true, details });
const notice = (id, parentId, content) => ({ type: 'custom_message', id, parentId, customType: 'inbox_notice', content, display: true });

async function conversation(t, entries) {
  const folder = await mkdtemp(join(tmpdir(), 'prime-studio-history-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const file = join(folder, 'une.jsonl');
  await writeFile(file, entries.map((entry) => JSON.stringify(entry) + '\n').join(''));
  const lines = async () => (await readFile(file, 'utf8')).split('\n').slice(0, -1);
  return { file, lines, entries: async () => (await lines()).map((line) => JSON.parse(line)) };
}
const sizeOf = (entries) => entries.reduce((size, entry) => size + Buffer.byteLength(JSON.stringify(entry)) + 1, 0);
const memories = (id, parentId, digest) => ({
  type: 'custom_message',
  id,
  parentId,
  customType: 'harness_digest',
  content: `[harness-digest] ${digest}`,
  display: false,
  details: { digest, stateFingerprint: digest },
});
/** What the engine reads: from the last entry up to the first. */
function path(entries) {
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  const found = [];
  for (let entry = entries.at(-1); entry; entry = byId.get(entry.parentId)) found.unshift(entry);
  return found.map(({ id, customType, message }) => customType || message?.role || id);
}

test('what the agent read before a message is written before it, once', async (t) => {
  const old = [{ type: 'session', id: 'une' }, user('u0', null, 'avant', 10), answer('a0', 'u0', 11)];
  const turn = [
    { type: 'session_state', id: 's1', parentId: 'a0' },
    user('u1', 's1', 'accentué : é', 20),
    answer('a1', 'u1', 21),
    notice('n1', 'a1', 'terminé'),
    answer('a2', 'n1', 22),
  ];
  const { file, lines, entries } = await conversation(t, [...old, ...turn]);
  const before = await lines();
  const from = sizeOf(old);
  const given = custom('harness_digest', '[harness-digest]', { digest: 'x', stateFingerprint: 'f' });
  const rows = [
    given,
    turn[1].message,
    turn[2].message,
    custom('ipython_state_restored', '[python-state-restored]'),
    custom('inbox_notice', 'terminé'),
    turn[4].message,
  ];
  await keepContext(file, from, rows);

  const after = await entries();
  assert.deepEqual(path(after.slice(1)), [
    'user', 'assistant', 's1', 'harness_digest', 'user', 'assistant', 'ipython_state_restored', 'inbox_notice', 'assistant',
  ]);
  const { id, parentId, ...kept } = after[4];
  assert.equal(parentId, 's1');
  assert.match(id, /^[0-9a-f]{8}$/);
  assert.deepEqual(kept, {
    type: 'custom_message',
    timestamp: turn[1].timestamp,
    customType: 'harness_digest',
    content: '[harness-digest]',
    display: false,
    details: given.details,
  });
  // The other lines stay as the engine wrote them.
  assert.deepEqual((await lines()).filter((line) => before.includes(line)).length, before.length - 2);

  // Nothing is missing any more, or nothing was: the file is not written again.
  for (const same of [rows, [turn[1].message, turn[2].message]]) {
    const { mtimeMs } = await stat(file);
    await keepContext(file, from, same);
    assert.equal((await stat(file)).mtimeMs, mtimeMs);
  }
});

test('the memories that the agent has read stay where they are when new ones come', async (t) => {
  const old = [
    { type: 'session', id: 'une' },
    // The previous engine left it out of the conversation long ago: it does not come back.
    memories('m1', null, 'ancient'),
    user('u1', 'm1', 'accentué : é', 10),
    memories('m2', 'u1', 'known'),
    user('u2', 'm2', `"customType":"harness_digest"`, 11),
    answer('a2', 'u2', 12),
  ];
  const { file, lines, entries } = await conversation(t, [
    ...old,
    memories('m3', 'a2', 'new'),
    user('u3', 'm3', 'suite', 20),
    memories('m4', 'u3', 'newest'),
    answer('a3', 'm4', 21),
  ]);
  const before = await lines();
  await keepContext(file, sizeOf(old), []);
  const kinds = (list) => list.filter(({ customType }) => customType).map(({ id, customType }) => [id, customType]);
  assert.deepEqual(kinds(await entries()), [
    ['m1', 'harness_digest'],
    ['m2', 'studio_memories'],
    ['m3', 'studio_memories'],
    ['m4', 'harness_digest'],
  ]);
  assert.equal((await entries())[3].content, '[harness-digest] known');
  const after = await lines();
  for (const index of [0, 1, 2, 4, 5, 7, 8, 9]) assert.equal(after[index], before[index], `line ${index}`);
});

test('the summary of a compaction does not lose its memories later: it gives them up at once', async (t) => {
  const compaction = (id, parentId) => ({
    type: 'compaction',
    id,
    parentId,
    summary: 'Résumé',
    firstKeptEntryId: 'u1',
    harnessDigest: 'known',
    harnessStateFingerprint: 'known',
  });
  const old = [{ type: 'session', id: 'une' }, user('u1', null, 'un', 10), compaction('c1', 'u1'), memories('m1', 'c1', 'known')];
  const { file, lines, entries } = await conversation(t, [...old, answer('a1', 'm1', 11), compaction('c2', 'a1')]);
  const before = await lines();
  await keepContext(file, sizeOf(old), []);
  const { harnessDigest, harnessStateFingerprint, ...kept } = compaction('c2', 'a1');
  assert.deepEqual((await entries()).at(-1), kept);
  assert.deepEqual((await lines()).slice(0, -1), before.slice(0, -1));
});

test('without its signatures, a reasoning stays readable, and nothing stays of the refusal', async (t) => {
  const other = answer('o1', 'u1', 21, { api: 'openai-responses', model: 'gpt-6-sol' });
  const entries = [
    { type: 'session', id: 'une' },
    user('u1', null, 'avant', 20),
    other,
    answer('a1', 'o1', 22, {
      content: [
        { type: 'thinking', thinking: 'Réfléchi', thinkingSignature: 'c2lnbmVk' },
        { type: 'thinking', thinking: '[Reasoning redacted]', thinkingSignature: 'b3BhcXVl', redacted: true },
        { type: 'text', text: 'voici' },
      ],
    }),
    user('u2', 'a1', `Que veut dire « ${REFUSAL} » ?`, 23),
    answer('e1', 'u2', 24, { content: [], stopReason: 'error', errorMessage: REFUSAL }),
    { type: 'custom', id: 'g1', parentId: 'e1', customType: 'thread_goal_state', data: { status: 'error', lastError: REFUSAL } },
    { type: 'custom_message', id: 'r1', parentId: 'g1', customType: 'provider_retry_outcome', content: `⚠ Error: ${REFUSAL}`, display: true },
    { type: 'session_state', id: 's1', parentId: 'r1' },
  ];
  const { file, lines, entries: read } = await conversation(t, entries);
  const before = await lines();
  assert.equal(reasoningRefused(entries[5].message), true);
  assert.equal(reasoningRefused(entries[3].message), false);
  assert.equal(reasoningRefused(undefined), false);
  await forgetReasoning(file);

  const after = await read();
  assert.deepEqual(path(after.slice(1)), ['user', 'assistant', 'assistant', 'user', 's1']);
  assert.deepEqual(after[3].message.content, [
    { type: 'thinking', thinking: 'Réfléchi' },
    { type: 'thinking', thinking: '[Reasoning redacted]' },
    { type: 'text', text: 'voici' },
  ]);
  assert.deepEqual((await lines()).slice(0, 3), before.slice(0, 3), 'another provider keeps its own');
  assert.equal((await lines())[4], before[4], 'a message about the refusal is not the refusal');

  const { mtimeMs } = await stat(file);
  await forgetReasoning(file);
  assert.equal((await stat(file)).mtimeMs, mtimeMs);
});

test('only the models that sign their context lose it in advance', async (t) => {
  const { file, entries } = await conversation(t, [
    { type: 'session', id: 'une' },
    answer('a1', null, 1, { model: 'claude-opus-5' }),
    answer('a2', 'a1', 2, { model: 'claude-sonnet-5-6' }),
    answer('a3', 'a2', 3, { model: 'claude-haiku-4-5' }),
  ]);
  await forgetReasoning(file, SIGNED_WITH_CONTEXT);
  const signed = (await entries()).slice(1).map(({ message }) => !!message.content[0].thinkingSignature);
  assert.deepEqual(signed, [true, false, true]);
  for (const model of ['claude-fable-5-2', 'claude-opus-5.6', 'claude-haiku-5-5']) assert.match(model, SIGNED_WITH_CONTEXT);
});
