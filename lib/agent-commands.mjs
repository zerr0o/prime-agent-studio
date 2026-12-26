// The commands that the agents of a conversation run, for the Activity panel.

// A shorter one is over before anybody could read its name.
const SHOWN_AFTER = 3000;
const ENDED_KEPT = 10;

export function createAgentCommands() {
  const known = new Map();
  let signature = '[]';
  return {
    /** Takes the rows of the engine, each with its agent. Returns the new list, or null without a change. */
    update(rows) {
      const listed = new Set(rows.map(({ id }) => id));
      // Its agent left, and the output of the command with it.
      for (const id of known.keys()) if (!listed.has(id)) known.delete(id);
      for (const row of rows)
        if (known.has(row.id) || (row.status === 'running' && row.durationMs >= SHOWN_AFTER)) known.set(row.id, row);
      const ended = [...known.values()].filter(({ status }) => status !== 'running');
      for (const { id } of ended.slice(0, -ENDED_KEPT)) known.delete(id);
      const next = JSON.stringify([...known.values()].map(({ id, status }) => [id, status]));
      if (next === signature) return null;
      signature = next;
      return [...known.values()].map(({ id, agent, command, startedAt, status, exitCode, durationMs }) => ({
        id,
        ...(agent ? { agent } : {}),
        command,
        startedAt,
        running: status === 'running',
        ...(status === 'running' ? {} : { exitCode, durationMs }),
      }));
    },
    /** The session of the engine whose agent runs a command. */
    owner: (id) => known.get(id)?.activeSessionId,
  };
}
