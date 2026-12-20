import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, appendFile, rm } from 'node:fs/promises';
import { join, dirname, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { createStore } from '../lib/store.mjs';

export async function sessionFixture(t, prefix) {
  const root = await mkdtemp(join(tmpdir(), prefix));
  t.after(async () => {
    assert.equal(dirname(root), resolve(tmpdir()));
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  });
  const options = {
    sessionDir: join(root, 'sessions'),
    dataDir: join(root, 'data'),
    initialCwd: join(root, 'Alpha'),
  };
  await Promise.all([options.sessionDir, options.initialCwd].map((p) => mkdir(p)));
  const file = join(options.sessionDir, 'session.jsonl');
  await writeFile(file, JSON.stringify({ type: 'session', id: 'session', cwd: options.initialCwd }) + '\n');
  let previous = null;
  async function append(id, role = 'assistant', extra = {}) {
    await appendFile(
      file,
      JSON.stringify({
        type: 'message',
        id,
        parentId: previous,
        message: { role, content: id, stopReason: 'stop', ...extra },
      }) + '\n',
    );
    previous = id;
  }
  await append('initial');
  const store = createStore(options);
  return { root, options, file, append, store };
}
