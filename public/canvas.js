import { t as tr, bindText, bindAttribute, onLanguageChange } from './i18n.js';
import { placeViewportMenu } from './file-links.js';
import { onPressOutside } from './press-outside.js';
import { liftPages } from './browser-canvas.js';
import { createJoystick } from './canvas-joystick.js';
import { createGrid } from './canvas-grid.js';
import { createStills, replaceLists } from './canvas-stills.js';
import { badge } from './tags.js';
import { TOOL_KINDS, toolKindOf } from './docking-layout.js';
import { isFreeBrowser } from './tool-views.js';
import { createCanvasSync } from './canvas-sync.js';
import { lockIcon, tabIcon } from './docking.js';
import {
  CANVAS_VERSION,
  WINDOW_SIZE,
  FRAME,
  GAP,
  pathKey,
  clampZoom,
  toWorld,
  zoomAt,
  fitRect,
  centerOn,
  bring,
  mixCamera,
  sameCamera,
  levelFor,
  textScale,
  overlaps,
  boundsOf,
  frameOf,
  freeSlot,
  closest,
  MAX_LIVE,
  resizeRect,
  sideSlot,
  toolSize,
  validateCanvas,
} from './canvas-layout.js';

const DRAG_START = 4;
// A quick click often slips a little: short and brief, it is not a drag.
const isClick = (from, to, ms) => {
  const slip = Math.hypot(to.x - from.x, to.y - from.y);
  return slip < DRAG_START || (slip < 24 && ms < 250);
};
const FLIGHT = 280;
const EDGE = 40;
// While Control drives the camera: far enough to see where to go.
const TRAVEL_ZOOM = 0.4;
// A finger held that long takes a window, or opens the menu.
const HOLD_MS = 450;
// A finger is less steady than a mouse.
const TOUCH_SLIP = 10;
const GLIDE = 600;
// Conversations that stay real on a phone or a tablet, which have less memory.
const TOUCH_LIVE = 8;
const el = (tag, cls = '', text) => {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) bindText(node, text);
  return node;
};
const freshId = () => `i${Date.now().toString(36)}${Math.floor(Math.random() * 1e9).toString(36)}`;

/**
 * Second display mode of the workspace: conversations placed freely on an
 * infinite surface, grouped by project. This controller owns the camera, the
 * layout and the gestures. Conversations stay the ones of app.js: `describe`
 * reads their state, `onSelect` makes one active, `panes` lends their real view
 * (open, prepare, close, focus) to the windows close enough to be used, and
 * `adding` opens new ones from the menu.
 */
