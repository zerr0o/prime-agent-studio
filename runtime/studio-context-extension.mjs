import {
  NO_SHARED_MEMORIES_FLAG,
  SHARED_MEMORIES_FLAG,
  filterBranchSummaryEntries,
  filterCompactionPreparation,
  filterContextMessagesForSharedMemories,
  resolveSharedMemoriesForContext,
} from './shared-memories.mjs';

// Request-only context hygiene: the persisted session and Studio history stay unchanged.
// Kernel restore notices list every Python name (often thousands of characters) at each
// compaction or resume. Long lists become a count; the model can call dir() when needed.
// Per-message and deterministic, so the provider prompt cache stays valid.
const TYPES = new Set(['ipython_state', 'ipython_state_restored']);
const LIST = /These names are (still defined|available again): ([A-Za-z0-9_]+(?:, [A-Za-z0-9_]+)*)\./g;
const MAX_NAMES = 40;

export function shortenNameLists(text) {
  return text.replace(LIST, (all, state, names) => {
    const count = names.split(', ').length;
    return count <= MAX_NAMES ? all : `${count} names are ${state}; run dir() in the kernel to list them.`;
  });
}

export default function studioContext(pi) {
  // Per-conversation shared-memory policy transport: these bare CLI flags
  // (`--shared-memories` / `--no-shared-memories`) are accepted per session
  // through the native unknown-flag pipeline. Registration is required: an
  // unregistered flag is a fatal native diagnostic.
  // registerFlag is native API; the optional chain only tolerates incomplete
  // test doubles. In production an unregistered flag would fail loudly at
  // session creation (native rejects unknown CLI flags), never silently.
  pi.registerFlag?.(SHARED_MEMORIES_FLAG, {
    type: 'boolean',
    default: false,
    description: 'Inject shared (global) memories into this conversation.',
  });
  pi.registerFlag?.(NO_SHARED_MEMORIES_FLAG, {
    type: 'boolean',
    default: false,
    description: 'Exclude shared (global) memories from this conversation.',
  });
  pi.on('session_before_compact', (event, ctx) => {
    filterCompactionPreparation(event.preparation, resolveSharedMemoriesForContext(pi, ctx));
  });
  pi.on('session_before_tree', (event, ctx) => {
    // Branch summarization excludes digests natively but not global
    // refinement notices/results: filter those typed entries when off.
    const filtered = filterBranchSummaryEntries(
      event.preparation?.entriesToSummarize,
      resolveSharedMemoriesForContext(pi, ctx),
    );
    if (filtered.changed) event.preparation.entriesToSummarize = filtered.entries;
  });
  pi.on('context', (event, ctx) => {
    // Shared memories off (default): strip stale global-memory snapshots
    // (old digests, compaction snapshot blocks, global refinement notices)
    // from the provider-bound clone. Typed records only; history untouched.
    const sharedMemories = resolveSharedMemoriesForContext(pi, ctx);
    const scoped = filterContextMessagesForSharedMemories(event.messages, sharedMemories);
    let changed = scoped.changed;
    const messages = scoped.messages.map((message) => {
      if (message?.role !== 'custom' || !TYPES.has(message.customType) || typeof message.content !== 'string')
        return message;
      const content = shortenNameLists(message.content);
      if (content === message.content) return message;
      changed = true;
      return { ...message, content };
    });
    return changed ? { messages } : undefined;
  });
}
