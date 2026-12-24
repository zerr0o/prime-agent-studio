import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CANVAS_VERSION,
  WINDOW_SIZE,
  MIN_WINDOW,
  GAP,
  toWorld,
  zoomAt,
  fitRect,
  centerOn,
  bring,
  mixCamera,
  levelFor,
  textScale,
  overlaps,
  boundsOf,
  frameOf,
  freeSlot,
  closest,
  resizeRect,
  sideSlot,
  validateCanvas,
} from '../public/canvas-layout.js';

const toScreen = (camera, x, y) => ({ x: x * camera.z + camera.x, y: y * camera.z + camera.y });
const near = (a, b, delta = 1e-6) => assert.ok(Math.abs(a - b) <= delta, `${a} is not ${b}`);

test('zoom keeps the point under the pointer, at every scale', () => {
  for (const camera of [
    { x: 0, y: 0, z: 1 },
    { x: -340.5, y: 912, z: 0.17 },
    { x: 77, y: -4000, z: 1.8 },
  ])
    for (const z of [0.001, 0.2, 0.7, 1, 5]) {
      const before = toWorld(camera, 612, 345);
      const next = zoomAt(camera, 612, 345, z);
      const after = toWorld(next, 612, 345);
      near(before.x, after.x, 1e-6);
      near(before.y, after.y, 1e-6);
      assert.ok(next.z >= 0.04 && next.z <= 2);
    }
  assert.deepEqual(toWorld({ x: 10, y: 20, z: 0.5 }, 60, 120), { x: 100, y: 200 });
});

test('fitting shows the whole rectangle, below the mode button, and never enlarges', () => {
  const view = { w: 1300, h: 900 };
  const rect = { x: -500, y: 300, w: 4000, h: 2500 };
  const camera = fitRect(rect, view);
  const topLeft = toScreen(camera, rect.x, rect.y);
  const bottomRight = toScreen(camera, rect.x + rect.w, rect.y + rect.h);
  assert.ok(topLeft.x >= 31.9 && topLeft.y >= 67.9);
  assert.ok(bottomRight.x <= view.w - 31.9 && bottomRight.y <= view.h - 31.9);
  assert.equal(fitRect({ x: 0, y: 0, w: 100, h: 100 }, view).z, 1);
  assert.deepEqual(fitRect(null, view), { x: 0, y: 0, z: 1 });
  const centered = centerOn({ x: 100, y: 100, w: 640, h: 640 }, view, 1);
  assert.deepEqual(toScreen(centered, 420, 420), { x: 650, y: 450 });
});
test('a window is brought in view by the least movement', () => {
  const view = { w: 1000, h: 800 };
  const rect = { x: 0, y: 0, w: 400, h: 400 };
  const at = (x, y, size = rect) => bring(size, view, { x, y, z: 1 });
  assert.deepEqual(at(100, 200), { x: 100, y: 200, z: 1 }, 'already whole');
  assert.deepEqual(at(-150, 700), { x: 12, y: 388, z: 1 });
  // Larger than the view: it fills it, wherever it was.
  const large = { x: 0, y: 0, w: 400, h: 2000 };
  assert.deepEqual(at(100, -500, large), { x: 100, y: -500, z: 1 });
  assert.deepEqual(at(100, 300, large), { x: 100, y: 12, z: 1 });
});


test('a flight starts and ends exactly, around one still point', () => {
  const from = { x: -200, y: 50, z: 0.2 };
  const to = { x: -4000, y: -900, z: 1 };
  near(mixCamera(from, to, 0).x, from.x);
  near(mixCamera(from, to, 1).x, to.x, 1e-6);
  const still = { x: (to.x - from.x) / (from.z - to.z), y: (to.y - from.y) / (from.z - to.z) };
  const start = toScreen(from, still.x, still.y);
  for (const t of [0.2, 0.5, 0.9]) {
    const now = toScreen(mixCamera(from, to, t), still.x, still.y);
    near(now.x, start.x, 1e-6);
    near(now.y, start.y, 1e-6);
  }
  assert.deepEqual(mixCamera({ x: 0, y: 0, z: 1 }, { x: 100, y: 40, z: 1 }, 0.5), { x: 50, y: 20, z: 1 });
});

