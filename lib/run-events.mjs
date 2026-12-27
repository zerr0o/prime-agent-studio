// The events of a run, kept for the pages that open it later or come back to it.
const LIMIT = 16 * 1024 * 1024;

export function createRunEvents(limit = LIMIT) {
  const kept = [];
  const outputs = new Map();
  let seq = 0;
  let bytes = 0;
  let lost = 0;
  function remove(index) {
    const [entry] = kept.splice(index, 1);
    bytes -= entry.bytes;
    return entry;
  }
  return {
    add(event) {
      const { kind, id } = event;
      // The output of a tool comes whole each time: only the last one is of use.
      if (kind === 'tool_update' || kind === 'tool_end') {
        if (outputs.has(id)) remove(kept.lastIndexOf(outputs.get(id)));
        outputs.delete(id);
      }
      const item = { ...event, seq: ++seq };
      const wire = `id: ${seq}\ndata: ${JSON.stringify(item)}\n\n`;
      const entry = { item, wire, bytes: Buffer.byteLength(wire) };
      kept.push(entry);
      bytes += entry.bytes;
      if (kind === 'tool_update') outputs.set(id, entry);
      while (bytes > limit && kept.length > 1) {
        const oldest = remove(0);
        lost = oldest.item.seq;
        if (outputs.get(oldest.item.id) === oldest) outputs.delete(oldest.item.id);
      }
      return entry;
    },
    messages: () => kept.flatMap(({ item }) => (item.kind === 'message' ? [item.message] : [])),
    /**
     * What came after `after`. When a part of it is gone, or it is larger than `most`, the rest starts
     * with an answer of the agent, whose time is `from`: the saved conversation holds everything before
     * it. Not with a message of the user: one that waited its turn has the time it was written at.
     */
    since(after, most = Infinity) {
      const missed = kept.filter(({ item }) => item.seq > after);
      const starts = ({ item }) => item.kind === 'message_start' && item.role === 'assistant';
      const answers = ({ item }) => item.kind === 'message' && item.message.role === 'assistant';
      // The last whole answer, and what follows it.
      const last = kept.slice(0, Math.max(kept.findLastIndex(answers), 0)).findLastIndex(starts);
      const shortened = kept[last]?.item.seq > after && missed.reduce((sum, entry) => sum + entry.bytes, 0) > most;
      if (after >= lost && !shortened) return { truncated: false, entries: missed };
      const first = shortened ? last : kept.findIndex(starts);
      const entries = first < 0 ? [] : kept.slice(first);
      return { truncated: true, from: entries.find(answers)?.item.message.timestamp ?? null, entries };
    },
  };
}
