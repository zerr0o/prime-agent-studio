import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { HttpError } from './store.mjs';

// Work from the complete saved branch, never from a truncated UI page or a live run id.
export function finalAnswers(messages) {
  const answers = new Map();
  let last;
  function finish() {
    if (last?.id && last.text?.trim() && !last.error && !last.streaming && !last.tools?.length &&
        ['', 'stop', 'end_turn', 'complete', 'completed', 'success', 'stop_or_tool_use', 'tool_use_or_stop'].includes(last.stopReason || ''))
      answers.set(last.id, last);
    last = null;
  }
  for (const message of messages) {
    if (message.role === 'user') finish();
    if (message.role === 'assistant') last = message;
  }
  finish();
  return answers;
}

const key = (sessionId, messageId) => JSON.stringify([sessionId, messageId]);
export function createVotes(dataDir) {
  const file = join(dataDir, 'answer-votes.json');
  let loaded, writes = Promise.resolve();
  function rows() {
    return loaded ||= readFile(file, 'utf8').then((text) => new Map(JSON.parse(text).map((r) => [key(r.sessionId, r.messageId), r])))
      .catch((e) => { if (e.code === 'ENOENT') return new Map(); loaded = null; throw e; });
  }
  return {
    async decorate(history, page) {
      const saved = await rows(), finals = finalAnswers(history.messages);
      return page.map((m) => finals.has(m.id) ? { ...m, feedback: { sessionId: history.id, messageId: m.id,
        value: saved.get(key(history.id, m.id))?.value || null } } : m);
    },
    async agents(data) {
      const saved = await rows();
      return { ...data, agents: data.agents.map((a) => {
        if (!a.answer || !['completed', 'saved'].includes(a.status)) return a;
        return { ...a, feedback: { sessionId: a.sessionId, messageId: a.answer.id,
          value: saved.get(key(a.sessionId, a.answer.id))?.value || null } };
      }) };
    },
    async set({ sessionId, messageId, value, rootId, agentId, cwd }, { store, inspector, projectId }) {
      if (![null, 'up', 'down'].includes(value) || typeof messageId !== 'string' || typeof sessionId !== 'string')
        throw new HttpError(400, 'Invalid vote');
      let answer, project;
      if (agentId) {
        const data = await inspector.inspect(cwd, rootId);
        const a = data.agents.find((a) => !a.root && a.id === agentId && a.sessionId === sessionId);
        if (a?.answer?.id === messageId && ['saved', 'completed'].includes(a.status)) answer = a.answer;
        project = cwd;
      } else {
        const history = await store.history(sessionId);
        answer = finalAnswers(history.messages).get(messageId);
        project = history.worktreeProjectCwd || history.cwd;
      }
      if (!answer) throw new HttpError(409, 'Final answer unavailable');
      const id = key(sessionId, messageId), projectKey = projectId(project);
      const save = writes.then(async () => {
        const next = new Map(await rows());
        if (value === null) next.delete(id);
        else next.set(id, { sessionId, messageId, value, provider: answer.provider || 'unknown', model: answer.model || 'unknown',
          project: projectKey, source: agentId ? 'child' : 'main', day: new Date().toISOString().slice(0, 10) });
        await mkdir(dataDir, { recursive: true });
        await writeFile(file + '.tmp', JSON.stringify([...next.values()]), 'utf8');
        await rename(file + '.tmp', file);
        loaded = Promise.resolve(next);
        return { value };
      });
      writes = save.catch(() => {});
      return save;
    },
    async summary({ from, to, project }) {
      const models = new Map();
      for (const r of (await rows()).values()) {
        if (r.day < from || r.day > to || (project && r.project !== project)) continue;
        const key = `${r.provider}/${r.model}`;
        const row = models.get(key) || { key, up: 0, down: 0, main: 0, child: 0 };
        row[r.value]++; row[r.source]++;
        models.set(key, row);
      }
      return [...models.values()].map((r) => ({ ...r, positive: r.up / (r.up + r.down) }))
        .sort((a, b) => b.positive - a.positive || b.up - a.up || a.key.localeCompare(b.key));
    },
  };
}