test('levels and text sizes do not flicker around their limits', () => {
  assert.equal(levelFor(1), 'near');
  assert.equal(levelFor(0.3), 'mid');
  assert.equal(levelFor(0.1), 'far');
  let level = 'near';
  const seen = [];
  for (const z of [0.61, 0.59, 0.61, 0.57, 0.54, 0.59, 0.62, 0.66]) seen.push((level = levelFor(z, level)));
  assert.deepEqual(seen, ['near', 'near', 'near', 'near', 'mid', 'mid', 'mid', 'near']);
  assert.equal(levelFor(1, 'far'), 'near');
  let scale = 0;
  let changes = 0;
  for (let step = 0; step < 200; step++) {
    const next = textScale(0.42 + 0.02 * Math.sin(step), scale);
    if (next !== scale) changes++;
    scale = next;
  }
  assert.ok(changes <= 2, `${changes} changes`);
  for (let z = 0.04; z <= 1; z += 0.01) {
    const size = 12 * textScale(z, 0) * z;
    assert.ok(size > 9.5 && size < 15.5, `${size} px at ${z}`);
  }
  assert.equal(textScale(2, 0), 1);
});

test('free slots never cover a window and keep the group compact', () => {
  const rects = [];
  for (let index = 0; index < 14; index++) {
    const slot = { ...freeSlot(rects, WINDOW_SIZE), ...WINDOW_SIZE };
    assert.ok(!rects.some((rect) => overlaps(slot, rect, GAP - 1)), `window ${index}`);
    rects.push(slot);
  }
  const box = boundsOf(rects);
  assert.ok(box.w / box.h > 0.8 && box.w / box.h < 2.2, `${box.w} x ${box.h}`);
  const before = structuredClone(rects);
  const [gone] = rects.splice(5, 1);
  const again = freeSlot(rects, WINDOW_SIZE);
  assert.deepEqual(again, { x: gone.x, y: gone.y }, 'the hole is used first');
  assert.deepEqual(
    before.filter((_, index) => index !== 5),
    rects,
    'nothing else moves',
  );
});

test('a slot avoids the neighbour project, even with an unusual layout', () => {
  const rects = [{ x: 0, y: 0, w: 640, h: 640 }];
  const wall = { x: 700, y: -200, w: 900, h: 1200 };
  const slot = freeSlot(rects, WINDOW_SIZE, {
    blocked: (candidate) => overlaps(frameOf([...rects, candidate]), wall, GAP),
  });
  assert.ok(!overlaps({ ...slot, ...WINDOW_SIZE }, wall));
  assert.ok(!overlaps({ ...slot, ...WINDOW_SIZE }, rects[0]));
  // Walled in on every side, the window is still placed.
  assert.ok(freeSlot(rects, WINDOW_SIZE, { blocked: () => true }));
});

test('windows are ranked from the centre of the view', () => {
  const rects = [
    { x: 0, y: 0, w: 640, h: 640 },
    { x: 700, y: 0, w: 640, h: 640 },
    { x: 1400, y: 0, w: 640, h: 640 },
    { x: 9000, y: 0, w: 640, h: 640 },
  ];
  const view = { x: 600, y: 0, w: 1300, h: 900 };
  const ranked = closest(rects, view);
  assert.deepEqual(
    ranked.map((entry) => entry.index),
    [1, 2, 0, 3],
  );
  assert.deepEqual(
    ranked.map((entry) => entry.shown),
    [true, true, true, false],
  );
  assert.deepEqual(closest([], view), []);
});

