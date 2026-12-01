import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../../server.mjs';

export async function createScrollStudio(prefix) {
  const root = await mkdtemp(join(tmpdir(), prefix));
  const cwd = join(root, 'project');
  await mkdir(cwd);
  const stream = {};
  const gate = new Promise((resolve) => {
    stream.finish = resolve;
  });
  const runtime = {
    getStatus: async () => ({ available: true, version: 'fixture' }),
    getModels: async () => ({
      models: [{ id: 'fixture/demo', name: 'Demo', provider: 'fixture' }],
      default: { model: 'fixture/demo' },
    }),
    async start({ onEvent }) {
      stream.emit = (delta) => onEvent({ kind: 'text', delta });
      onEvent({ kind: 'message_start', role: 'assistant' });
      stream.emit(
        Array.from({ length: 60 }, (_, i) => `Paragraphe ${i} : contenu de la réponse en cours.\n\n`).join(''),
      );
      return { done: gate.then(() => ({ status: 'completed', code: 0 })), cancel: stream.finish };
    },
    async close() {
      stream.finish();
    },
  };
  const app = createApp({
    runtime,
    initialCwd: cwd,
    sessionDir: join(root, 'sessions'),
    agentHome: join(root, 'agent'),
    dataDir: join(root, 'data'),
  });
  await app.store.project({ cwd });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const fixture = {
    cwd,
    url: `http://127.0.0.1:${app.server.address().port}`,
    async close() {
      await app.close();
      await rm(root, { recursive: true, force: true, maxRetries: 5 });
    },
  };
  return { root, cwd, app, fixture, stream };
}
