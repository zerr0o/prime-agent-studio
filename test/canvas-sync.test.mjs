import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCanvasStore } from '../lib/canvas-store.mjs';
import { cleanShared, createCanvasSync } from '../public/canvas-sync.js';
import { pathKey, validateCanvas } from '../public/canvas-layout.js';

const A = 'C:\\Projets\\Atelier';
const B = 'C:\\Projets\\Boutique';
const talk = (sessionId, x = 0, y = 0, cwd = A) => ({
  id: `i-${sessionId}`, type: 'conversation', tool: null, cwd, sessionId, nonce: null, execCwd: null, gen: null,
  title: sessionId, x, y, w: 864, h: 1050,
});
const toolItem = (tool, x, y, cwd = '') => ({ ...talk('x', x, y, cwd), id: `i-${tool}`, type: 'tool', sessionId: null, tool, title: '', w: 560, h: 740 });
const layout = (projects, items) => ({
  version: 1, open: true, camera: { cx: 1, cy: 2, z: 0.5 }, back: null,
  projects: Object.entries(projects).map(([cwd, [x, y]]) => ({ cwd, x, y })), items,
});
const empty = () => layout({}, []);

async function server(t) {
  const dir = await mkdtemp(join(tmpdir(), 'canvas-store-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const clock = { now: 1_000_000 };
  const open = () => createCanvasStore(dir, () => clock.now);
  const it = { dir, clock, store: open(), calls: [], online: true };
  it.restart = () => (it.store = open());
  it.api = async (url, { method = 'GET', body } = {}) => {
    if (!it.online) throw new Error('offline');
    it.calls.push(method);
    const copy = (value) => JSON.parse(JSON.stringify(value));
    if (method === 'PATCH') return copy(await it.store.patch(copy(body)));
    const query = new URL(url, 'http://x').searchParams;
    return copy(await it.store.read({ id: query.get('id'), since: Number(query.get('since')) }));
  };
  return it;
}
/** A device, reduced to its document: the canvas itself is checked in a browser. */
function device(host, doc = empty(), { shared, readOnly = false, seed = null, tools = {} } = {}) {
  const it = { doc: structuredClone(doc), tools: structuredClone(tools), held: false, readOnly };
  it.sync = createCanvasSync({
    api: (...args) => host.api(...args),
    stored: shared,
    read: () => it.doc,
    adopt(next) {
      if (next) it.doc = validateCanvas({ ...next, open: true });
      if (seed && it.sync.vacant && !it.doc.items.length) {
        it.doc = structuredClone(seed);
        it.sync.automatic();
      }
    },
    binding: (id) => it.tools[id],
    bind: (id, { locked, target }) => (it.tools[id] = { locked, target }),
    busy: () => it.held,
    readOnly: () => it.readOnly,
  });
  it.at = (sessionId) => {
    const item = it.doc.items.find((each) => each.sessionId === sessionId || each.tool === sessionId);
    return item && [item.x, item.y];
  };
  it.move = (id, x, y) => Object.assign(it.doc.items.find((each) => each.sessionId === id || each.tool === id), { x, y });
  it.remove = (id) => {
    const item = it.doc.items.find((each) => each.sessionId === id || each.tool === id);
    it.sync.remove(item);
    it.doc.items.splice(it.doc.items.indexOf(item), 1);
  };
  /** Closes it and opens it again, from what it stored. */
  it.reopen = () => device(host, it.doc, { shared: structuredClone(it.sync.record()), readOnly, tools: it.tools });
  return it;
}
const names = ({ doc }) => doc.items.map((item) => item.sessionId || item.tool || item.nonce).sort();
const pc = () => layout({ [A]: [0, 0], [B]: [3000, 0] }, [talk('a1'), talk('a2', 900), talk('b1', 0, 0, B)]);

test('two devices show the same places; the framing, the order and the drafts stay on theirs', async (t) => {
  const host = await server(t), one = device(host, pc());
  one.doc.items.push({ ...talk('draft', 0, 1200), sessionId: null, nonce: 'n1', id: 'i-n1' });
  await one.sync.sync();
  const two = device(host);
  await two.sync.sync();
  assert.deepEqual(names(two), ['a1', 'a2', 'b1']);
  assert.deepEqual(two.doc.projects, one.doc.projects);
  assert.deepEqual([two.at('a2'), two.doc.camera], [[900, 0], { cx: 1, cy: 2, z: 0.5 }]);
  // Brought to the front, zoomed, or titled: nothing to send.
  const { calls } = host, before = calls.length;
  one.doc.items.reverse();
  one.doc.camera.z = 0.2;
  one.doc.items[0].title = 'Another title';
  one.sync.record();
  assert.deepEqual(one.sync.record().pending, {});
  assert.equal(calls.length, before);
  // The draft is shared once it has its session.
  Object.assign(one.doc.items.find((item) => item.nonce), { sessionId: 'a3', nonce: null });
  await one.sync.sync();
  await two.sync.sync();
  assert.deepEqual(two.at('a3'), [0, 1200]);
});

test('each window keeps its last change, whatever the clocks and the order of return', async (t) => {
  const host = await server(t), one = device(host, pc());
  await one.sync.sync();
  const two = device(host);
  await two.sync.sync();
  one.move('a1', 100, 100);
  two.move('a2', 2000, 0);
  await one.sync.sync();
  await two.sync.sync();
  await one.sync.sync();
  for (const each of [one, two]) assert.deepEqual([each.at('a1'), each.at('a2')], [[100, 100], [2000, 0]]);
  // One moved a window offline, two hours ago; two moved it since, then something else happened.
  const real = Date.now;
  t.after(() => (Date.now = real));
  Date.now = () => real() - 7_200_000;
  one.move('a1', -500, 0);
  one.move('b1', 40, 40);
  one.sync.record();
  Date.now = real;
  two.move('a1', 700, 700);
  await two.sync.sync();
  host.clock.now += 1000;
  await one.sync.sync();
  assert.deepEqual([one.at('a1'), one.at('b1')], [[700, 700], [40, 40]]);
  await two.sync.sync();
  assert.deepEqual([two.at('a1'), two.at('b1')], [[700, 700], [40, 40]]);
});

test('a removal is explicit: respected everywhere, never guessed from an absence', async (t) => {
  const host = await server(t), one = device(host, pc());
  await one.sync.sync();
  const two = device(host);
  await two.sync.sync();
  one.remove('a2');
  await one.sync.sync();
  two.move('a2', 5, 5); // It had not heard yet: the removal wins.
  await two.sync.sync();
  assert.deepEqual([names(one), names(two)], [['a1', 'b1'], ['a1', 'b1']]);
  // Put back by the user, it is there for everybody.
  two.doc.items.push(talk('a2', 40, 2000));
  await two.sync.sync();
  await one.sync.sync();
  assert.deepEqual(one.at('a2'), [40, 2000]);
  // A device that lost its document, whole or in part, gets it back and erases nothing.
  two.doc = empty();
  two.sync.record();
  const { length } = host.calls, head = await host.store.head();
  two.sync.check(head); // Nothing new there, but something is missing here.
  assert.equal(host.calls.length, length + 1);
  await two.sync.sync();
  assert.deepEqual(names(two), ['a1', 'a2', 'b1']);
  const reset = device(host);
  await reset.sync.sync();
  await one.sync.sync();
  assert.deepEqual([names(reset), names(one)], [['a1', 'a2', 'b1'], ['a1', 'a2', 'b1']]);
});

test('whichever device comes first, the layout of the computer is kept', async (t) => {
  const phone = () => layout({ [A]: [0, 0] }, [talk('a1', 50, 50), talk('p1', 0, 1100)]);
  // The phone opened first, with nothing: what it placed by itself gives way.
  const host = await server(t), seeded = device(host, empty(), { seed: phone() });
  await seeded.sync.sync();
  assert.deepEqual(names(seeded), ['a1', 'p1']);
  const computer = device(host, pc());
  await computer.sync.sync();
  assert.deepEqual([names(computer), computer.at('a1'), computer.at('a2'), computer.at('b1')], [['a1', 'a2', 'b1', 'p1'], [0, 0], [900, 0], [0, 0]]);
  assert.deepEqual(computer.doc.projects, pc().projects);
  await seeded.sync.sync();
  assert.deepEqual([names(seeded), seeded.at('a1')], [names(computer), [0, 0]]);

  // The phone had a layout of its own: known by both, the first one wins; nothing is lost.
  for (const order of [[phone(), pc()], [pc(), phone()]]) {
    const other = await server(t), [first, second] = order.map((doc) => device(other, doc));
    await first.sync.sync();
    await second.sync.sync();
    await first.sync.sync();
    assert.deepEqual([names(first), names(second)], [['a1', 'a2', 'b1', 'p1'], ['a1', 'a2', 'b1', 'p1']]);
    const at = order[0].items.find((item) => item.sessionId === 'a1');
    assert.deepEqual([first.at('a1'), second.at('a1')], [[at.x, at.y], [at.x, at.y]]);
    assert.deepEqual(first.doc.projects.map((project) => project.cwd).sort(), [A, B]);
  }
});

test('two layouts joined for the first time do not lie over each other: the smaller one moves', async (t) => {
  const host = await server(t), one = device(host, pc());
  await one.sync.sync();
  const C = '/srv/c';
  const two = device(host, layout({ [A]: [0, 0], [C]: [100, 0] }, [talk('a9', 10, 10), talk('c1', 0, 0, C)]));
  await two.sync.sync();
  await one.sync.sync();
  assert.deepEqual(one.doc.projects.slice(0, 2), pc().projects);
  assert.deepEqual([one.at('a1'), one.at('a2'), one.at('b1')], [[0, 0], [900, 0], [0, 0]]);
  const rects = one.doc.items.map((item) => {
    const project = one.doc.projects.find((each) => pathKey(each.cwd) === pathKey(item.cwd));
    return { x: item.x + project.x, y: item.y + project.y, w: item.w, h: item.h };
  });
  for (const a of rects) for (const b of rects)
    if (a !== b) assert.ok(a.x >= b.x + b.w || b.x >= a.x + a.w || a.y >= b.y + b.h || b.y >= a.y + a.h);
});

test('offline, everything goes on, then only what changed here is sent; a held window waits', async (t) => {
  const host = await server(t), one = device(host, pc());
  await one.sync.sync();
  let two = device(host);
  await two.sync.sync();
  host.online = false;
  two.move('b1', 10, 10);
  two.remove('a2');
  await two.sync.sync();
  two = two.reopen();
  assert.deepEqual(names(two), ['a1', 'b1']);
  host.online = true;
  one.move('a1', 1, 1);
  await one.sync.sync();
  two.sync.check(await host.store.head());
  await two.sync.sync();
  await one.sync.sync();
  for (const each of [one, two]) assert.deepEqual([names(each), each.at('a1'), each.at('b1')], [['a1', 'b1'], [1, 1], [10, 10]]);
  // Under the finger, nothing moves until it lets go.
  one.move('a1', 300, 0);
  await one.sync.sync();
  two.held = true;
  two.sync.check(await host.store.head());
  assert.deepEqual(two.at('a1'), [1, 1]);
  two.held = false;
  const { length } = host.calls;
  two.sync.check(await host.store.head());
  await two.sync.sync();
  assert.deepEqual(two.at('a1'), [300, 0]);
  // Up to date: not one more request.
  const now = host.calls.length;
  assert.ok(now > length);
  two.sync.check(await host.store.head());
  assert.equal(host.calls.length, now);
});

test('a consultation only reads', async (t) => {
  const host = await server(t), one = device(host, pc());
  await one.sync.sync();
  const guest = device(host, layout({ [A]: [0, 0] }, [talk('a1', 9, 9)]), { readOnly: true });
  const before = JSON.stringify(await host.store.read({}));
  await guest.sync.sync();
  assert.deepEqual([names(guest), guest.at('a1')], [['a1', 'a2', 'b1'], [0, 0]]);
  guest.move('a1', 77, 77);
  guest.remove('b1');
  assert.equal(guest.sync.record(), undefined);
  await guest.sync.sync();
  assert.deepEqual(host.calls, ['GET', 'PATCH', 'GET', 'GET']);
  assert.equal(JSON.stringify(await host.store.read({})), before);
});

test('a tool travels with the conversation it is tied to, except to one never sent', async (t) => {
  const host = await server(t);
  const target = { projectCwd: A, execCwd: A, sessionId: 'a1', viewRunId: 'r1', viewId: 'conv:v1', nonce: 'n' };
  const tools = { 'tool:roadmap:v1': { locked: true, target }, 'tool:files:v2': { locked: true, target: { ...target, sessionId: null } }, 'tool:media:v3': { locked: false, target: null } };
  const one = device(host, layout({ [A]: [0, 0] }, [talk('a1'), toolItem('tool:roadmap:v1', 900, 0, A), toolItem('tool:files:v2', 900, 800, A), toolItem('tool:media:v3', -700, 0)]), { tools });
  await one.sync.sync();
  const two = device(host);
  await two.sync.sync();
  assert.deepEqual(names(two), ['a1', 'tool:media:v3', 'tool:roadmap:v1']);
  assert.deepEqual(two.tools['tool:roadmap:v1'], { locked: true, target: { projectCwd: A, execCwd: A, sessionId: 'a1' } });
  // Let go there, it floats here too.
  two.tools['tool:roadmap:v1'] = { locked: false, target: null };
  await two.sync.sync();
  await one.sync.sync();
  assert.equal(one.tools['tool:roadmap:v1'].locked, false);
  assert.deepEqual(names(one), ['a1', 'tool:files:v2', 'tool:media:v3', 'tool:roadmap:v1']);
});

test('a window that this version does not have is forgotten on both sides, without a request', async (t) => {
  const host = await server(t), old = 'tool:preferences:p1';
  const one = device(host, pc());
  await one.sync.sync();
  // As left by a Studio that still showed Preferences on the canvas.
  const value = { cwd: '', locked: false, target: null, x: 0, y: 2000, w: 860, h: 740 };
  const file = join(host.dir, 'canvas-layout.json');
  const saved = JSON.parse(await readFile(file, 'utf8'));
  saved.entries[`t:${old}`] = { rev: saved.revision, at: 1, value };
  await writeFile(file, JSON.stringify(saved));
  host.restart();
  const shared = structuredClone(one.sync.record());
  shared.entries[`t:${old}`] = { rev: shared.revision, value };
  shared.pending[`t:${old}`] = { value: { ...value, x: 40 }, at: 1 };
  const two = device(host, { ...one.doc, items: [...one.doc.items, toolItem(old, 0, 2000)] }, { shared });
  two.doc = validateCanvas(two.doc);
  assert.deepEqual(names(two), ['a1', 'a2', 'b1']);
  const before = host.calls.length;
  two.sync.check(await host.store.head());
  await new Promise(setImmediate);
  assert.equal(host.calls.length, before);
  assert.deepEqual(two.tools, {});
  // A new device does not receive it either.
  const three = device(host);
  await three.sync.sync();
  assert.deepEqual(names(three), ['a1', 'a2', 'b1']);
});

test('lost, damaged or restored, the shared file is joined again to what the devices hold', async (t) => {
  const host = await server(t), one = device(host, pc()), file = join(host.dir, 'canvas-layout.json');
  await one.sync.sync();
  const copy = await readFile(file, 'utf8');
  one.move('a1', 60, 60);
  await one.sync.sync();
  await writeFile(file, copy); // An older copy put back.
  host.restart();
  one.doc.items.push(talk('a4', 0, 3000));
  await one.sync.sync();
  assert.deepEqual([names(one), one.at('a1')], [['a1', 'a2', 'a4', 'b1'], [0, 0]]);
  await writeFile(file, copy.slice(0, 90)); // Cut short.
  host.restart();
  await one.sync.sync();
  assert.deepEqual(names(one), ['a1', 'a2', 'a4', 'b1']);
  const two = device(host);
  await two.sync.sync();
  assert.deepEqual(names(two), names(one));
  assert.ok((await readdir(host.dir)).includes('canvas-layout.json.bad'));
  await rm(file);
  host.restart();
  await two.sync.sync();
  assert.deepEqual(names(two), names(one));
});

test('the store refuses what makes no sense, one entry at a time, and stays within its limits', async (t) => {
  const { store } = await server(t), { id } = await store.head();
  const value = cleanShared('s:a1', talk('a1'));
  const send = (changes) => store.patch({ id, since: 0, changes });
  for (const changes of [undefined, {}, [null], Array(1001).fill({})]) await assert.rejects(send(changes), { status: 400 });
  const bad = [
    { key: 's:../x', value }, { key: 's:a2', value: { ...value, x: null } }, { key: 's:a3', value: { ...value, cwd: '' } },
    { key: 'p:c:/other', value: { cwd: A, x: 0, y: 0 } }, { key: 't:tool:unknown:1', value }, { key: '__proto__', value }, { key: 7, value }, { key: 's:gone', value: null },
  ];
  assert.deepEqual((await send(bad)).entries, {});
  assert.equal((await store.head()).revision, 0);
  const { entries } = await send([{ key: 's:a1', value: { ...value, w: 9e9, extra: 'no', gen: { model: 'x' } }, age: 0 }]);
  assert.deepEqual(entries['s:a1'].value, { ...value, w: 1800 });
  // For another layout, it is only told what is here.
  assert.deepEqual(Object.keys((await store.patch({ id: 'other', since: 9, changes: [{ key: 's:a1', value: null }] })).entries), ['s:a1']);
  await send(Array.from({ length: 450 }, (_, index) => ({ key: `s:n${index}`, value, age: 0 })));
  const { entries: all } = await store.read({});
  assert.equal(Object.values(all).filter((entry) => entry.value).length, 400);
});