export function createCanvas({
  docking,
  read,
  write,
  icon,
  describe,
  seed,
  inTabs,
  isActive,
  panes,
  adding,
  onSelect,
  onAgents,
  onItemMenu,
  onProjectMenu,
  onResize,
  onChange,
  onClose,
  shared,
}) {
  // Too narrow for the tabs: the other mode is the classic view, one conversation at a time.
  const small = matchMedia('(max-width: 1080px)');
  // A phone or a tablet.
  const coarse = matchMedia('(pointer: coarse)');
  let touch = coarse.matches;
  const still = matchMedia('(prefers-reduced-motion: reduce)');
  const workspace = document.querySelector('.workspace');
  const toggle = document.getElementById('toggle-canvas');
  // Off, the view only moves by hand: selecting a window leaves it where it is.
  const autoZoom = document.getElementById('canvas-autozoom');
  let zooms = read('canvas-autozoom', true) !== false;
  const items = new Map();
  const groups = new Map();
  const stored = read('canvas', null);
  let saved = validateCanvas(stored);
  // Without its entry a tool cannot be drawn; the shared layout gives both back.
  if (saved) saved.items = saved.items.filter(({ tool }) => !tool || shared.binding(tool));
  let wanted = saved?.open === true;
  // Framing to come back to, as world centres: the surface can change size.
  let framing = { camera: saved?.camera, back: saved?.back };
  let loaded = false;
  let active = false;
  let ready = false;

  const host = el('section', 'canvas');
  host.id = 'canvas';
  host.tabIndex = 0;
  bindAttribute(host, 'aria-label', () => tr('canvas.title'));
  const world = el('div', 'canvas-world');
  const ghost = el('div', 'canvas-ghost');
  const empty = el('div', 'canvas-empty');
  empty.append(
    icon('canvas'),
    el('strong', '', () => tr('canvas.empty')),
    el('span', '', () => tr('canvas.empty_hint')),
  );
  const tools = el('div', 'canvas-tools');
  tools.setAttribute('role', 'toolbar');
  bindAttribute(tools, 'aria-label', () => tr('canvas.tools'));
  const tool = (id, glyph, label, action) => {
    const node = el('button', 'canvas-tool');
    node.type = 'button';
    node.id = `canvas-${id}`;
    if (glyph) node.append(icon(glyph));
    bindAttribute(node, 'title', label);
    bindAttribute(node, 'aria-label', label);
    node.onclick = action;
    return node;
  };
  const zoomLabel = tool(
    'zoom',
    '',
    () => tr('canvas.actual_size'),
    () => zoomTo(1),
  );
  const backButton = tool('back', 'undo', () => tr('canvas.back'), goBack);
  tools.append(
    tool(
      'zoom-out',
      'minus',
      () => tr('canvas.zoom_out'),
      () => zoomTo(goal().z / 1.4),
    ),
    zoomLabel,
    tool(
      'zoom-in',
      'plus',
      () => tr('canvas.zoom_in'),
      () => zoomTo(goal().z * 1.4),
    ),
    el('span', 'canvas-tool-separator'),
    tool(
      'fit',
      'fit',
      () => tr('canvas.fit'),
      () => fitAll(),
    ),
    backButton,
  );
  host.append(world, empty, tools);
  const grid = createGrid(host, still);

  // ---------------------------------------------------------------- document
  let saveTimer = 0;
  const centerOf = (value) =>
    value && { cx: (view.w / 2 - value.x) / value.z, cy: (view.h / 2 - value.y) / value.z, z: value.z };
  const cameraFrom = (value) =>
    value && { x: view.w / 2 - value.cx * value.z, y: view.h / 2 - value.cy * value.z, z: value.z };
  function persist() {
    clearTimeout(saveTimer);
    // Leaving before anything was shown must not lose the saved layout.
    if (loaded || saved) write('canvas', { ...documentNow(), open: wanted, shared: sync.record() });
  }
  function documentNow() {
    if (!loaded) return saved || { version: CANVAS_VERSION, projects: [], items: [] };
    const round = Math.round;
    return {
      version: CANVAS_VERSION,
      camera: centerOf(camera),
      back: centerOf(previous),
      projects: projectGroups().map((group) => ({ cwd: group.cwd, x: round(group.x), y: round(group.y) })),
      items: [...items.values()].map((item) => ({
        id: item.id,
        type: item.type,
        cwd: item.group.cwd,
        ...(item.tool
          ? { tool: item.tool }
          : item.sessionId
            ? { sessionId: item.sessionId }
            : { nonce: item.nonce }),
        ...(item.execCwd ? { execCwd: item.execCwd } : {}),
        ...(item.gen ? { gen: item.gen } : {}),
        title: item.title,
        x: round(item.x),
        y: round(item.y),
        w: round(item.w),
        h: round(item.h),
      })),
    };
  }
  const save = () => {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(persist, 300);
  };
  function load() {
    if (loaded) return;
    loaded = true;
    // Tools tied to no conversation: a group of its own, without a frame.
    floating = makeGroup('', { x: 0, y: 0 });
    floating.frame.remove();
    floating.node.classList.add('is-floating');
    // Never lost behind the frame of a project.
    floating.node.style.zIndex = 1e9;
    for (const project of saved?.projects || []) makeGroup(project.cwd, project);
    for (const item of saved?.items || []) makeItem(item);
    fill();
  }
  // The windows are the same on every device; `shared` reaches the server and the tools.
  const sync = createCanvasSync({
    ...shared,
    stored: stored?.shared,
    read: documentNow,
    adopt,
    busy: () => !!gesture || moving,
  });
  /** On the very first visit, the conversations of the tabs. */
  function fill() {
    if (saved || !loaded || items.size || !sync.vacant) return;
    for (const entry of seed()) place(entry);
    sync.automatic();
  }
  /** The layout as the other devices left it: what did not change is not touched. */
  function adopt(next) {
    const doc = next && validateCanvas(next);
    if (doc && !loaded) {
      const kept = new Set(doc.items.map((item) => item.tool));
      for (const { tool } of saved?.items || []) if (tool && !kept.has(tool)) panes.discard(tool);
      saved = doc;
    } else if (doc) {
      const blank = !items.size;
      const kept = new Set(doc.items.map((item) => item.id));
      for (const item of [...items.values()]) if (!kept.has(item.id)) drop(item);
      for (const project of doc.projects) {
        const group = groups.get(pathKey(project.cwd));
        if (group) redraw(Object.assign(group, { x: project.x, y: project.y }));
        else makeGroup(project.cwd, project);
      }
      for (const data of doc.items) {
        const item = items.get(data.id);
        if (!item) makeItem(data);
        else {
          const group = data.cwd ? groups.get(pathKey(data.cwd)) : floating;
          const { x, y, w, h } = data;
          if (item.group !== group) rehome(item, group);
          else if ([x - item.x, y - item.y, w - item.w, h - item.h].every((by) => Math.abs(by) < 1)) continue;
          redraw(Object.assign(item, { x, y, w, h }));
        }
      }
      if (active) {
        hideResizer();
        empty.hidden = items.size > 0;
        if (blank) camera = firstView();
        paintCamera();
        refreshNow();
        reconcile();
      }
    }
    fill();
    persist();
  }

  // ------------------------------------------------------------------ places
  const rectOf = (item) => ({ x: item.group.x + item.x, y: item.group.y + item.y, w: item.w, h: item.h });
  const frameIn = (group, rects = group.items) => {
    const frame = frameOf(rects);
    return frame && { ...frame, x: frame.x + group.x, y: frame.y + group.y };
  };
  let floating = null;
  const projectGroups = () => [...groups.values()].filter((group) => group !== floating);
  const frames = (except) =>
    projectGroups()
      .filter((group) => group !== except && group.items.length)
      .map((group) => frameIn(group));

  function makeGroup(cwd, at) {
    const node = el('section', 'canvas-group');
    const frame = el('div', 'canvas-frame');
    const title = el('div', 'canvas-frame-title');
    title.tabIndex = 0;
    title.setAttribute('role', 'button');
    const name = el('span', 'canvas-frame-name');
    const counts = el('span', 'canvas-frame-counts');
    title.append(name, counts);
    frame.append(title);
    // Windows are stacked among themselves, never above the name of the project.
    const stack = el('div', 'canvas-stack');
    const links = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    links.classList.add('canvas-links');
    node.append(frame, links, stack);
    world.append(node);
    const group = {
      cwd,
      key: pathKey(cwd),
      x: at.x,
      y: at.y,
      items: [],
      node,
      stack,
      links,
      frame,
      title,
      name,
      counts,
      signature: '',
    };
    title.canvasGroup = frame.canvasGroup = group;
    groups.set(group.key, group);
    redraw(group);
    return group;
  }
  function makeItem(data) {
    const group = groups.get(pathKey(data.cwd));
    const node = el('article', data.tool ? 'canvas-window is-tool' : 'canvas-window');
    node.tabIndex = 0;
    const bar = el('header', 'canvas-window-bar');
    const title = el('span', 'canvas-window-title');
    const tags = el('span', 'canvas-window-tags');
    const state = el('span', 'canvas-window-state');
    state.append(el('span'));
    const action = (glyph, key, run) => {
      const button = el('button', 'canvas-window-action');
      button.type = 'button';
      if (glyph) button.append(icon(glyph));
      bindAttribute(button, 'title', () => tr(key));
      bindAttribute(button, 'aria-label', () => tr(key));
      button.onclick = run;
      return button;
    };
    const agents = action('user', 'canvas.agents_hint', () => onAgents(entryOf(item)));
    agents.classList.add('canvas-window-agents');
    agents.append(el('span'));
    const lock = action('', 'docking.lock', () => panes.toggleLock(item.tool));
    lock.classList.add('canvas-window-lock');
    const actions = el('span', 'canvas-window-actions');
    actions.append(
      ...(data.tool
        ? []
        : [
            action('layout', 'canvas.open_in_windows', () => enlarge(item)),
          ]),
      action('x', data.tool ? 'canvas.remove_tool' : 'canvas.remove', () => remove(item)),
    );
    const glyph = data.tool ? tabIcon(data.tool) : icon('chat');
    glyph.classList.add('canvas-window-icon');
    bar.append(glyph, title, tags, state, agents, lock, actions);
    const note = el('div', 'canvas-window-note');
    const size = el('i', 'canvas-window-size');
    size.dataset.edges = 'se';
    node.append(bar, note, size);
    group.stack.append(node);
    const item = {
      ...data,
      group,
      node,
      parts: { title, tags, state, agents, lock, note },
      signature: '',
    };
    delete item.cwd;
    node.canvasItem = item;
    node.dataset.item = item.id;
    items.set(item.id, item);
    group.items.push(item);
    redraw(item);
    return item;
  }
  function lay({ style }, rect) {
    // Not `transform`: a window that rises would have its place scaled with it.
    style.translate = `${rect.x}px ${rect.y}px`;
    if (!rect.w) return;
    style.width = `${rect.w}px`;
    style.height = `${rect.h}px`;
  }
  /** Draws an item, with the frame around it, or a whole group at its place. */
  function redraw(owner) {
    lay(owner.node, owner);
    if (owner.group) fold(owner);
    if (resized === owner) lay(resizer, owner);
    if (!owner.group || owner.group === floating) return;
    lay(owner.group.frame, frameOf(owner.group.items));
    drawLinks(owner.group);
  }
  /**
   * On a phone or a tablet, what a window holds is laid out for the screen and magnified:
   * seen from close, it is at its real size, like the rest of the interface.
   */
  function fold(item) {
    const scale = coarse.matches && view.w > 0 ? 1 / closeZoom(item) : 1;
    item.node.classList.toggle('is-folded', scale > 1);
    if (scale > 1) item.node.style.setProperty('--fold', scale.toFixed(4));
  }
  // Each tied tool is joined to its conversation, centre to centre: the windows
  // themselves hide the ends of the line.
  function drawLinks(group) {
    const tied = group.items.filter((item) => item.owner);
    while (group.links.childElementCount > tied.length) group.links.lastChild.remove();
    while (group.links.childElementCount < tied.length)
      group.links.append(document.createElementNS(group.links.namespaceURI, 'line'));
    tied.forEach((item, index) => {
      for (const [end, { x, y, w, h }] of [
        [1, item],
        [2, item.owner],
      ]) {
        group.links.children[index].setAttribute(`x${end}`, x + w / 2);
        group.links.children[index].setAttribute(`y${end}`, y + h / 2);
      }
    });
  }
  /** Ties a tool to a conversation of the canvas, or lets it float, where it is. */
  function tie(item, owner) {
    item.owner = owner;
    const { group } = item;
    const next = owner ? owner.group : floating;
    if (group !== next) {
      Object.assign(item, { x: item.x + group.x - next.x, y: item.y + group.y - next.y });
      rehome(item, next);
    }
    redraw(item);
    save();
  }
  function rehome(item, next) {
    const { group } = item;
    group.items.splice(group.items.indexOf(item), 1);
    item.group = next;
    next.items.push(item);
    next.stack.append(item.node);
    if (resized === item) hideResizer();
    if (group.items.length) redraw(group.items[0]);
  }
  // One set of handles, around the window under the pointer. They lie outside
  // it: the scrollbar of the conversation keeps its own edge.
  const resizer = el('div', 'canvas-resizer');
  for (const edges of ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw']) {
    const handle = el('i');
    handle.dataset.edges = edges;
    resizer.append(handle);
  }
  let resized = null;
  function showResizer(item) {
    resized = item;
    lay(resizer, item);
    item.group.node.append(resizer);
  }
  function hideResizer() {
    resized = null;
    resizer.remove();
  }
  const find = ({ sessionId, nonce }) =>
    [...items.values()].find((item) =>
      sessionId ? item.sessionId === sessionId : nonce && item.nonce === nonce,
    );

  // New windows hold whole in the surface at 100 %, message box included.
  // Not on a phone: the computer shows the same windows.
  const newSize = () => ({
    w: coarse.matches ? WINDOW_SIZE.w : Math.min(WINDOW_SIZE.w, view.w - 64),
    h: coarse.matches ? WINDOW_SIZE.h : Math.min(WINDOW_SIZE.h, view.h - 64),
  });
  /** Adds a conversation, at `at` (world point) or in a free place of its project. */
  function place({ cwd, sessionId = null, nonce = null, execCwd = null, gen = null, title = '' }, at = null) {
    const size = newSize();
    let group = groups.get(pathKey(cwd));
    if (!group) {
      let origin = at;
      if (!origin) {
        const outer = frameOf([{ x: 0, y: 0, ...size }]);
        const slot = freeSlot(frames(), outer, { gap: FRAME.gap });
        origin = { x: slot.x - outer.x, y: slot.y - outer.y };
      }
      group = makeGroup(cwd, origin);
    }
    let slot = at && { x: at.x - group.x, y: at.y - group.y };
    if (!slot) {
      const others = frames(group);
      const blocked = (candidate) => {
        const frame = frameIn(group, [...group.items, candidate]);
        return others.some((other) => overlaps(frame, other, GAP));
      };
      slot = freeSlot(group.items, size, { blocked: others.length ? blocked : null });
    }
    const item = makeItem({
      id: freshId(),
      type: 'conversation',
      cwd,
      sessionId,
      nonce,
      execCwd,
      gen,
      title,
      ...slot,
      ...size,
    });
    front(item);
    empty.hidden = true;
    save();
    return item;
  }
  /** Adds a tool: next to its conversation, at a point, or in the middle of the view. */
  function placeTool(tool, owner, at) {
    const size = toolSize(isFreeBrowser(tool) ? 'free_browser' : toolKindOf(tool));
    const group = owner ? owner.group : floating;
    const all = [...items.values()].map(rectOf);
    const middle = {
      x: viewRect().x + (viewRect().w - size.w) / 2,
      y: viewRect().y + (viewRect().h - size.h) / 2,
    };
    const spot = at || (owner ? sideSlot(rectOf(owner), size, all) : middle);
    const item = makeItem({
      id: freshId(),
      type: 'tool',
      tool,
      cwd: group.cwd,
      title: '',
      x: spot.x - group.x,
      y: spot.y - group.y,
      ...size,
    });
    if (owner) tie(item, owner);
    empty.hidden = true;
    save();
    return item;
  }
  function remove(item) {
    sync.remove(item);
    // The tools of a conversation stay, on their own.
    for (const tied of item.group.items.filter((entry) => entry.owner === item)) {
      panes.toggleLock(tied.tool);
      tie(tied, null);
    }
    drop(item);
    empty.hidden = items.size > 0;
    hideResizer();
    host.focus({ preventScroll: true });
    refreshNow();
    reconcile();
    save();
  }
  /** Takes a window away; `remove` is for the user, who does it on every device. */
  function drop(item) {
    if (item.pane) {
      unmount(item);
      onChange([]);
    }
    if (item.tool) panes.discard(item.tool);
    if (used === item) use(null);
    items.delete(item.id);
    item.node.remove();
    item.group.items.splice(item.group.items.indexOf(item), 1);
    if (item.group.items.length) redraw(item.group.items[0]);
    else if (item.group !== floating) {
      item.group.node.remove();
      groups.delete(item.group.key);
    }
  }
  // The saved order is the stacking order.
  let layer = 0;
  function front(owner) {
    if (owner === floating) return;
    const [map, key] = owner.group ? [items, owner.id] : [groups, owner.key];
    owner.node.style.zIndex = ++layer;
    map.delete(key);
    map.set(key, owner);
    if (owner.group) front(owner.group);
  }

  // ------------------------------------------------------------------ camera
  let view = { w: 0, h: 0, left: 0, top: 0 };
  // Its height without the keyboard of a phone.
  let tallest = 0;
  let camera = { x: 0, y: 0, z: 1 };
  let previous = null;
  let level = '';
  let scale = 0;
  let flight = null;
  let zooming = null;
  let gesture = null;
  let frameId = 0;
  let frameTime = 0;
  let settleTimer = 0;
  let moving = false;
  const viewRect = () => ({
    x: -camera.x / camera.z,
    y: -camera.y / camera.z,
    w: view.w / camera.z,
    h: view.h / camera.z,
  });
  const goal = () => flight?.to || (zooming ? { ...camera, z: zooming.z } : camera);

  function measure() {
    const rect = host.getBoundingClientRect();
    const before = view;
    view = { w: rect.width, h: rect.height, left: rect.left, top: rect.top };
    tallest = before.w === view.w ? Math.max(tallest, view.h) : view.h;
    return before.w !== view.w || before.h !== view.h;
  }
  function paintCamera() {
    world.style.transform = `translate(${camera.x}px, ${camera.y}px) scale(${camera.z})`;
    let nextLevel = levelFor(camera.z, level);
    // Whole on the screen, a window in use is not far, however large it is.
    if (nextLevel === 'far' && used && camera.z > closeUp(used).z * 0.9) nextLevel = 'mid';
    if (nextLevel !== level) world.dataset.level = level = nextLevel;
    const nextScale = textScale(camera.z, scale);
    if (nextScale !== scale) world.style.setProperty('--canvas-text', (scale = nextScale));
    const percent = `${Math.round(camera.z * 100)} %`;
    if (zoomLabel.textContent !== percent) zoomLabel.textContent = percent;
    grid.draw(camera, view);
  }
  // One write per frame, whatever the number of windows or input events.
  function tick(now) {
    if (!liftPages()) {
      frameTime = now;
      if (flight) flight.start = now;
      frameId = requestAnimationFrame(tick);
      return;
    }
    const elapsed = Math.min(34, now - frameTime);
    // A flight lands on purpose; after a wheel notch, another one may follow.
    const pause = flight ? 0 : zooming ? 220 : 140;
    frameTime = now;
    frameId = 0;
    if (flight) {
      const t = Math.min(1, (now - flight.start) / flight.ms);
      camera = t < 1 ? mixCamera(flight.from, flight.to, 1 - (1 - t) ** 3) : flight.to;
      if (t === 1) flight = null;
    } else if (zooming) {
      const left = Math.log(zooming.z / camera.z);
      const done = Math.abs(left) < 0.002 || still.matches;
      const z = done ? zooming.z : camera.z * Math.exp(left * (1 - Math.exp(-elapsed / (zooming.ms || 45))));
      camera = zoomAt(camera, zooming.x, zooming.y, z);
      if (done) zooming = null;
    }
    gesture?.step?.(elapsed);
    paintCamera();
    if (flight || zooming || gesture?.running) request();
    else rest(pause);
  }
  function request() {
    if (!moving) {
      moving = true;
      closeMenu();
      clearTimeout(mountTimer);
      freezeLists();
      host.classList.add('is-moving');
      frameTime = performance.now();
    }
    clearTimeout(settleTimer);
    frameId ||= requestAnimationFrame(tick);
  }
  // While the camera moves only: the real lists come back at rest.
  function freezeLists() {
    for (const item of live())
      if (!item.calmed) {
        thawLists(item);
        replaceLists(item.body, (list, text) => list.after(text));
      }
  }
  function thawLists(item) {
    for (const text of item.body.querySelectorAll('.canvas-list-text')) text.remove();
  }
  function rest(delay) {
    clearTimeout(settleTimer);
    settleTimer = setTimeout(() => {
      if (gesture?.moved) return;
      moving = false;
      // Whole pixels: texts are drawn sharp at rest.
      camera = { x: Math.round(camera.x), y: Math.round(camera.y), z: camera.z };
      paintCamera();
      host.classList.remove('is-moving');
      if (stale) refreshNow();
      reconcile();
      save();
      // Lists opened from a composer follow it to its new place.
      window.visualViewport?.dispatchEvent(new Event('scroll'));
    }, delay);
  }

  // ------------------------------------------------------------ real windows
  let mountTimer = 0;
  let typeIn = null;
  let arrival = null;
  const live = () => [...items.values()].filter((item) => item.pane);
  /**
   * Every window becomes real, those in view first, and stays so: near or far, in
   * view or not, nothing is loaded again on the way back. Only conversations
   * beyond MAX_LIVE are pictures, the furthest ones.
   */
  function reconcile() {
    clearTimeout(mountTimer);
    if (!active || !ready || moving) return;
    const all = [...items.values()].filter((item) => !item.missing && !item.elsewhere);
    const ranked = closest(all.map(rectOf), viewRect())
      .map(({ index, shown }) => ({ item: all[index], shown }))
      .sort((one, other) => (other.item === typeIn) - (one.item === typeIn) || other.shown - one.shown);
    const talks = ranked.filter(({ item }) => !item.tool);
    let room = (coarse.matches ? TOUCH_LIVE : MAX_LIVE) - talks.filter(({ item }) => item.pane).length;
    const missing = ranked.filter(({ item }) => !item.pane);
    const coming = missing.filter(({ item }) => item.tool || room-- > 0);
    const jobs = coming.map(({ item, shown }) => ({ shown, run: () => mount(item) }));
    // No room left: the furthest ones give theirs to the ones in view.
    const typing = (item) => item.body.contains(document.activeElement);
    const leaving = talks.filter(({ item, shown }) => item.pane && !shown && !typing(item)).reverse();
    for (const { item, shown } of missing)
      if (!item.tool && shown && !coming.some((one) => one.item === item) && leaving.length) {
        const [far] = leaving.splice(0, 1);
        jobs.push({ shown, run: () => takeBack(far.item) }, { shown, run: () => mount(item) });
      }
    for (const { item, shown } of ranked)
      jobs.push({
        shown: true,
        run: () => calm(item, item !== used && !(shown && level === 'near') && 'live' in item.node.dataset),
      });
    // Never a long block; out of view, the page breathes in between.
    const next = () => {
      const start = performance.now();
      do jobs.shift()?.run();
      while (jobs[0]?.shown && performance.now() - start < 12);
      if (typeIn?.pane) {
        writeIn(typeIn);
        typeIn = null;
      }
      if (arrival?.item.pane) {
        const { then } = arrival;
        arrival = null;
        then();
      }
      if (jobs.length) return (mountTimer = setTimeout(next, jobs[0].shown ? 0 : 60));
      stills.keep(talks.map(({ item }) => item).filter((item) => !item.pane), 2);
    };
    next();
  }
  /**
   * Each area that scrolls is a layer of its own for the graphics card, and there are
   * several per window. Where they cannot be used, too far or out of view, they rest.
   */
  function calm(item, value) {
    if (!item.body || !!item.calmed === value) return;
    for (const area of item.calmed || []) area.style.overflow = area.style.scrollbarGutter = '';
    item.calmed = null;
    item.body.classList.toggle('is-calm', value);
    thawLists(item);
    if (!value) return;
    replaceLists(item.body, (list, text) => list.after(text));
    item.calmed = [...item.body.querySelectorAll('*')].filter(
      (node) =>
        (node.scrollHeight > node.clientHeight + 1 || node.scrollWidth > node.clientWidth + 1) &&
        /auto|scroll/.test(getComputedStyle(node).overflow),
    );
    const bars = item.calmed.map((area) => area.offsetWidth - area.clientWidth > 2);
    item.calmed.forEach((area, index) => {
      area.style.overflow = 'hidden';
      if (bars[index]) area.style.scrollbarGutter = 'stable';
    });
  }
  function takeBack(item) {
    const { pane } = item;
    unmount(item);
    onChange([pane]);
  }
  const stills = createStills({
    load: (item) => panes.lastMessages(entryOf(item)),
    render: (root, messages, item) => panes.draw(root, messages, entryOf(item)),
    box: (item) => panes.box(entryOf(item)),
    isFree: () => active && !moving,
  });
  function mount(item) {
    const pane = panes.open(entryOf(item));
    const body = el('div', 'canvas-window-live');
    body.tabIndex = -1;
    body.append(pane.root);
    pane.root.hidden = false;
    pane.root.classList.add('dock-panel');
    item.node.append(body);
    item.pane = pane.id;
    item.body = body;
    onChange([pane.id]);
    panes.shown(pane.id);
    // The picture stays in front until the real thing is drawn behind it.
    const uncover = () => {
      if (item.pane !== pane.id) return;
      if (!item.tool && !panes.isDrawn(pane.id)) return requestAnimationFrame(uncover);
      item.node.dataset.live = '';
      item.still?.remove();
      item.still = item.pictured = null;
    };
    uncover();
  }
  function unmount(item, picture = true) {
    panes.remember(item.pane);
    calm(item, false);
    if (item.body.contains(document.activeElement)) item.node.focus({ preventScroll: true });
    thawLists(item);
    if (picture && !item.tool) stills.capture(item);
    panes.close(item.pane);
    release(item);
  }
  function release(item) {
    calm(item, false);
    item.body.remove();
    item.pane = item.body = null;
    delete item.node.dataset.live;
  }
  /** Ready to type; a finger asks for it itself, as it brings a keyboard over the screen. */
  function writeIn(item) {
    if (touch) item.body.focus({ preventScroll: true });
    else panes.focus(item.pane);
  }
  const halt = () => {
    flight = zooming = null;
  };
  function flyTo(to, { remember = true, ms = FLIGHT } = {}) {
    if (remember && !flight && !sameCamera(camera, to)) {
      previous = { ...camera };
      backButton.disabled = false;
    }
    zooming = null;
    if (still.matches || !active) {
      flight = null;
      camera = to;
      if (active) request();
      return;
    }
    flight = { from: { ...camera }, to, start: performance.now(), ms };
    request();
  }
  function goBack() {
    if (!previous) return;
    const to = previous;
    previous = { ...goal() };
    flyTo(to, { remember: false });
  }
  function zoomTo(z) {
    const from = goal();
    flyTo(zoomAt(from, view.w / 2, view.h / 2, z), { remember: false });
  }
  const everything = () => boundsOf([...frames(), ...floating.items.map(rectOf)]);
  const fitAll = () => flyTo(fitRect(everything(), view));
  const current = () => [...items.values()].find((item) => !item.tool && isActive(item));
  /** On a phone, everything at once would be too small to begin with. */
  const firstView = () => (coarse.matches && current() ? closeUp(current()) : fitRect(everything(), view));
  const fitGroup = (group) => flyTo(fitRect(frameIn(group), view));
  // At 100 %, or just enough less for a window taller than the surface.
  function closeUp(item) {
    const rect = rectOf(item);
    const top = small.matches ? 64 : 12;
    if (!coarse.matches) return fitRect(rect, view, { margin: 12, top });
    const to = centerOn(rect, view, closeZoom(item));
    const spare = view.h - top - 12 - rect.h * to.z;
    // Taller than the screen: the message box of a conversation, or the top of a tool.
    to.y = (spare > 0 ? top + spare / 2 : item.tool ? top : top + spare) - rect.y * to.z;
    return to;
  }
  /** Whole on the screen, but never narrower than a phone held upright needs. */
  function closeZoom({ w, h }) {
    const wide = Math.min(1, (view.w - 24) / w);
    return Math.max(Math.min(wide, (tallest - 76) / h), Math.min(wide, 480 / w));
  }
  // A second double-click on the same window goes back to the wider framing.
  function toggleClose(item) {
    if (previous && sameCamera(goal(), closeUp(item))) return goBack();
    openUp(item, flight ? null : camera);
  }
  /** Close to a window; `from` is the framing to come back to. */
  function openUp(item, from) {
    const to = closeUp(item);
    if (from && !sameCamera(from, to)) {
      previous = { ...from };
      backButton.disabled = false;
    }
    use(item);
    typeIn = item;
    flyTo(to, { remember: false });
    if (!item.missing && !item.tool) panes.prepare(entryOf(item));
  }
  /**
   * Brings the active conversation close enough to be read, then calls `then`.
   * Returns false when there is none, or when its top is already there.
   */
  function approach(then) {
    const item = [...items.values()].find((entry) => !entry.tool && !entry.missing && isActive(entry));
    if (!item) return false;
    const [rect, shown] = [rectOf(item), viewRect()];
    const there = rect.y >= shown.y && rect.x >= shown.x && rect.x + rect.w <= shown.x + shown.w;
    if (item.pane && level === 'near' && there) return false;
    arrival = { item, then };
    typeIn = item;
    // From a middle distance, it is ready before the camera leaves.
    reconcile();
    openUp(item, camera);
    if (!arrival) typeIn = null;
    return true;
  }
  function reveal(item) {
    if (!item.sessionId) typeIn = item;
    flyTo(level === 'near' && !coarse.matches ? centerOn(rectOf(item), view, camera.z) : closeUp(item));
  }

  // ---------------------------------------------------------------- gestures
  const LIVE = '.canvas-window-live';
  const itemOf = (target) => target.closest('.canvas-window')?.canvasItem;
  // One window at a time is in use. A click anywhere on another one takes it in use, near
  // or far; from then on the pointer and the wheel go straight to what it holds.
  let used = null;
  function use(item) {
    if (used === item) return;
    used?.node.classList.remove('is-used');
    used = item;
    if (!item) return;
    item.node.classList.add('is-used');
    calm(item, false);
  }
  host.addEventListener('focusin', ({ target }) => itemOf(target) && use(itemOf(target)));
  // The keyboard of a phone leaves no room for the buttons of the surface.
  for (const type of ['focusin', 'focusout'])
    host.addEventListener(type, ({ target }) => {
      tools.hidden = coarse.matches && type === 'focusin' && target.matches('textarea, input, [contenteditable]');
    });
  function wheel(event) {
    const pinch = event.ctrlKey || event.metaKey;
    // Over the window in use, the wheel scrolls it. Everywhere else, it zooms.
    if (!pinch && !gesture && used?.body?.contains(event.target)) return;
    event.preventDefault();
    // The joystick goes on while zooming, around the point it aims at.
    const aim = gesture ? gesture.aim : { x: event.clientX, y: event.clientY };
    if (!event.deltaY || !aim) return;
    const step = Math.max(-240, Math.min(240, event.deltaY * (event.deltaMode ? 16 : 1)));
    // A pinch sends small steps with Control held; a wheel sends whole notches.
    const from = flight ? camera.z : (zooming?.z ?? camera.z);
    const factor = Math.exp(-step * (pinch && Math.abs(step) < 50 ? 0.01 : 0.0018));
    flight = null;
    zooming = { x: aim.x - view.left, y: aim.y - view.top, z: clampZoom(from * factor) };
    if (gesture) gesture.zoomed = true;
    request();
  }
  host.addEventListener('wheel', wheel, { passive: false });
  // The pointer of the joystick can leave the surface, where the page would zoom.
  const wheelBeside = (event) => host.contains(event.target) || wheel(event);
  // The press belongs to the canvas, not to what comes under the finger meanwhile.
  let ours = false;
  window.addEventListener(
    'pointerdown',
    (event) => {
      touch = event.pointerType === 'touch';
      ours = false;
    },
    true,
  );
  host.addEventListener(
    'pointerdown',
    (event) => {
      if (gesture || !event.isPrimary || (event.button !== 0 && event.button !== 1)) return;
      const target = event.target;
      if (target.closest('.canvas-tools')) return;
      const middle = event.button === 1;
      // The last press wins: the camera stops there.
      const stopped = touch && !!flight;
      halt();
      typeIn = arrival = null;
      if (!middle && target.closest(`button, ${LIVE}`)) return;
      const edges = middle ? '' : target.dataset.edges || '';
      const item = middle ? null : itemOf(target) || (edges ? resized : null);
      const group = middle || item ? null : target.closest('.canvas-frame-title')?.canvasGroup;
      const start = { x: event.clientX, y: event.clientY };
      const since = event.timeStamp;
      const at = { ...start };
      const from = { ...camera };
      let owner = null;
      let origin = null;
      let grab = null;
      const seize = (one) => {
        owner = one;
        origin = one && { x: one.x, y: one.y, w: one.w, h: one.h };
        grab = one && toWorld(camera, at.x, at.y);
      };
      // A drag moves the surface, over a window too. Only the one in use is carried, by its
      // header, and a project by its name. A finger has to stay a moment on them first.
      const carried = edges || (item === used && target.closest('.canvas-window-bar')) ? item : group;
      if (!touch || edges) seize(carried);
      const trail = [];
      let held = false;
      ours = touch;
      const holding = touch && !edges
        ? setTimeout(() => {
            navigator.vibrate?.(8);
            held = true;
            if (!item && !group) return gesture.end(false);
            seize(item || group);
            owner.node.classList.add('is-dragged');
          }, HOLD_MS)
        : 0;
      gesture = {
        id: event.pointerId,
        item,
        group,
        moved: false,
        running: false,
        move(next) {
          at.x = next.clientX;
          at.y = next.clientY;
          if (touch) trail.push({ ...at, time: next.timeStamp });
          if (!gesture.moved) {
            // The background has nothing to click: it follows at once.
            const click = touch
              ? Math.hypot(at.x - start.x, at.y - start.y) < TOUCH_SLIP
              : isClick(start, at, owner || item ? next.timeStamp - since : Infinity);
            if (click) return;
            clearTimeout(holding);
            gesture.moved = true;
            gesture.running = !!owner;
            host.classList.add(edges ? 'is-resizing' : owner ? 'is-dragging' : 'is-panning');
            if (owner) {
              owner.node.classList.add('is-dragged');
              front(owner);
            }
          }
          request();
        },
        step(elapsed) {
          if (!gesture.moved) return;
          if (!owner) {
            camera = { x: from.x + at.x - start.x, y: from.y + at.y - start.y, z: camera.z };
            return;
          }
          // Near an edge, the surface comes to the window being carried.
          const push = (value, size) =>
            value < EDGE ? EDGE - value : value > size - EDGE ? size - EDGE - value : 0;
          const dx = push(at.x - view.left, view.w);
          const dy = push(at.y - view.top, view.h);
          if (dx || dy) {
            const speed = (elapsed / 16) * 0.35;
            camera = { x: camera.x + dx * speed, y: camera.y + dy * speed, z: camera.z };
          }
          const here = toWorld(camera, at.x, at.y);
          const by = { x: here.x - grab.x, y: here.y - grab.y };
          if (edges) Object.assign(item, resizeRect(origin, edges, by.x, by.y));
          else {
            owner.x = origin.x + by.x;
            owner.y = origin.y + by.y;
          }
          redraw(owner);
        },
        end(cancelled, time) {
          const moved = gesture.moved;
          gesture = null;
          clearTimeout(holding);
          host.classList.remove('is-dragging', 'is-panning', 'is-resizing');
          owner?.node.classList.remove('is-dragged');
          if (!moved) {
            if (cancelled || middle || (edges && !touch) || (stopped && !held)) return;
            if (held) showMenu(target, start.x, start.y);
            else if (item) take(item, start);
            else if (touch && group) {
              // The name covers its windows: the project first, then the closest one.
              if (!sameCamera(goal(), fitRect(frameIn(group), view))) return fitGroup(group);
              const [{ index }] = closest(group.items.map(rectOf), pointAt(start.x, start.y));
              take(group.items[index], start);
            } else {
              if (!group) use(null);
              (group?.title || host).focus({ preventScroll: true });
            }
            return;
          }
          if (cancelled && owner) {
            Object.assign(owner, origin);
            redraw(owner);
          }
          if (edges && item.pane) onResize();
          // A picture is cut to its window: draw it again.
          else if (edges) item.pictured = null;
          request();
          if (touch && !owner && !cancelled) glide(trail, time);
        },
      };
    },
    true,
  );
  /** Let go on the move, the surface goes on and slows down. */
  function glide(trail, time) {
    const last = trail.at(-1);
    const first = trail.find((point) => last.time - point.time < 90);
    const ms = last.time - first.time;
    if (ms < 15 || time - last.time > 60 || still.matches) return;
    const [x, y] = [(last.x - first.x) / ms, (last.y - first.y) / ms];
    // The speed of the finger is the one a flight of that length starts with.
    if (Math.hypot(x, y) > 0.2)
      flyTo({ x: camera.x + (x * GLIDE) / 3, y: camera.y + (y * GLIDE) / 3, z: camera.z }, { remember: false, ms: GLIDE });
  }
  // Two fingers zoom around the point between them, even over the window in use.
  const fingers = new Map();
  const spread = () => {
    const [one, two] = [...fingers.values()];
    const far = Math.hypot(one.x - two.x, one.y - two.y);
    return { x: (one.x + two.x) / 2 - view.left, y: (one.y + two.y) / 2 - view.top, far: Math.max(far, 20) };
  };
  function pinch() {
    gesture?.end(true);
    halt();
    const from = spread();
    const { z } = camera;
    const point = toWorld(camera, from.x, from.y);
    gesture = {
      pinch: true,
      moved: true,
      move: request,
      step() {
        const now = spread();
        const next = clampZoom((z * now.far) / from.far);
        camera = { x: now.x - point.x * next, y: now.y - point.y * next, z: next };
      },
      end() {
        gesture = null;
        request();
      },
    };
  }
  window.addEventListener(
    'pointerdown',
    ({ pointerType, pointerId, target, clientX: x, clientY: y }) => {
      if (!active || pointerType !== 'touch' || !host.contains(target) || target.closest('.canvas-tools')) return;
      fingers.set(pointerId, { x, y });
      if (fingers.size === 2) pinch();
    },
    true,
  );
  window.addEventListener(
    'pointermove',
    ({ pointerId, clientX: x, clientY: y }) => fingers.has(pointerId) && fingers.set(pointerId, { x, y }),
    true,
  );
  for (const type of ['pointerup', 'pointercancel'])
    window.addEventListener(
      type,
      ({ pointerId }) => {
        if (fingers.size === 2 && fingers.has(pointerId) && gesture?.pinch) gesture.end();
        fingers.delete(pointerId);
      },
      true,
    );
  // No click then: the window taken in use, or the menu, would get it.
  host.addEventListener('touchend', (event) => ours && event.cancelable && event.preventDefault());
  // What a window holds scrolls by itself under one finger, not under two.
  for (const type of ['touchstart', 'touchmove'])
    host.addEventListener(type, (event) => event.touches.length > 1 && event.cancelable && event.preventDefault(), {
      passive: false,
    });
  const mine = (event) => gesture && (gesture.pinch ? fingers.has(event.pointerId) : event.pointerId === gesture.id);
  window.addEventListener('pointermove', (event) => {
    if (!mine(event)) return;
    gesture.move(event);
    // Captured from the first move on, so that a plain click keeps its target.
    if (gesture.moved && !host.hasPointerCapture(event.pointerId)) {
      try {
        host.setPointerCapture(event.pointerId);
      } catch {}
    }
  });
  window.addEventListener('pointerup', (event) => {
    if (mine(event)) gesture.end(false, event.timeStamp);
  });
  window.addEventListener('pointercancel', (event) => {
    if (mine(event)) gesture.end(true);
  });
  window.addEventListener('blur', () => gesture?.end(true));
  const joystick = createJoystick(host, {
    isFree: () => active && !gesture,
    start(aim) {
      const from = { ...camera };
      flight = null;
      // The wheel can change it on the way.
      zooming = { x: aim.x - view.left, y: aim.y - view.top, z: TRAVEL_ZOOM, ms: 140 };
      window.addEventListener('wheel', wheelBeside, { passive: false });
      gesture = {
        aim,
        from,
        moved: true,
        running: true,
        step(elapsed) {
          const by = joystick.travel(elapsed);
          camera = { x: camera.x - by.x, y: camera.y - by.y, z: camera.z };
        },
        end: () => joystick.release(),
      };
      request();
    },
    stop(aim) {
      window.removeEventListener('wheel', wheelBeside);
      const { from, zoomed, aim: ring } = gesture;
      gesture = null;
      request();
      if ((aim && land(aim, from)) || zoomed) return;
      flyTo(zoomAt(camera, ring.x - view.left, ring.y - view.top, from.z), { remember: false });
    },
  });
  const pointAt = (x, y) => ({ ...toWorld(camera, x - view.left, y - view.top), w: 0, h: 0 });
  // Letting go with the ring over a window opens it, as a double-click would.
  function land({ x, y }, from) {
    const under = document.elementFromPoint(x, y);
    if (!host.contains(under) || under.closest('.canvas-tools')) return false;
    const item = [...items.values()].findLast((entry) => overlaps(rectOf(entry), pointAt(x, y)));
    if (!item) return false;
    take(item);
    openUp(item, from);
    return true;
  }
  // A click in the conversation in use, but on something that has its own answer or to
  // select text, leads back to its message box.
  host.addEventListener('click', ({ target }) => {
    if (touch || !used || used.tool || !used.body?.contains(target)) return;
    if (target.closest('button, a, input, textarea, select, summary, label') || !getSelection().isCollapsed) return;
    panes.focus(used.pane);
  });
  // Only what a window in use holds, and the buttons, answer to the press itself. For the
  // rest it may be the start of a drag: the focus stays where it is until the release.
  host.addEventListener('mousedown', (event) => {
    if (event.button === 1 || !event.target.closest(`${LIVE}, button`)) event.preventDefault();
  });

  // The outline answers at once; the application follows once the click is
  // known not to be the first half of a double-click.
  let selecting = 0;
  let chosen = null;
  function select(item, delay = 220) {
    front(item);
    // A tool leaves the active conversation as it is, even one clicked just before.
    if (item.tool) return;
    chosen = item;
    markActive();
    clearTimeout(selecting);
    const commit = () => {
      if (flight) selecting = setTimeout(commit, 60);
      else {
        chosen = null;
        if (items.has(item.id) && active) activate(item);
      }
    };
    selecting = setTimeout(commit, delay);
  }
  // Making a conversation active from its own window must not move the camera.
  let holding = false;
  function activate(item) {
    holding = true;
    try {
      onSelect(entryOf(item));
    } finally {
      holding = false;
    }
  }
  // A click on a window that was not in use: it is, at once, and comes in full view if a
  // part of it was hidden. A second press at the same place opens it.
  const DOUBLE_CLICK_MS = 300;
  let taken = null;
  let second = false;
  function take(item, at = null) {
    const changes = used !== item;
    const from = { ...camera };
    select(item);
    use(item);
    if (item.tool) item.body?.focus({ preventScroll: true });
    else {
      typeIn = item;
      if (!item.pane) reconcile();
      else {
        writeIn(item);
        typeIn = null;
      }
    }
    if (!at || !(changes || touch)) return;
    taken = { ...at, item, camera: from, until: performance.now() + DOUBLE_CLICK_MS };
    if (!zooms) return;
    const rect = rectOf(item);
    // Under a finger, it comes close enough to be read.
    if (touch && camera.z < closeUp(item).z * 0.9) return flyTo(closeUp(item));
    // The real page of a browser only shows whole, and clear of the buttons of the surface.
    const page = item.tool && toolKindOf(item.tool) === 'browser';
    const large = page && Math.max((rect.w * camera.z) / (view.w - 136), (rect.h * camera.z) / (view.h - 136)) > 1;
    const to = large
      ? fitRect(rect, view, { margin: 68, max: camera.z })
      : bring(rect, view, camera, page ? 68 : undefined);
    if (!sameCamera(camera, to)) flyTo(to, { remember: false });
  }
  window.addEventListener(
    'pointerdown',
    (event) => {
      const first = taken;
      taken = null;
      if (!first || event.button !== 0 || performance.now() > first.until || !items.has(first.item.id)) return;
      if (!host.contains(event.target)) return;
      const away = Math.hypot(event.clientX - first.x, event.clientY - first.y);
      if (away >= (touch ? 30 : DRAG_START)) return;
      second = true;
      event.stopImmediatePropagation();
      if (touch && small.matches && !first.item.tool && !first.item.missing) enlarge(first.item);
      else openUp(first.item, first.camera);
    },
    true,
  );
  /** In the other mode, where a small screen gives it all its room. */
  function enlarge(item) {
    if (flight) camera = flight.to;
    halt();
    clearTimeout(selecting);
    chosen = null;
    activate(item);
    switchMode();
  }
  for (const type of ['mousedown', 'mouseup', 'click', 'dblclick'])
    window.addEventListener(
      type,
      (event) => {
        if (!second) return;
        event.preventDefault();
        event.stopImmediatePropagation();
      },
      true,
    );
  window.addEventListener('pointerup', () => second && setTimeout(() => (second = false)), true);
  const entryOf = (item) => ({
    tool: item.tool,
    cwd: item.group.cwd,
    sessionId: item.sessionId,
    nonce: item.nonce,
    execCwd: item.execCwd,
    gen: item.gen,
  });
  function markActive() {
    for (const item of items.values())
      item.node.classList.toggle('is-active', !item.tool && (chosen ? chosen === item : isActive(item)));
  }
  host.addEventListener('pointerover', (event) => {
    if (gesture || moving || event.pointerType === 'touch') return;
    const item = itemOf(event.target);
    if (item && item !== resized) showResizer(item);
  });
  host.addEventListener('dblclick', (event) => {
    if (event.target.closest('button, .canvas-tools') || event.target.closest(LIVE)) return;
    const item = itemOf(event.target);
    if (item) return toggleClose(item);
    const group = event.target.closest('.canvas-frame')?.canvasGroup;
    if (group) fitGroup(group);
  });
  host.addEventListener('contextmenu', (event) => {
    if (event.target.closest(`${LIVE}, .canvas-tools`)) return;
    event.preventDefault();
    // A finger that stays has its own delay.
    if (touch || performance.now() < keyMenuUntil) return;
    showMenu(event.target, event.clientX, event.clientY);
  });
  // The keyboard opens it beside the focused window, or at the centre.
  let keyMenuUntil = 0;
  function showMenu(target, x, y) {
    const item = itemOf(target);
    const group = target.closest('.canvas-frame-title')?.canvasGroup;
    if (!item && !group) return openAddMenu(x, y, target.closest('.canvas-frame')?.canvasGroup);
    // Studio menus open below an anchor: give them the pointer itself.
    const anchor = { getBoundingClientRect: () => new DOMRect(x, y, 0, 0), setAttribute() {}, focus() {} };
    if (group) onProjectMenu(group.cwd, anchor);
    else if (item.sessionId) onItemMenu(item, anchor);
    else if (!item.tool) openMenu(toolEntries(item), x, y);
  }
  // The camera joins what Tab reaches, never a focus that was moved by the page.
  let tabbing = 0;
  window.addEventListener('keydown', (event) => event.key === 'Tab' && (tabbing = performance.now()), true);
  host.addEventListener('focusin', (event) => {
    const node = event.target;
    if (!node.matches?.('.canvas-window, .canvas-frame-title') || performance.now() - tabbing > 100) return;
    const rect = node.canvasItem ? rectOf(node.canvasItem) : frameIn(node.canvasGroup);
    if (!overlaps(rect, viewRect(), -80 / camera.z))
      flyTo(centerOn(rect, view, camera.z), { remember: false });
  });
  host.addEventListener('keydown', (event) => {
    if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key === 'Escape' && gesture) {
      event.preventDefault();
      return gesture.end(true);
    }
    const node = event.target;
    // Out of the conversation first, then back to the wider view.
    if (event.key === 'Escape' && node.closest(LIVE)) return node.closest('.canvas-window').focus();
    if (node !== host && !node.matches('.canvas-window, .canvas-frame-title')) return;
    const item = node.canvasItem;
    const group = node.canvasGroup;
    if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) {
      event.preventDefault();
      // Windows sends its own menu event after the key.
      keyMenuUntil = performance.now() + 600;
      const rect = node.getBoundingClientRect();
      if (node === host) return showMenu(node, rect.x + rect.width / 2, rect.y + rect.height / 2);
      return showMenu(node, Math.max(rect.x, view.left) + 24, Math.max(rect.y, view.top) + 24);
    }
    const arrows = { ArrowLeft: [1, 0], ArrowRight: [-1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] }[event.key];
    if (arrows && event.shiftKey && (item || group)) {
      const owner = item || group;
      owner.x -= arrows[0] * 20;
      owner.y -= arrows[1] * 20;
      redraw(owner);
      save();
    } else if (arrows) {
      const from = goal();
      flyTo({ x: from.x + arrows[0] * 140, y: from.y + arrows[1] * 140, z: from.z }, { remember: false });
    } else if (event.key === '+' || event.key === '=') zoomTo(goal().z * 1.4);
    else if (event.key === '-') zoomTo(goal().z / 1.4);
    else if (event.key === '0') zoomTo(1);
    else if (event.key === '1') fitAll();
    else if (event.key === 'Escape') goBack();
    else if (event.key === 'Enter' && item) {
      toggleClose(item);
      select(item);
    } else if (event.key === 'Enter' && group) fitGroup(group);
    else if (event.key === 'Delete' && item) remove(item);
    else return;
    event.preventDefault();
  });

  // ------------------------------------------------------- sidebar and states
  let stale = false;
  let refreshFrame = 0;
  // Data can arrive many times per second: one pass per frame, none in a gesture.
  function refresh() {
    if (!active) return;
    stale = true;
    if (moving || refreshFrame) return;
    refreshFrame = requestAnimationFrame(() => {
      refreshFrame = 0;
      if (active && !moving) refreshNow();
    });
  }
  function refreshNow() {
    stale = false;
    const state = describe();
    // Once the data is there, every window can be filled.
    let outdated = state.ready && !ready;
    ready = state.ready;
    for (const group of groups.values()) group.tally = { running: 0, question: 0, error: 0 };
    for (const item of [...items.values()]) {
      const info = state.item(item);
      if (info.sessionId && !item.sessionId) {
        // An unsent conversation got its session; never keep it twice.
        const twin = find({ sessionId: info.sessionId });
        if (twin) {
          remove(item);
          continue;
        }
        item.sessionId = info.sessionId;
        item.nonce = item.gen = null;
        save();
      }
      if (info.title) item.title = info.title;
      // Settings chosen before the first message live in the view until then.
      if (!item.sessionId && info.gen) item.gen = info.gen;
      item.missing = info.missing;
      item.elsewhere = info.elsewhere;
      if (item.tool) {
        // The padlock decides: tied while its conversation is here, floating otherwise.
        const owner = (info.owner && find(info.owner)) || null;
        if (item.owner !== owner || (!owner && item.group !== floating)) tie(item, owner);
      }
      if (item.version !== info.version) {
        item.version = info.version;
        outdated = true;
      }
      if (item.group.tally && info.status in item.group.tally) item.group.tally[info.status]++;
      paintItem(item, info);
    }
    for (const group of projectGroups()) paintGroup(group, state.project(group.cwd));
    markActive();
    if (outdated) setTimeout(reconcile, 0);
  }
  function paintItem(item, info) {
    const { title, tags, state, agents, lock, note } = item.parts;
    const signature = JSON.stringify([info, item.title]);
    if (signature === item.signature) return;
    item.signature = signature;
    item.node.dataset.status = info.status;
    const name = () => item.title || tr('conversation_view.new_conversation');
    bindText(title, name);
    title.title = item.title;
    tags.replaceChildren(...info.tags.map(badge));
    state.title = info.statusText;
    state.firstChild.textContent = info.quiet ? '' : info.statusText;
    bindAttribute(item.node, 'aria-label', () => `${name()} · ${info.statusText}`);
    agents.hidden = !info.agents;
    agents.lastChild.textContent = info.agents;
    lock.hidden = !info.lock;
    if (info.lock) {
      lock.replaceChildren(lockIcon(info.lock.locked));
      lock.title = info.lock.label;
      lock.setAttribute('aria-label', info.lock.label);
      lock.setAttribute('aria-pressed', String(info.lock.locked));
      lock.disabled = info.lock.unavailable && !info.lock.locked;
    }
    note.textContent = info.missing || item.tool ? info.statusText : '';
    if (item.tool) note.prepend(tabIcon(item.tool), el('strong', '', name));
    if (typeof info.elsewhere === 'function') {
      const open = el('button', 'secondary-button', () => tr('canvas.open_in_windows'));
      open.type = 'button';
      open.onclick = info.elsewhere;
      note.append(open);
    }
  }
  function paintGroup(group, project) {
    const { running, question, error } = group.tally;
    const count = group.items.filter((item) => !item.tool).length;
    const signature = JSON.stringify([project, running, question, error, count]);
    if (signature === group.signature) return;
    group.signature = signature;
    group.node.style.setProperty('--project', project.color || 'var(--muted)');
    bindText(group.name, () => project.name);
    bindAttribute(group.title, 'aria-label', () => tr('canvas.project', { name: project.name }));
    bindAttribute(group.title, 'title', () => tr('canvas.project_hint'));
    const part = (status, key, value) => {
      const node = el('span', 'canvas-count', () => tr(key, { count: value }));
      node.dataset.status = status;
      return node;
    };
    group.counts.replaceChildren(
      ...(question ? [part('question', 'canvas.questions', question)] : []),
      ...(error ? [part('error', 'canvas.errors', error)] : []),
      ...(running ? [part('running', 'canvas.running', running)] : []),
      part('idle', 'canvas.conversations', count),
    );
  }
  const overHost = ({ clientX, clientY }) =>
    active &&
    !document.querySelector('dialog:modal') &&
    clientX >= view.left &&
    clientX <= view.left + view.w &&
    clientY >= view.top &&
    clientY <= view.top + view.h;
  const dropPoint = ({ clientX, clientY }) => {
    const point = toWorld(camera, clientX - view.left, clientY - view.top);
    return { x: Math.round(point.x - newSize().w / 2), y: Math.round(point.y - 24) };
  };
  const cancelDrop = () => ghost.remove();
  // Runs the usual ways to open a conversation, its window landing at one point.
  let landing = null;
  function landAt(at, run) {
    landing = at;
    try {
      run();
    } finally {
      landing = null;
    }
  }

  // --------------------------------------------------------- right-click menu
  const popups = [];
  function closeMenu(depth = 0) {
    for (const popup of popups.splice(depth)) popup.remove();
  }
  /** Entries: { label, icon, run } or { label, items } for a submenu; null draws a line. */
  function openMenu(entries, x, y, depth = 0) {
    closeMenu(depth);
    const popup = el('div', 'dock-menu canvas-menu');
    popup.setAttribute('role', 'menu');
    bindAttribute(popup, 'aria-label', () => tr('canvas.add'));
    for (const entry of entries) {
      if (!entry) {
        popup.append(el('hr'));
        continue;
      }
      const item = el('button', entry.items ? 'dock-menu-submenu' : '');
      item.type = 'button';
      item.setAttribute('role', 'menuitem');
      item.tabIndex = -1;
      item.append(
        typeof entry.icon === 'string' ? icon(entry.icon) : entry.icon,
        el('span', '', entry.label),
      );
      const expand = () => {
        const rect = item.getBoundingClientRect();
        openMenu(entry.items, rect.right + 4, rect.top, depth + 1);
      };
      if (entry.items) item.setAttribute('aria-haspopup', 'menu');
      item.onpointerenter = () => (entry.items ? expand() : closeMenu(depth + 1));
      item.onclick = () => {
        if (entry.items) return expand();
        closeMenu();
        entry.run();
      };
      popup.append(item);
    }
    popup.onkeydown = (event) => {
      const all = [...popup.querySelectorAll('button')];
      const at = all.indexOf(document.activeElement);
      const to = { ArrowDown: at + 1, ArrowUp: at - 1 + all.length, Home: 0, End: all.length - 1 }[event.key];
      if (to !== undefined) all[to % all.length].focus();
      else if (event.key === 'ArrowRight' && all[at]?.ariaHasPopup) all[at].click();
      else if ((event.key === 'ArrowLeft' && depth) || event.key === 'Escape' || event.key === 'Tab') {
        closeMenu(event.key === 'ArrowLeft' ? depth : 0);
        (popups.at(-1)?.querySelector('[aria-haspopup]') || host).focus({ preventScroll: true });
      } else return;
      event.preventDefault();
      event.stopPropagation();
    };
    document.body.append(popup);
    popups.push(popup);
    placeViewportMenu(popup, x, y);
    popup.querySelector('button').focus({ preventScroll: true });
  }
  onPressOutside(() => popups, () => closeMenu());
  /** Every tool of the Add Tab menu, tied to `owner` or floating at `at`. */
  const toolEntries = (owner, at, kinds = TOOL_KINDS) =>
    kinds.filter((kind) => !owner || kind !== 'explorer').map((kind) => ({
      icon: tabIcon(kind === 'free_browser' ? 'browser' : kind),
      label: () => tr(`docking.${kind}`),
      run() {
        const tool = panes.createTool(kind, owner && entryOf(owner));
        if (!tool) return;
        const item = placeTool(tool, owner, at);
        front(item);
        refreshNow();
        // Added with a finger, often far away or near an edge, it could not be read there.
        if (coarse.matches) openUp(item, flight ? null : camera);
        else rest(0);
      },
    }));
  /** What can be added at a point of the surface, in a project or beside them. */
  function openAddMenu(x, y, group) {
    const point = toWorld(camera, x - view.left, y - view.top);
    const at = { x: Math.round(point.x), y: Math.round(point.y) };
    const create = (cwd) => () => landAt(at, () => adding.create(cwd));
    const projects = adding.projects();
    const current = group ? projects.find((project) => pathKey(project.cwd) === group.key) : projects[0];
    const conversations = current && [
      {
        icon: 'plus',
        label: () => tr(group ? 'docking.new_conversation' : 'canvas.new_in', { name: current.name }),
        run: create(current.cwd),
      },
      ...(group || projects.length < 2
        ? []
        : [
            {
              icon: 'folder',
              label: () => tr('canvas.new_elsewhere'),
              items: projects
                .slice(1)
                .map(({ cwd, name }) => ({ icon: 'folder', label: () => name, run: create(cwd) })),
            },
          ]),
      {
        icon: 'chat',
        label: () => tr('conversation_picker.title'),
        run: async () => {
          const open = await adding.choose(group?.cwd);
          if (open && active) landAt(at, open);
        },
      },
      null,
    ];
    // The one that is tied to nothing, apart from the tools.
    const free = adding.freeBrowser ? [null, ...toolEntries(null, at, ['free_browser'])] : [];
    openMenu([...(conversations || []), ...toolEntries(null, at), ...free], x, y);
  }

  // -------------------------------------------------------------------- mode
  function open() {
    active = true;
    workspace.classList.add('is-canvas');
    host.classList.remove('is-away');
    if (!host.isConnected) {
      workspace.classList.add('has-canvas');
      workspace.append(host);
    }
    measure();
    load();
    for (const item of items.values()) fold(item);
    empty.hidden = items.size > 0;
    // Opened in a tab meanwhile, a conversation has left its window.
    for (const item of live()) if (!item.body.firstElementChild) release(item);
    camera = cameraFrom(framing.camera) || firstView();
    previous = cameraFrom(framing.back) || null;
    backButton.disabled = !previous;
    // Docking releases its panels first; both modes never own the same node.
    if (!docking.suspend(true)) onChange();
    paintCamera();
    refreshNow();
    use(current() || null);
    reconcile();
    paintToggle();
  }
  function close() {
    gesture?.end(true);
    halt();
    cancelAnimationFrame(frameId);
    clearTimeout(settleTimer);
    clearTimeout(selecting);
    frameId = 0;
    moving = false;
    chosen = typeIn = null;
    clearTimeout(mountTimer);
    hideResizer();
    // The tabs only take back their own conversations, and the active one.
    for (const item of live()) if (panes.inTabs(item.pane) || isActive(item)) unmount(item, false);
    host.classList.remove('is-moving');
    framing = { camera: centerOf(camera), back: centerOf(previous) };
    persist();
    active = false;
    cancelDrop();
    closeMenu();
    // Kept in the page, out of sight: coming back lays nothing out again.
    host.classList.add('is-away');
    workspace.classList.remove('is-canvas');
    if (!docking.suspend(false)) onChange();
    onClose();
    paintToggle();
  }
  function update() {
    if (wanted === active) return;
    if (wanted) open();
    else close();
  }
  function setOpen(value) {
    if (wanted === value) return;
    wanted = value;
    update();
    persist();
  }
  // Conversations shown in both modes fly from one place to the other, the rest
  // fades. The browser draws it from its own snapshots, off the main thread.
  let leaving = 0;
  function switchMode() {
    leaving ||= performance.now();
    if (!liftPages() && performance.now() - leaving < 400) return requestAnimationFrame(switchMode);
    leaving = 0;
    const swap = () => {
      setOpen(!wanted);
      if (active) host.focus({ preventScroll: true });
    };
    if (still.matches || !document.startViewTransition) return swap();
    const named = [];
    const name = () => {
      for (const node of named.splice(0)) node.style.viewTransitionName = '';
      for (const { sessionId, nonce, tab } of inTabs()) {
        const node = active ? find({ sessionId, nonce })?.node : tab;
        if (!node) continue;
        node.style.viewTransitionName = `conversation-${(sessionId || nonce).replace(/[^\w-]/g, '_')}`;
        named.push(node);
      }
    };
    name();
    document.documentElement.classList.add('is-switching');
    const transition = document.startViewTransition(() => {
      swap();
      name();
    });
    transition.ready.catch(() => {}); // Skipped before its first frame.
    // Any action wins over the animation.
    const stop = () => transition.skipTransition();
    for (const type of ['pointerdown', 'wheel', 'keydown']) window.addEventListener(type, stop, true);
    transition.finished.finally(() => {
      for (const type of ['pointerdown', 'wheel', 'keydown']) window.removeEventListener(type, stop, true);
      for (const node of named) node.style.viewTransitionName = '';
      document.documentElement.classList.remove('is-switching');
    });
  }
  function paintToggle() {
    toggle.classList.toggle('is-canvas', active);
    toggle.setAttribute('aria-pressed', String(active));
    bindAttribute(toggle, 'title', () => tr(active ? 'canvas.to_windows_hint' : 'canvas.to_canvas_hint'));
    bindAttribute(toggle, 'aria-label', () => toggle.title);
    autoZoom.hidden = !active;
    autoZoom.setAttribute('aria-pressed', String(zooms));
  }
  toggle.onclick = switchMode;
  autoZoom.onclick = () => {
    write('canvas-autozoom', (zooms = !zooms));
    paintToggle();
  };
  new ResizeObserver(() => {
    if (!active) return;
    // What is being written in, where it is on the surface.
    const field = used?.body?.contains(document.activeElement) && document.activeElement.getBoundingClientRect();
    const fieldTop = field && (field.top - view.top - camera.y) / camera.z;
    // The point at the centre stays at the centre.
    const center = centerOf(camera);
    const back = centerOf(previous);
    const { w } = view;
    // On a phone, the window in use stays in view: turned, or behind a keyboard.
    const read = coarse.matches && used && (zooms ? camera.z > closeUp(used).z * 0.9 : field) ? used : null;
    if (!measure() || !(view.w > 0)) return;
    if (view.w !== w) for (const item of items.values()) fold(item);
    camera = cameraFrom(center);
    previous = cameraFrom(back);
    if (read) {
      if (zooms && view.w !== w) camera = closeUp(read);
      const rect = rectOf(read);
      const bottom = view.h - 12 - (rect.y + rect.h) * camera.z;
      camera = bring(rect, view, camera);
      // Taller than what the keyboard leaves: the end, where the message box is, or what is
      // being written in, if it is higher.
      if (rect.h * camera.z > view.h - 24) camera.y = field ? Math.max(bottom, 60 - fieldTop * camera.z) : bottom;
    }
    paintCamera();
    rest(140);
  }).observe(host);
  window.addEventListener('beforeunload', () => active && persist());
  onLanguageChange(paintToggle);
  paintToggle();

  return {
    get active() {
      return active;
    },
    get moving() {
      return moving;
    },
    update,
    refresh,
    /** The shared layout as announced by the server, read again when it changed. */
    sync: sync.check,
    showGrid: grid.show,
    approach,
    setOpen,
    /** The panes in its windows, which it keeps while the tabs are shown. */
    panes: () => live().map((item) => item.pane),
    /** Shows a conversation: the camera joins it, once added if it was absent. */
    show(entry) {
      if (!active || !ready) return;
      let item = find(entry);
      if (item && holding) return;
      if (item && landing) {
        item.x = landing.x - item.group.x;
        item.y = landing.y - item.group.y;
        redraw(item);
      }
      const there = landing;
      item ||= place(entry, landing);
      refresh();
      front(item);
      use(item);
      if (!there) return reveal(item);
      // Added where the user is looking: the camera stays.
      if (!item.sessionId) typeIn = item;
      rest(0);
    },
    /** Opens a tool of a conversation, next to it; without one, in the middle. `beside`
        when nobody asked: the camera only makes room for both, seen from close. */
    showTool(tool, entry, beside = false) {
      const item =
        [...items.values()].find((each) => each.tool === tool) ||
        placeTool(tool, (entry && find(entry)) || null);
      refreshNow();
      front(item);
      if (!beside) {
        use(item);
        return reveal(item);
      }
      const both = boundsOf([rectOf(item), rectOf(item.owner || item)]);
      const { x, y, w, h } = viewRect();
      const whole = both.x >= x && both.y >= y && both.x + both.w <= x + w && both.y + both.h <= y + h;
      if (level === 'near' && !whole) flyTo(fitRect(both, view, { max: camera.z }));
      else rest(0);
    },
    tools: () => (loaded ? [...items.values()] : saved?.items || []).map((item) => item.tool).filter(Boolean),
    closeTool(tool) {
      const item = [...items.values()].find((each) => each.tool === tool);
      if (item) remove(item);
    },
    /** The tools a conversation can be given, as a menu beside a button. */
    openToolMenu({ sessionId }, x, y) {
      const owner = find({ sessionId });
      if (owner) openMenu(toolEntries(owner), x, y);
    },
    showProject(cwd) {
      const group = groups.get(pathKey(cwd));
      if (group) fitGroup(group);
    },
    previewDrop(point) {
      if (!overHost(point)) {
        cancelDrop();
        return false;
      }
      lay(ghost, { ...dropPoint(point), ...newSize() });
      world.append(ghost);
      return true;
    },
    cancelDrop,
    drop(point, run) {
      cancelDrop();
      if (overHost(point)) landAt(dropPoint(point), run);
    },
  };
}

