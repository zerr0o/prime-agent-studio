import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { isDeepStrictEqual } from 'node:util';
import { replaceFile } from './replace-file.mjs';

// What Studio corrects in the file of a conversation while the engine does not hold it.

const lineAt = (data, offset) => data.lastIndexOf('\n', offset) + 1;

/** `change` gives the entries that replace a line, or nothing to leave it. */
function edit(data, from, change) {
  const parts = [];
  let copied = 0;
  for (let start = from, end; start < data.length; start = end) {
    end = data.indexOf('\n', start) + 1 || data.length;
    const entries = change(data.subarray(start, end), start);
    if (!entries) continue;
    parts.push(data.subarray(copied, start), Buffer.from(entries.map((entry) => JSON.stringify(entry) + '\n').join('')));
    copied = end;
  }
  return parts.length ? Buffer.concat([...parts, data.subarray(copied)]) : data;
}

const isEntryOf = ({ message, customType, content }, row) =>
  message
    ? message.role === row.role && message.timestamp === row.timestamp
    : customType === row.customType && isDeepStrictEqual(content, row.content);

/** In front of some messages, the engine gives the agent its memories or the state of its Python, and
 * leaves them out of the file. */
function withRows(data, from, rows) {
  if (!rows.some(({ role }) => role === 'custom')) return data;
  const left = [...rows];
  return edit(data, from, (line) => {
    const entry = JSON.parse(line);
    const found = left.findIndex((row) => isEntryOf(entry, row));
    if (found === -1) return;
    const missing = left.splice(0, found + 1).slice(0, found).filter(({ role }) => role === 'custom');
    if (!missing.length) return;
    const { timestamp } = entry;
    let { parentId } = entry;
    const added = missing.map(({ customType, content, details }) => {
      const id = randomUUID().slice(0, 8);
      const kept = { type: 'custom_message', id, parentId, timestamp, customType, content, display: false, details };
      parentId = id;
      return kept;
    });
    return [...added, { ...entry, parentId }];
  });
}

const MEMORIES = '"customType":"harness_digest"';
/** The engine shows the newest memories only, and takes the ones before them out of the middle of the
 * conversation: under another name, they stay. The summary of a compaction holds them too, until the
 * engine gives them again with the next message: they leave it at once, as everything moves anyway. */
function withMemories(data, from) {
  const before = data.subarray(0, from).lastIndexOf(MEMORIES);
  const newest = lineAt(data, data.lastIndexOf(MEMORIES));
  return edit(data, before === -1 ? from : lineAt(data, before), (line, start) => {
    if (start !== newest && line.includes(MEMORIES)) {
      const entry = JSON.parse(line);
      if (entry.customType === 'harness_digest') return [{ ...entry, customType: 'studio_memories' }];
    }
    if (start >= from && line.includes('"harnessDigest"')) {
      const { harnessDigest, harnessStateFingerprint, ...entry } = JSON.parse(line);
      if (entry.type === 'compaction') return [entry];
    }
  });
}

/**
 * The next message must find the conversation as the agent has read it. If something moves, the
 * provider reads all that follows again at full price, and Claude loses its earlier reasoning. `from`
 * is the size of the file when the engine opened it, `rows` what the agent read since then: each
 * message, after those that came with it.
 */
export async function keepContext(file, from, rows) {
  const data = await readFile(file);
  const kept = withMemories(withRows(data, from, rows), from);
  if (kept !== data) await replaceFile(file, kept);
}

// From 5.1, Claude signs its reasoning together with all that comes before it. Once an option, a
// compaction or a new day has changed something there, the API can refuse the whole request.
// https://platform.claude.com/docs/en/build-with-claude/preserved-thinking/prefix-checks
export const SIGNED_WITH_CONTEXT = /claude-[a-z]+-5[.-][1-9]/;
const REFUSAL = 'The block is bound to a different conversation';
export const reasoningRefused = (message) => !!message?.errorMessage?.includes(REFUSAL);
// The answer, the state of the goal that it stopped, and the notice about it.
const isRefusal = ({ message, data, customType, content }) =>
  reasoningRefused(message) ||
  !!data?.lastError?.includes?.(REFUSAL) ||
  (customType === 'provider_retry_outcome' && content.includes(REFUSAL));

/**
 * Takes the signatures away: the engine leaves out of its requests a reasoning that has none, and
 * the user can still read it. Nothing stays of the refusal itself.
 */
export async function forgetReasoning(file, models = /./) {
  const removed = new Map();
  const data = await readFile(file);
  const kept = edit(data, 0, (line) => {
    if (!removed.size && !line.includes('"thinkingSignature"') && !line.includes(REFUSAL)) return;
    const entry = JSON.parse(line);
    const { id, message } = entry;
    const moved = removed.has(entry.parentId);
    if (moved) entry.parentId = removed.get(entry.parentId);
    if (isRefusal(entry)) {
      removed.set(id, entry.parentId);
      return [];
    }
    const signed =
      message?.api === 'anthropic-messages' && models.test(message.model)
        ? message.content.filter(({ thinkingSignature }) => thinkingSignature)
        : [];
    for (const block of signed) {
      delete block.thinkingSignature;
      delete block.redacted;
    }
    return moved || signed.length ? [entry] : undefined;
  });
  if (kept !== data) await replaceFile(file, kept);
}
