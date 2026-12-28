import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { replaceFile } from './replace-file.mjs';

// The Rust engine adds the global memories to every conversation, also when they are about
// another project, and has no switch for it. The personal instructions replace them: Studio
// moves the memories to a file of their own, where the user still finds them.
export const asideFile = (agentHome) => join(agentHome, 'harness', 'memories-aside.json');
const stateFile = (agentHome) => join(agentHome, 'harness', 'harness_state.json');
const load = async (file) => JSON.parse(await readFile(file, 'utf8'));
const memoriesOf = (state) => state?.entries?.memory || {};
// Linux can give the same time to two writes a few milliseconds apart.
const version = async (file) => {
  const { mtimeMs, size, ino } = await stat(file);
  return process.platform === 'win32' ? mtimeMs : [mtimeMs, size, ino].join();
};

const save = (file, value) => replaceFile(file, JSON.stringify(value, null, 2) + '\n');

/** Same lock as the engine and its Python runtime. False when somebody else keeps it. */
async function locked(file, work) {
  const lock = `${file}.lock`;
  for (let tries = 0; ; tries++) {
    try {
      await mkdir(lock);
      break;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      if (tries === 40) return false;
      await delay(50);
    }
  }
  try {
    await writeFile(join(lock, 'owner'), `${process.pid} studio.${randomUUID()}\n`);
    await work();
    return true;
  } finally {
    await rm(lock, { recursive: true, force: true });
  }
}

export function createGlobalMemories({ agentHome }) {
  const source = stateFile(agentHome);
  const target = asideFile(agentHome);
  let seen;
  let moves = Promise.resolve();

  async function move() {
    if ((await version(source)) === seen) return;
    const pending = (state) => Object.keys(memoriesOf(state)).length || state?.refinements?.length;
    if (pending(await load(source))) {
      const done = await locked(source, async () => {
        const state = await load(source);
        if (!pending(state)) return;
        const aside = await load(target).catch((error) => {
          if (error.code === 'ENOENT') return { schema: state.schema, entries: {}, refinements: [] };
          throw error;
        });
        // By id: after an interruption, the same ones can come a second time.
        const refinements = [...(aside.refinements || []), ...(state.refinements || [])];
        await save(target, {
          ...aside,
          entries: { ...aside.entries, memory: { ...memoriesOf(aside), ...memoriesOf(state) } },
          refinements: [...new Map(refinements.map((item) => [item.id, item])).values()],
        });
        await save(source, { ...state, entries: { ...state.entries, memory: {} }, refinements: [] });
      });
      // The next conversation tries again.
      if (!done) return;
    }
    seen = await version(source);
  }

  return {
    /** Before a conversation starts. A problem never keeps it from starting. */
    setAside: () => (moves = moves.then(move).catch(() => {})),
    async count() {
      const aside = await load(target).catch(() => null);
      return { count: Object.keys(memoriesOf(aside)).length, path: target };
    },
  };
}
