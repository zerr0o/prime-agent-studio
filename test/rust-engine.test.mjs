import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { DaemonClient } from '../lib/daemon-client.mjs';
import { readRustEdges, supportedThinking } from '../lib/rust-engine.mjs';
import { hiddenSkill, prepareRustPackage } from '../lib/rust-package.mjs';
import { agentEnvironment, discoverCli } from '../lib/agent.mjs';

const hello = { type: 'daemon_hello', supervisorPid: 42, serverCapabilities: ['queue_message_mutation'] };
/** A daemon that greets, then lets the test answer each command. */
async function daemon(t, answer) {
  const socketPath =
    process.platform === 'win32' ? `\\\\.\\pipe\\studio-test-${randomUUID()}` : join(tmpdir(), `${randomUUID()}.sock`);
  const received = [];
  const server = createServer((socket) => {
    socket.on('error', () => {});
    socket.write(JSON.stringify(hello) + '\n');
    let buffer = '';
    socket.on('data', (chunk) => {
      buffer += chunk;
      for (let end; (end = buffer.indexOf('\n')) !== -1; buffer = buffer.slice(end + 1)) {
        const envelope = JSON.parse(buffer.slice(0, end));
        received.push(envelope);
        answer?.(envelope, socket);
      }
    });
  });
  await new Promise((resolve) => server.listen(socketPath, resolve));
  const client = new DaemonClient(socketPath);
  t.after(() => {
    client.close();
    server.close();
  });
  await client.connect();
  return { client, received, server };
}
const reply = (socket, envelope, extra) =>
  socket.write(
    JSON.stringify({ type: 'response', id: envelope.id, command: envelope.command.type, success: true, ...extra }) + '\n',
  );

test('daemon client: greeting, v7 envelope, data and refusals', async (t) => {
  const { client, received } = await daemon(t, (envelope, socket) =>
    envelope.command.type === 'get_state'
      ? reply(socket, envelope, { data: { sessionId: 'a' } })
      : reply(socket, envelope, { success: false, error: 'Refused', errorInfo: { code: 'session_recovering' } }),
  );
  assert.equal((await client.waitForHello()).supervisorPid, 42);
  assert.equal(client.supportsServerCapability('queue_message_mutation'), true);
  assert.equal(client.supportsServerCapability('other'), false);
  assert.deepEqual(await client.call({ type: 'get_state', activeSessionId: 's' }), { sessionId: 'a' });
  const [envelope] = received;
  assert.deepEqual(envelope.protocol, { name: 'prime-agent.daemon', version: 7 });
  assert.equal(envelope.clientId, client.protocolClientId);
  assert.equal(envelope.command.id, envelope.id);
  await assert.rejects(client.call({ type: 'abort' }), { message: 'Refused', code: 'session_recovering' });
});

test('daemon client: split and grouped frames, UTF-8 cut in the middle', async (t) => {
  const { client } = await daemon(t, async (envelope, socket) => {
    const event = Buffer.from(JSON.stringify({ type: 'session_event', event: { text: 'été 🚀' } }) + '\n');
    const cut = event.indexOf('🚀') + 2;
    socket.write(event.subarray(0, cut));
    await new Promise((resolve) => setTimeout(resolve, 20));
    socket.write(Buffer.concat([event.subarray(cut), event, Buffer.from('pas du JSON\n')]));
    reply(socket, envelope);
  });
  const seen = [];
  client.onMessage((message) => message.type === 'session_event' && seen.push(message.event.text));
  client.onMessage(() => {
    throw new Error('One observer never stops the others.');
  });
  await client.call({ type: 'prompt' });
  assert.deepEqual(seen, ['été 🚀', 'été 🚀']);
});

test('daemon client: a lost connection fails pending requests, a slow answer times out', async (t) => {
  const { client } = await daemon(t, (envelope, socket) => envelope.command.type === 'kill' && socket.destroy());
  await assert.rejects(client.request({ type: 'slow' }, 30), /did not answer/);
  let closes = 0;
  client.onClose(() => closes++);
  const waiting = client.request({ type: 'wait_for_headless_completion' }, 0);
  await Promise.all([assert.rejects(waiting), assert.rejects(client.request({ type: 'kill' }))]);
  assert.equal(closes, 1);
  await assert.rejects(client.request({ type: 'get_state' }));
  await assert.rejects(new DaemonClient(client.socketPath + '-absent').connect(500));
});