/**
 * The surface app.js talks to: the docking API, answered by the canvas while it
 * is on screen. `openTool` shows a kind of tool for the active conversation.
 */
export function withCanvas(docking, canvas, { entryOf, isConversation, openTool }) {
  return Object.create(docking, {
    active: { get: () => canvas.active || docking.active },
    canvas: { get: () => canvas.active },
    visiblePanels: { value: () => (canvas.active ? canvas.panes() : docking.visiblePanels()) },
    openPanel: {
      value: (id, ...rest) => {
        if (!canvas.active) return docking.openPanel(id, ...rest);
        if (isConversation(id)) canvas.show(entryOf(id));
        else if (canvas.tools().includes(id)) canvas.showTool(id);
        else openTool(toolKindOf(id));
      },
    },
    closePanel: { value: (id) => (canvas.active ? canvas.closeTool(id) : docking.closePanel(id)) },
    updateViewport: {
      value: () => {
        canvas.update();
        docking.updateViewport();
      },
    },
    refreshTitles: {
      value: () => {
        docking.refreshTitles();
        canvas.refresh();
      },
    },
    previewConversationDrop: {
      value: (point) => (canvas.active ? canvas.previewDrop(point) : docking.previewConversationDrop(point)),
    },
    cancelConversationDrop: {
      value: () => (canvas.active ? canvas.cancelDrop() : docking.cancelConversationDrop()),
    },
  });
}
