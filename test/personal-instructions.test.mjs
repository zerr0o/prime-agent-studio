import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, open, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createPersonalInstructions } from '../lib/personal-instructions.mjs';
import { createGlobalMemories } from '../lib/global-memories.mjs';

async function home(t) {
  const agentHome = await mkdtemp(join(tmpdir(), 'studio-instructions-'));
  t.after(() => rm(agentHome, { recursive: true, force: true }));
  return agentHome;
}

test('personal instructions: written where the engine reads them, removed when empty', async (t) => {
  const agentHome = await home(t);
  const store = createPersonalInstructions({ agentHome });
  const file = join(agentHome, 'AGENTS.md');
  const empty = await store.read();
  assert.deepEqual([empty.text, empty.path], ['', file]);

  const first = await store.write({
    text: '  Réponds en français.\r\nPas de jargon.  ',
    revision: empty.revision,
  });
  assert.equal(first.text, 'Réponds en français.\nPas de jargon.');
  assert.equal(await readFile(file, 'utf8'), 'Réponds en français.\nPas de jargon.\n');
  await assert.rejects(store.write({ text: 'Autre fenêtre', revision: empty.revision }), { status: 409 });

  // Two saves at once: the second one does not overwrite the first without knowing.
  const [one, two] = await Promise.allSettled(
    ['Un', 'Deux'].map((text) => store.write({ text, revision: first.revision })),
  );
  assert.equal(one.value.text, 'Un');
  assert.equal(two.reason.status, 409);

  for (const body of [
    {},
    { text: 'x' },
    { text: 1, revision: 'a' },
    { text: 'x'.repeat(50001), revision: 'a' },
    undefined,
  ])
    await assert.rejects(store.write(body), { status: 400 });
  await store.write({ text: ' \n ', revision: one.value.revision });
  assert.deepEqual(await readdir(agentHome), []);
});

test('personal instructions: saved although another program often reads the file', async (t) => {
  const store = createPersonalInstructions({ agentHome: await home(t) });
  let { revision, path } = await store.write({ text: 'Règle 0', revision: (await store.read()).revision });
  let reading = true;
  t.after(() => (reading = false));
  const reader = (async () => {
    while (reading) {
      const file = await open(path, 'r').catch(() => null);
      await delay(15);
      await file?.close();
      await delay(5);
    }
  })();
  for (let index = 1; index <= 8; index++)
    ({ revision } = await store.write({ text: `Règle ${index}`, revision }));
  reading = false;
  await reader;
  assert.equal((await store.read()).text, 'Règle 8');
});

test('personal instructions: an existing CLAUDE.md is edited in place, never shadowed', async (t) => {
  const agentHome = await home(t);
  const store = createPersonalInstructions({ agentHome });
  const file = join(agentHome, 'CLAUDE.md');
  await writeFile(file, '\uFEFFMes règles\n');
  const { text, path, revision } = await store.read();
  assert.deepEqual([text, path], ['Mes règles', file]);
  await store.write({ text: 'Mes nouvelles règles', revision });
  assert.deepEqual(await readdir(agentHome), ['CLAUDE.md']);
  await writeFile(join(agentHome, 'AGENTS.md'), 'Prioritaire');
  assert.equal((await store.read()).text, 'Prioritaire');
});

test('global memories: moved aside with their refinements, everything else stays', async (t) => {
  const agentHome = await home(t);
  const folder = join(agentHome, 'harness');
  const source = join(folder, 'harness_state.json');
  const memories = createGlobalMemories({ agentHome });
  await memories.setAside();
  assert.deepEqual(await readdir(agentHome), [], 'nothing to do without a harness');

  await mkdir(folder);
  const state = (memory, refinements = []) => ({
    schema: 1,
    entries: { prompt: { rule: { title: 'Rule' } }, memory, skill: { tool: {} }, subagent: {} },
    refinements,
  });
  const write = (value) => writeFile(source, JSON.stringify(value));
  const read = async (name) => JSON.parse(await readFile(join(folder, name), 'utf8'));
  await write(state({ a: { title: 'A' }, b: { title: 'B' } }, [{ id: 'r1' }]));
  await Promise.all([memories.setAside(), memories.setAside()]);
  assert.deepEqual(await read('harness_state.json'), state({}));
  assert.deepEqual((await read('memories-aside.json')).entries.memory, {
    a: { title: 'A' },
    b: { title: 'B' },
  });
  assert.deepEqual(await memories.count(), { count: 2, path: join(folder, 'memories-aside.json') });

  const { mtimeMs } = await stat(source);
  await memories.setAside();
  assert.equal((await stat(source)).mtimeMs, mtimeMs, 'an unchanged file is not written again');

  // Written later by an agent: it joins the others, and the newest version wins.
  await write(state({ b: { title: 'B2' }, c: { title: 'C' } }, [{ id: 'r2' }]));
  await memories.setAside();
  const aside = await read('memories-aside.json');
  assert.deepEqual(aside.entries.memory, { a: { title: 'A' }, b: { title: 'B2' }, c: { title: 'C' } });
  assert.deepEqual(aside.refinements, [{ id: 'r1' }, { id: 'r2' }]);
  assert.deepEqual((await readdir(folder)).sort(), ['harness_state.json', 'memories-aside.json']);
});

test('global memories: a doubt leaves both files as they are', async (t) => {
  const agentHome = await home(t);
  const folder = join(agentHome, 'harness');
  await mkdir(folder);
  const source = join(folder, 'harness_state.json');
  const full = JSON.stringify({ schema: 1, entries: { memory: { a: {} } }, refinements: [] });
  await writeFile(source, '{ broken');
  await createGlobalMemories({ agentHome }).setAside();
  assert.equal(await readFile(source, 'utf8'), '{ broken');

  await writeFile(source, full);
  await writeFile(join(folder, 'memories-aside.json'), 'broken');
  await createGlobalMemories({ agentHome }).setAside();
  assert.equal(await readFile(source, 'utf8'), full, 'never removed before they are safe elsewhere');
  assert.equal(await readFile(join(folder, 'memories-aside.json'), 'utf8'), 'broken');

  // Another program is writing: the next conversation tries again.
  await rm(join(folder, 'memories-aside.json'));
  await mkdir(`${source}.lock`);
  const memories = createGlobalMemories({ agentHome });
  await memories.setAside();
  assert.equal(await readFile(source, 'utf8'), full);
  await rm(`${source}.lock`, { recursive: true });
  await memories.setAside();
  assert.equal((await memories.count()).count, 1);
});