test('thinking levels follow the engine rule', () => {
  assert.deepEqual(supportedThinking({ reasoning: false }), ['off']);
  assert.deepEqual(supportedThinking({ reasoning: true }), ['off', 'minimal', 'low', 'medium', 'high']);
  assert.deepEqual(
    supportedThinking({ reasoning: true, thinkingLevelMap: { off: null, minimal: null, xhigh: 'xhigh', max: null } }),
    ['low', 'medium', 'high', 'xhigh'],
  );
});

test('Rust binary: discovered without a JavaScript package, launched without Studio hooks', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'studio-rust-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const engine = async (name, version, file) => {
    await mkdir(join(root, name), { recursive: true });
    await writeFile(join(root, name, 'package.json'), JSON.stringify({ name: 'prime-agent', version }));
    await writeFile(join(root, name, file), '');
    return join(root, name, file);
  };
  const rust = await engine('rust', '0.10.10', 'prime-agent.exe');
  assert.deepEqual(discoverCli(rust), {
    path: rust,
    launchPath: rust,
    node: false,
    packageDir: null,
    rustDir: join(root, 'rust'),
    version: '0.10.10',
  });
  const typescript = discoverCli(await engine('ts', '0.9.8', 'cli.js'));
  assert.equal(typescript.packageDir, join(root, 'ts'));
  assert.equal(typescript.rustDir, undefined);

  const env = { PATH: 'bin', NODE_OPTIONS: '--max-old-space-size=4096', PRIME_AGENT_KERNEL_PYTHON: 'python' };
  const hooked = agentEnvironment({ env, agentHome: 'home', sessionDir: 'sessions' });
  assert.match(hooked.NODE_OPTIONS, /windows-hidden\.cjs/);
  const plain = agentEnvironment({ env: hooked, agentHome: 'home', sessionDir: 'sessions', hooks: false });
  assert.equal(plain.NODE_OPTIONS, '--max-old-space-size=4096');
  assert.equal(plain.PRIME_AGENT_KERNEL_PYTHON, undefined);
  assert.equal(plain.PRIME_AGENT_CODING_AGENT_DIR, 'home');
  assert.equal(plain.PRIME_AGENT_SESSION_DIR, 'sessions');
});

test('engine package: the files of the engine plus the skill of Studio, rebuilt when one of them changes', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'studio-package-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const rustDir = join(root, 'engine');
  await mkdir(join(rustDir, 'skills', 'edit', '__pycache__'), { recursive: true });
  const cli = { path: join(rustDir, 'prime-agent.exe'), rustDir, version: '0.10.10' };
  for (const [name, text] of [
    ['prime-agent.exe', 'binary'],
    ['package.json', '{"version":"0.10.10"}'],
    ['skills/edit/SKILL.md', 'one'],
    ['skills/edit/__pycache__/edit.pyc', 'cache'],
  ])
    await writeFile(join(rustDir, name), text);
  const before = await readdir(rustDir, { recursive: true });

  const target = await prepareRustPackage({ cli, root });
  assert.deepEqual((await readdir(target)).sort(), ['package.json', 'skills', 'studio-package']);
  assert.deepEqual(await readdir(join(target, 'skills', 'edit')), ['SKILL.md']);
  assert.match(await readFile(join(target, 'skills/prime-studio/src/prime_studio/__init__.py'), 'utf8'), /_rlm\._spawn = _spawn/);
  assert.deepEqual(await readdir(rustDir, { recursive: true }), before);

  const { mtimeMs } = await stat(join(target, 'studio-package'));
  assert.equal(await prepareRustPackage({ cli, root }), target);
  assert.equal((await stat(join(target, 'studio-package'))).mtimeMs, mtimeMs, 'the same package is kept');
  // Another version may bring other skills: nothing of the previous one stays.
  await rm(join(rustDir, 'skills', 'edit'), { recursive: true });
  await mkdir(join(rustDir, 'skills', 'artifact'));
  await prepareRustPackage({ cli: { ...cli, version: '0.10.11' }, root });
  assert.deepEqual((await readdir(join(target, 'skills'))).sort(), ['artifact', 'prime-studio']);

  await assert.rejects(prepareRustPackage({ cli: { ...cli, version: '0.10.12', rustDir: join(root, 'absent') }, root }));
  assert.deepEqual(await readdir(join(root, '.local')), ['rust-package'], 'a failure keeps the previous package');
});

