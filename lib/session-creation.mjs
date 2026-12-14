import { randomUUID } from 'node:crypto';
import { HttpError } from './store.mjs';

export function createSessionGate({ store, runs, pushEvent }) {
  const pending = new Map();
  const mode = async () => (await store.getStudioPreferences()).agentSessionCreation;
  const active = (run) => run.status === 'running' && !run.finished;
  return {
    async authorize({ sessionId, name, prompt }, signal) {
      const policy = await mode();
      if (policy !== 'ask') return policy === 'allow';
      const run = sessionId && [...runs.values()].find((r) => r.sessionId === sessionId && active(r));
      if (!run || signal.aborted) return false;
      const id = `session-create-${randomUUID()}`;
      const request = {
        id,
        method: 'confirm',
        status: 'pending',
        title:
          run.browserLanguage === 'en'
            ? 'Allow the agent to start a new conversation?'
            : 'Autoriser l’agent à démarrer une nouvelle conversation ?',
        message: [name, prompt].filter(Boolean).join(' — '),
      };
      const approved = await new Promise((resolve) => {
        const cancel = () => finish(null);
        function finish(answer) {
          if (!pending.delete(id)) return;
          clearTimeout(timer);
          signal.removeEventListener('abort', cancel);
          resolve(answer === true);
          if (!run.finished)
            pushEvent(run, {
              kind: 'interaction',
              request: {
                ...request,
                status: answer === null ? 'cancelled' : 'answered',
                answer,
              },
            });
        }
        const timer = setTimeout(cancel, 120000);
        signal.addEventListener('abort', cancel, { once: true });
        pending.set(id, { run, finish });
        pushEvent(run, { kind: 'interaction', request });
      });
      return approved && (await mode()) === 'ask' && active(run) && !signal.aborted;
    },
    respond(run, { id, response }) {
      const entry = pending.get(id);
      if (entry?.run !== run || !active(run)) throw new HttpError(409, 'Approval expired.');
      entry.finish(response?.cancelled ? null : response?.confirmed === true);
      return { answered: true };
    },
    revoke(run) {
      for (const entry of pending.values()) if (!run || entry.run === run) entry.finish(null);
    },
  };
}