test('resizing keeps the opposite edge still, even at the smallest size', () => {
  const rect = { x: 100, y: 100, w: 640, h: 640 };
  assert.deepEqual(resizeRect(rect, 'se', 50, -40), { x: 100, y: 100, w: 690, h: 600 });
  assert.deepEqual(resizeRect(rect, 'nw', 50, -40), { x: 150, y: 60, w: 590, h: 680 });
  assert.deepEqual(resizeRect(rect, 'e', 30, 99), { x: 100, y: 100, w: 670, h: 640 });
  const small = resizeRect(rect, 'nw', 5000, 5000);
  assert.deepEqual(small, { x: 740 - MIN_WINDOW.w, y: 740 - MIN_WINDOW.h, ...MIN_WINDOW });
});

test('a tool finds a free side of its conversation', () => {
  const chat = { x: 0, y: 0, w: 800, h: 900 };
  const size = { w: 500, h: 700 };
  assert.deepEqual(sideSlot(chat, size, [chat]), { x: 800 + GAP, y: 0 });
  const right = { ...sideSlot(chat, size, [chat]), ...size };
  assert.deepEqual(sideSlot(chat, size, [chat, right]), { x: -500 - GAP, y: 0 });
  const all = [chat];
  for (let index = 0; index < 8; index++) {
    const slot = { ...sideSlot(chat, size, all), ...size };
    assert.ok(!all.some((rect) => overlaps(rect, slot)));
    all.push(slot);
  }
});

test('the saved document drops what makes no sense and keeps the rest', () => {
  const item = {
    id: 'a',
    type: 'conversation',
    cwd: 'E:\\Projet',
    sessionId: 's1',
    x: 1,
    y: 2,
    w: 640,
    h: 640,
  };
  const project = { cwd: 'E:\\Projet', x: 10, y: 20 };
  const base = { version: CANVAS_VERSION, open: true, camera: { cx: 5, cy: 6, z: 9 }, projects: [project] };
  for (const bad of [null, 'x', [], {}, { ...base, items: 1 }, { ...base, version: 99, items: [] }])
    assert.equal(validateCanvas(bad), null);
  const saved = validateCanvas({
    ...base,
    projects: [project, { cwd: 'e:/projet/', x: 0, y: 0 }, { cwd: 'E:\\Vide', x: 0, y: 0 }, { cwd: 3 }],
    items: [
      { ...item, w: 3 },
      { ...item, id: 'b' },
      { ...item, id: 'a', sessionId: 's2' },
      { ...item, id: 'c', sessionId: 's3', x: NaN },
      { ...item, id: 'd', sessionId: 's4', cwd: 'E:\\Ailleurs' },
      { ...item, id: 'e', type: 'inconnu', sessionId: 's5' },
      { ...item, id: 'f', sessionId: null, nonce: 'v1', gen: { model: 'm' } },
      { ...item, id: 'h', type: 'tool', tool: 'tool:roadmap:v1', sessionId: 's9' },
      { ...item, id: 'i', type: 'tool', tool: 'tool:files:v2', cwd: '' },
      { ...item, id: 'j', type: 'tool', tool: 'tool:files:v2', cwd: '' },
      { ...item, id: 'k', type: 'tool', tool: 'tool:inconnu:v3', sessionId: null },
      { ...item, id: 'g', sessionId: null, nonce: 'pas valide !' },
      null,
    ],
  });
  assert.deepEqual(
    saved.items.map((entry) => entry.id),
    ['a', 'f', 'h', 'i'],
  );
  assert.equal(saved.items[2].sessionId, null);
  assert.equal(saved.items[3].cwd, '', 'a floating tool belongs to no project');
  assert.equal(saved.items[0].w, MIN_WINDOW.w);
  assert.deepEqual(saved.items[1].gen, { model: 'm' });
  assert.deepEqual(saved.projects, [project], 'a project without a window is dropped');
  assert.equal(saved.camera.z, 2);
  assert.equal(saved.back, null);
  assert.equal(saved.open, true);
});