test('hidden skill: same skill, out of the prompt, with the folder of the original', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'studio-hidden-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const folder = join(root, 'skills', 'notes');
  const path = join(folder, 'SKILL.md');
  await mkdir(folder, { recursive: true });
  await writeFile(path, '\uFEFF---\r\nname: notes\r\ndisable-model-invocation: false\r\ndescription: "a: b"\r\n---\r\n\r\nRead ./guide.md\r\n---\r\nEnd\r\n');
  const file = await hiddenSkill({ name: 'notes', path, root });
  assert.equal(
    await readFile(file, 'utf8'),
    `---\nname: notes\ndescription: "a: b"\ndisable-model-invocation: true\n---\n\nThis skill is installed in ${folder}: its relative paths start there.\n\n\nRead ./guide.md\n---\nEnd\n`,
  );
  const { mtimeMs } = await stat(file);
  assert.equal(await hiddenSkill({ name: 'notes', path, root }), file);
  assert.equal((await stat(file)).mtimeMs, mtimeMs);
  // A skill with Python: its module is not loaded in this conversation.
  await mkdir(join(folder, 'src'));
  await writeFile(join(folder, 'pyproject.toml'), '');
  await hiddenSkill({ name: 'notes', path, root });
  assert.ok((await readFile(file, 'utf8')).includes(`sys.path.insert(0, ${JSON.stringify(join(folder, 'src'))})`));
  // Two skills of the same name, in two places.
  const other = join(root, 'project', 'notes', 'SKILL.md');
  await mkdir(join(root, 'project', 'notes'), { recursive: true });
  await writeFile(other, '---\nname: notes\ndescription: x\n---\nOther\n');
  assert.notEqual(await hiddenSkill({ name: 'notes', path: other, root }), file);
});

test('delegations: verbatim Windows paths, renames, deletions and other folders', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'studio-ledger-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const sessions = join(home, 'sessions');
  await mkdir(join(home, 'rlm-ledger'));
  await mkdir(sessions);
  const file = async (name) => {
    await writeFile(join(sessions, name), '{}\n');
    return join(sessions, name);
  };
  const [parent, kept, deleted] = await Promise.all(['p.jsonl', 'kept.jsonl', 'deleted.jsonl'].map(file));
  const verbatim = (path) => (process.platform === 'win32' ? `\\\\?\\${path}` : path);
  const spawn = (child, name) => ({ op: 'spawn', childId: `sub-${name}`, parent: verbatim(parent), child: verbatim(child), depth: 1, name });
  const ledger = (name, rows, tail = '') =>
    writeFile(join(home, 'rlm-ledger', name), rows.map((row) => JSON.stringify(row)).join('\n') + '\n' + tail);
  await ledger(
    'ours.jsonl',
    [
      { op: 'meta', sessionsDir: verbatim(sessions) },
      spawn(kept, 'avant'),
      spawn(deleted, 'supprime'),
      spawn(join(sessions, 'missing.jsonl'), 'absent'),
      { op: 'rename', child: verbatim(kept), name: 'après' },
      { op: 'delete', child: verbatim(deleted) },
    ],
    '{"op":"spawn","chi',
  );
  await ledger('other.jsonl', [{ op: 'meta', sessionsDir: join(home, 'ailleurs') }, spawn(deleted, 'etranger')]);
  const edges = await readRustEdges(home, sessions);
  assert.deepEqual(
    edges.map(({ name, child, parent: from }) => ({ name, child, from })),
    [{ name: 'après', child: kept, from: parent }],
  );
  assert.deepEqual(await readRustEdges(join(home, 'nowhere'), sessions), []);
});
