import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { isDeepStrictEqual } from 'node:util';
import { replaceFile } from './replace-file.mjs';

// What Studio corrects in the file of a conversation while the engine does not hold it.

/** `change` gives the entries that replace a line, or nothing to leave it. The file changes at once. */
async function edit(file, from, change) {
  const data = await readFile(file);
  const parts = [];
  let copied = 0;
  for (let start = from, end; start < data.length; start = end) {
    end = data.indexOf('\n', start) + 1 || data.length;
    const entries = change(data.subarray(start, end));
    if (!entries) continue;
    parts.push(data.subarray(copied, start), Buffer.from(entries.map((entry) => JSON.stringify(entry) + '\n').join('')));
    copied = end;
  }
  if (parts.length) await replaceFile(file, Buffer.concat([...parts, data.subarray(copied)]));
}

const isEntryOf = ({ message, customType, content }, row) =>
  message
    ? message.role === row.role && message.timestamp === row.timestamp
    : customType === row.customType && isDeepStrictEqual(content, row.content);

/**
 * In front of some messages, the engine gives the agent its memories or the state of its Python, and
 * leaves them out of the file. With the next message, all that follows them would have moved: the
 * provider would read the whole conversation again at full price, and Claude would lose its earlier
 * reasoning. Studio writes them where the agent read them. `from` is the size of the file when the
 * engine opened it, `rows` what the agent read since then: each message, after those that came with it.
 */
export async function keepRows(file, from, rows) {
  if (!rows.some(({ role }) => role === 'custom')) return;
  const left = [...rows];
  await edit(file, from, (line) => {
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
export function forgetReasoning(file, models = /./) {
  const removed = new Map();
  return edit(file, 0, (line) => {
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
}
