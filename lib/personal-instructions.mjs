import { createHash } from 'node:crypto';
import { mkdir, readFile, realpath, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { formatMessage as tr } from '../public/i18n-core.js';
import { replaceFile } from './replace-file.mjs';
import { HttpError } from './store.mjs';

// Both engines read the first of these files in the agent folder, for every conversation and
// every sub-agent, before the files of the project.
const NAMES = ['AGENTS.md', 'CLAUDE.md'];
const LIMIT = 50000;
const revisionOf = (text) => createHash('sha256').update(text).digest('hex').slice(0, 16);

/** The rules of the user for all projects, in the file that the engine reads. */
export function createPersonalInstructions({ agentHome }) {
  let writes = Promise.resolve();
  async function read() {
    for (const name of NAMES) {
      const path = join(agentHome, name);
      try {
        const text = (await readFile(path, 'utf8'))
          .replace(/^\uFEFF/, '')
          .replace(/\r\n/g, '\n')
          .trim();
        return { text, path, revision: revisionOf(text) };
      } catch (error) {
        if (error.code !== 'ENOENT')
          throw new HttpError(500, tr('instructions.unreadable', { value1: path }));
      }
    }
    return { text: '', path: join(agentHome, NAMES[0]), revision: revisionOf('') };
  }
  async function write({ text, revision } = {}) {
    if (
      typeof text !== 'string' ||
      text.length > LIMIT ||
      text.includes('\0') ||
      typeof revision !== 'string'
    )
      throw new HttpError(400, tr('server.demande_invalide'));
    const current = await read();
    if (current.revision !== revision)
      throw new HttpError(409, tr('server.ces_reglages_ont_change_dans_une_autre_fenetre_rechargez_les_ava'));
    const next = text.replace(/\r\n/g, '\n').trim();
    if (!next) await rm(current.path, { force: true });
    else {
      const target = await realpath(current.path).catch(() => current.path);
      await mkdir(dirname(target), { recursive: true });
      await replaceFile(target, next + '\n');
    }
    return read();
  }
  return {
    read,
    write(body) {
      const operation = writes.catch(() => {}).then(() => write(body));
      writes = operation;
      return operation;
    },
  };
}
