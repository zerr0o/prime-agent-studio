import { t as tr, bindText, bindAttribute, onLanguageChange } from './i18n.js';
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
  mixCamera,
  sameCamera,
  levelFor,
  textScale,
  overlaps,
  boundsOf,
  frameOf,
  freeSlot,
  validateCanvas,
} from './canvas-layout.js';

const DRAG_START = 4;
const FLIGHT = 280;
const EDGE = 40;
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
 * reads their state, `onSelect` makes one active.
 */
export function createCanvas({
  docking,
  read,
  write,
  icon,
  describe,
  seed,
  isActive,
  onSelect,
  onItemMenu,
  onProjectMenu,
  onChange,
  onClose,
}) {
  const viewport = matchMedia('(min-width: 1081px)');
  const still = matchMedia('(prefers-reduced-motion: reduce)');
  const workspace = document.querySelector('.workspace');
  const toggle = document.getElementById('toggle-canvas');
  const items = new Map();
  const groups = new Map();
  const saved = validateCanvas(read('canvas', null));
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
  ghost.hidden = true;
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

  // ---------------------------------------------------------------- document
  let saveTimer = 0;
  const centerOf = (value) =>
    value && { cx: (view.w / 2 - value.x) / value.z, cy: (view.h / 2 - value.y) / value.z, z: value.z };
  const cameraFrom = (value) =>
    value && { x: view.w / 2 - value.cx * value.z, y: view.h / 2 - value.cy * value.z, z: value.z };
  function persist() {
    clearTimeout(saveTimer);
    if (!loaded) {
      // Leaving before anything was shown must not lose the saved layout.
      if (saved) write('canvas', { ...saved, open: wanted });
      return;
    }
    const round = Math.round;
    write('canvas', {
      version: CANVAS_VERSION,
      open: wanted,
      camera: centerOf(camera),
      back: centerOf(previous),
      projects: [...groups.values()].map((group) => ({
        cwd: group.cwd,
        x: round(group.x),
        y: round(group.y),
      })),
      items: [...items.values()].map((item) => ({
        id: item.id,
        type: item.type,
        cwd: item.group.cwd,
        ...(item.sessionId ? { sessionId: item.sessionId } : { nonce: item.nonce }),
        ...(item.execCwd ? { execCwd: item.execCwd } : {}),
        ...(item.gen ? { gen: item.gen } : {}),
        ...(item.link ? { link: item.link } : {}),
        title: item.title,
        x: round(item.x),
        y: round(item.y),
        w: round(item.w),
        h: round(item.h),
      })),
    });
  }
  const save = () => {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(persist, 300);
  };
  function load() {
    if (loaded) return;
    loaded = true;
    for (const project of saved?.projects || []) makeGroup(project.cwd, project);
    for (const item of saved?.items || []) makeItem(item);
    if (!saved) for (const entry of seed()) place(entry);
  }

  // ------------------------------------------------------------------ places
  const rectOf = (item) => ({ x: item.group.x + item.x, y: item.group.y + item.y, w: item.w, h: item.h });
  const localRects = (group, except) => group.items.filter((item) => item !== except);
  const frameIn = (group, rects = group.items) => {
    const frame = frameOf(rects);
    return frame && { ...frame, x: frame.x + group.x, y: frame.y + group.y };
  };
  const frames = (except) =>
    [...groups.values()]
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
    node.append(frame);
    world.append(node);
    const group = {
      cwd,
      key: pathKey(cwd),
      x: at.x,
      y: at.y,
      items: [],
      node,
      frame,
      title,
      name,
      counts,
      signature: '',
    };
    title.canvasGroup = frame.canvasGroup = group;
    groups.set(group.key, group);
    moveGroup(group);
    return group;
  }
  function makeItem(data) {
    const group = groups.get(pathKey(data.cwd));
    const node = el('article', 'canvas-window');
    node.tabIndex = 0;
    const bar = el('header', 'canvas-window-bar');
    const title = el('span', 'canvas-window-title');
    const action = (glyph, key, run) => {
      const button = el('button', 'canvas-window-action');
      button.type = 'button';
      button.append(icon(glyph));
      bindAttribute(button, 'title', () => tr(key));
      bindAttribute(button, 'aria-label', () => tr(key));
      button.onclick = run;
      return button;
    };
    const actions = el('span', 'canvas-window-actions');
    actions.append(
      action('layout', 'canvas.open_in_windows', () => {
        activate(item);
        setOpen(false);
      }),
      action('x', 'canvas.remove', () => remove(item)),
    );
    bar.append(icon('chat', 'canvas-window-icon'), title, actions);
    const card = el('div', 'canvas-card');
    const status = el('span', 'canvas-card-status');
    const model = el('span', 'canvas-card-model');
    const meta = el('span', 'canvas-card-meta');
    const progress = el('span', 'canvas-card-progress');
    progress.append(el('i'));
    card.append(status, model, meta, progress);
    node.append(bar, card);
    group.node.append(node);
    const item = { ...data, group, node, parts: { title, status, model, meta, progress }, signature: '' };
    delete item.cwd;
    node.canvasItem = item;
    items.set(item.id, item);
    group.items.push(item);
    moveItem(item);
    sizeItem(item);
    shapeFrame(group);
    return item;
  }
  function moveGroup(group) {
    group.node.style.transform = `translate(${group.x}px, ${group.y}px)`;
  }
  function moveItem(item) {
    item.node.style.transform = `translate(${item.x}px, ${item.y}px)`;
  }
  function sizeItem(item) {
    item.node.style.width = `${item.w}px`;
    item.node.style.height = `${item.h}px`;
  }
  function shapeFrame(group) {
    const frame = frameOf(group.items);
    if (!frame) return;
    const style = group.frame.style;
    style.transform = `translate(${frame.x}px, ${frame.y}px)`;
    style.width = `${frame.w}px`;
    style.height = `${frame.h}px`;
  }
  const find = ({ sessionId, nonce }) =>
    [...items.values()].find((item) =>
      sessionId ? item.sessionId === sessionId : nonce && item.nonce === nonce,
    );

  /** Adds a conversation, at `at` (world point) or in a free place of its project. */
  function place({ cwd, sessionId = null, nonce = null, execCwd = null, gen = null, title = '' }, at = null) {
    const size = WINDOW_SIZE;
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
      const rects = localRects(group);
      const reaches = (candidate) => {
        const frame = frameIn(group, [...rects, candidate]);
        return others.some((other) => overlaps(frame, other, GAP));
      };
      slot = freeSlot(rects, size, { blocked: others.length ? reaches : null });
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
  function remove(item) {
    items.delete(item.id);
    item.node.remove();
    item.group.items.splice(item.group.items.indexOf(item), 1);
    if (item.group.items.length) shapeFrame(item.group);
    else {
      item.group.node.remove();
      groups.delete(item.group.key);
    }
    empty.hidden = items.size > 0;
    host.focus({ preventScroll: true });
    refreshNow();
    save();
  }
  let layer = 0;
  function front(item) {
    item.node.style.zIndex = ++layer;
    // The saved order is the stacking order.
    items.delete(item.id);
    items.set(item.id, item);
  }

  // ------------------------------------------------------------------ camera
  let view = { w: 0, h: 0, left: 0, top: 0 };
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
  const goal = () => flight?.to || (zooming ? { ...camera, z: zooming.z } : camera);

  function measure() {
    const rect = host.getBoundingClientRect();
    const before = view;
    view = { w: rect.width, h: rect.height, left: rect.left, top: rect.top };
    return before.w !== view.w || before.h !== view.h;
  }
  function paintCamera() {
    world.style.transform = `translate(${camera.x}px, ${camera.y}px) scale(${camera.z})`;
    const nextLevel = levelFor(camera.z, level);
    if (nextLevel !== level) world.dataset.level = level = nextLevel;
    const nextScale = textScale(camera.z, scale);
    if (nextScale !== scale) world.style.setProperty('--canvas-text', (scale = nextScale));
    const percent = `${Math.round(camera.z * 100)} %`;
    if (zoomLabel.textContent !== percent) zoomLabel.textContent = percent;
  }
  // One write per frame, whatever the number of windows or input events.
  function tick(now) {
    const elapsed = Math.min(64, now - frameTime);
    frameTime = now;
    frameId = 0;
    if (flight) {
      const t = Math.min(1, (now - flight.start) / flight.ms);
      camera = t < 1 ? mixCamera(flight.from, flight.to, 1 - (1 - t) ** 3) : flight.to;
      if (t === 1) flight = null;
    } else if (zooming) {
      const left = Math.log(zooming.z / camera.z);
      const done = Math.abs(left) < 0.002 || still.matches;
      const z = done ? zooming.z : camera.z * Math.exp(left * (1 - Math.exp(-elapsed / 45)));
      camera = zoomAt(camera, zooming.x, zooming.y, z);
      if (done) zooming = null;
    }
    gesture?.step?.(elapsed);
    paintCamera();
    if (flight || zooming || gesture?.running) request();
    else rest();
  }
  function request() {
    if (!moving) {
      moving = true;
      host.classList.add('is-moving');
    }
    clearTimeout(settleTimer);
    if (frameId) return;
    if (!frameTime || performance.now() - frameTime > 100) frameTime = performance.now();
    frameId = requestAnimationFrame(tick);
  }
  function rest() {
    clearTimeout(settleTimer);
    settleTimer = setTimeout(() => {
      if (gesture?.moved) return;
      moving = false;
      // Whole pixels, and no more layer hint: texts are drawn sharp at rest.
      camera = { x: Math.round(camera.x), y: Math.round(camera.y), z: camera.z };
      paintCamera();
      host.classList.remove('is-moving');
      if (stale) refreshNow();
      save();
    }, 140);
  }
  const halt = () => {
    flight = zooming = null;
  };
  function flyTo(to, { remember = true } = {}) {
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
    flight = { from: { ...camera }, to, start: performance.now(), ms: FLIGHT };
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
  const everything = () => boundsOf(frames());
  const fitAll = (options) => flyTo(fitRect(everything(), view), options);
  const fitGroup = (group) => flyTo(fitRect(frameIn(group), view));
  // A second double-click on the same window goes back to the wider framing.
  function toggleClose(item) {
    const to = centerOn(rectOf(item), view, 1);
    if (previous && sameCamera(goal(), to)) goBack();
    else flyTo(to);
  }
  function reveal(item) {
    flyTo(centerOn(rectOf(item), view, camera.z >= 0.7 ? camera.z : 1));
  }

  // ---------------------------------------------------------------- gestures
  host.addEventListener(
    'wheel',
    (event) => {
      const pinch = event.ctrlKey || event.metaKey;
      if (!pinch && event.target.closest('.canvas-window-live')) return;
      event.preventDefault();
      if (!event.deltaY || gesture) return;
      const lines = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? view.h : 1;
      const step = Math.max(-240, Math.min(240, event.deltaY * lines));
      // A pinch sends small steps with Control held; a wheel sends whole notches.
      const from = flight ? camera.z : (zooming?.z ?? camera.z);
      const factor = Math.exp(-step * (pinch && Math.abs(step) < 50 ? 0.01 : 0.0018));
      flight = null;
      zooming = { x: event.clientX - view.left, y: event.clientY - view.top, z: clampZoom(from * factor) };
      request();
    },
    { passive: false },
  );
  const LIVE = '.canvas-window-live';
  host.addEventListener(
    'pointerdown',
    (event) => {
      if (gesture || !event.isPrimary || (event.button !== 0 && event.button !== 1)) return;
      const target = event.target;
      if (target.closest('.canvas-tools')) return;
      const middle = event.button === 1;
      if (!middle && (target.closest('button, a, input, textarea, select') || target.closest(LIVE))) return;
      halt();
      const item = middle ? null : target.closest('.canvas-window')?.canvasItem;
      const group = middle || item ? null : target.closest('.canvas-frame-title')?.canvasGroup;
      const start = { x: event.clientX, y: event.clientY };
      const at = { ...start };
      const from = { ...camera };
      const owner = item || group;
      const origin = owner && { x: owner.x, y: owner.y };
      const grab = owner && toWorld(camera, start.x, start.y);
      gesture = {
        id: event.pointerId,
        item,
        group,
        moved: false,
        running: false,
        move(next) {
          at.x = next.clientX;
          at.y = next.clientY;
          if (!gesture.moved) {
            if (Math.hypot(at.x - start.x, at.y - start.y) < DRAG_START) return;
            gesture.moved = true;
            gesture.running = !!owner;
            host.classList.add(owner ? 'is-dragging' : 'is-panning');
            if (owner) {
              owner.node.classList.add('is-dragged');
              if (item) front(item);
              else group.node.style.zIndex = ++layer;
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
          owner.x = origin.x + here.x - grab.x;
          owner.y = origin.y + here.y - grab.y;
          if (item) {
            moveItem(item);
            shapeFrame(item.group);
          } else moveGroup(group);
        },
        end(cancelled) {
          const moved = gesture.moved;
          gesture = null;
          host.classList.remove('is-dragging', 'is-panning');
          owner?.node.classList.remove('is-dragged');
          if (!moved) {
            if (item && !cancelled) select(item);
            return;
          }
          if (cancelled && owner) {
            Object.assign(owner, origin);
            if (item) {
              moveItem(item);
              shapeFrame(item.group);
            } else moveGroup(group);
          }
          request();
        },
      };
    },
    true,
  );
  const mine = (event) => gesture && event.pointerId === gesture.id;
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
    if (mine(event)) gesture.end(false);
  });
  window.addEventListener('pointercancel', (event) => {
    if (mine(event)) gesture.end(true);
  });
  window.addEventListener('blur', () => gesture?.end(true));
  // Chrome starts its own scrolling on a middle press.
  host.addEventListener('mousedown', (event) => event.button === 1 && event.preventDefault());

  // The outline answers at once; the application follows once the click is
  // known not to be the first half of a double-click.
  let selecting = 0;
  let chosen = null;
  function select(item, delay = 220) {
    chosen = item;
    front(item);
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
  const entryOf = (item) => ({
    cwd: item.group.cwd,
    sessionId: item.sessionId,
    nonce: item.nonce,
    execCwd: item.execCwd,
    gen: item.gen,
  });
  function markActive() {
    for (const item of items.values())
      item.node.classList.toggle('is-active', chosen ? chosen === item : isActive(item));
  }
  host.addEventListener('dblclick', (event) => {
    if (event.target.closest('button, .canvas-tools') || event.target.closest(LIVE)) return;
    const item = event.target.closest('.canvas-window')?.canvasItem;
    if (item) return toggleClose(item);
    const group = event.target.closest('.canvas-frame')?.canvasGroup;
    if (group) fitGroup(group);
  });
  host.addEventListener('contextmenu', (event) => {
    if (event.target.closest(LIVE)) return;
    const item = event.target.closest('.canvas-window')?.canvasItem;
    const group = event.target.closest('.canvas-frame-title')?.canvasGroup;
    if (!item && !group) return;
    event.preventDefault();
    // Studio menus open below an anchor: give them the pointer itself.
    const anchor = {
      getBoundingClientRect: () => new DOMRect(event.clientX, event.clientY, 0, 0),
      setAttribute() {},
      focus() {},
    };
    if (item) onItemMenu(item, anchor);
    else onProjectMenu(group.cwd, anchor);
  });
  host.addEventListener('focusin', (event) => {
    const node = event.target;
    if (!node.matches?.('.canvas-window, .canvas-frame-title') || !node.matches(':focus-visible')) return;
    const rect = node.canvasItem ? rectOf(node.canvasItem) : frameIn(node.canvasGroup);
    const shown = {
      x: -camera.x / camera.z,
      y: -camera.y / camera.z,
      w: view.w / camera.z,
      h: view.h / camera.z,
    };
    if (!overlaps(rect, shown, -80 / camera.z)) flyTo(centerOn(rect, view, camera.z), { remember: false });
  });
  host.addEventListener('keydown', (event) => {
    if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key === 'Escape' && gesture) {
      event.preventDefault();
      return gesture.end(true);
    }
    const node = event.target;
    if (node !== host && !node.matches('.canvas-window, .canvas-frame-title')) return;
    const item = node.canvasItem;
    const group = node.canvasGroup;
    const arrows = { ArrowLeft: [1, 0], ArrowRight: [-1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] }[event.key];
    if (arrows && event.shiftKey && (item || group)) {
      const owner = item || group;
      owner.x -= arrows[0] * 20;
      owner.y -= arrows[1] * 20;
      if (item) {
        moveItem(item);
        shapeFrame(item.group);
      } else moveGroup(group);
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
      if (item.group.tally && info.status in item.group.tally) item.group.tally[info.status]++;
      paintItem(item, info);
    }
    for (const group of groups.values()) paintGroup(group, state.project(group.cwd));
    markActive();
  }
  function paintItem(item, info) {
    const { title, status, model, meta, progress } = item.parts;
    const signature = JSON.stringify([info, item.title]);
    if (signature === item.signature) return;
    item.signature = signature;
    item.node.dataset.status = info.status;
    const name = () => item.title || tr('conversation_view.new_conversation');
    bindText(title, name);
    status.textContent = info.statusText;
    model.textContent = info.model;
    meta.textContent = info.meta;
    bindAttribute(item.node, 'aria-label', () => `${name()} · ${info.statusText}`);
    progress.hidden = !info.progress;
    if (info.progress) {
      progress.style.setProperty('--done', info.progress.done / info.progress.total);
      bindAttribute(progress, 'title', () => `${info.progress.done} / ${info.progress.total}`);
    }
  }
  function paintGroup(group, project) {
    const { running, question, error } = group.tally;
    const count = group.items.length;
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
    return { x: Math.round(point.x - WINDOW_SIZE.w / 2), y: Math.round(point.y - 24) };
  };
  function cancelDrop() {
    ghost.hidden = true;
    ghost.remove();
  }

  // -------------------------------------------------------------------- mode
  function open() {
    active = true;
    workspace.classList.add('is-canvas');
    workspace.append(host);
    measure();
    load();
    empty.hidden = items.size > 0;
    camera = cameraFrom(framing.camera) || fitRect(everything(), view);
    previous = cameraFrom(framing.back) || null;
    backButton.disabled = !previous;
    // Docking releases its panels first; both modes never own the same node.
    if (!docking.suspend(true)) onChange();
    refreshNow();
    paintCamera();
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
    chosen = null;
    host.classList.remove('is-moving');
    framing = { camera: centerOf(camera), back: centerOf(previous) };
    persist();
    active = false;
    cancelDrop();
    host.remove();
    workspace.classList.remove('is-canvas');
    if (!docking.suspend(false)) onChange();
    onClose();
    paintToggle();
  }
  function update() {
    const next = wanted && viewport.matches;
    if (next === active) return;
    if (next) open();
    else close();
  }
  function setOpen(value) {
    if (wanted === value) return;
    wanted = value;
    update();
    persist();
  }
  function paintToggle() {
    toggle.classList.toggle('is-canvas', active);
    toggle.setAttribute('aria-pressed', String(active));
    bindAttribute(toggle, 'title', () => tr(active ? 'canvas.to_windows_hint' : 'canvas.to_canvas_hint'));
    bindAttribute(toggle, 'aria-label', () => toggle.title);
  }
  toggle.onclick = () => {
    setOpen(!wanted);
    if (active) host.focus({ preventScroll: true });
  };
  viewport.addEventListener('change', update);
  new ResizeObserver(() => {
    if (!active) return;
    // The point at the centre stays at the centre.
    const center = centerOf(camera);
    const back = centerOf(previous);
    if (!measure() || !(view.w > 0)) return;
    camera = cameraFrom(center);
    previous = cameraFrom(back);
    paintCamera();
  }).observe(host);
  window.addEventListener('beforeunload', () => active && persist());
  onLanguageChange(paintToggle);
  paintToggle();

  return {
    get active() {
      return active;
    },
    update,
    refresh,
    setOpen,
    visiblePanels: () => [],
    find,
    /** Shows a conversation: the camera joins it, once added if it was absent. */
    show(entry) {
      if (!active || !ready) return;
      const item = find(entry) || place(entry);
      refresh();
      front(item);
      if (!holding) reveal(item);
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
      const at = dropPoint(point);
      ghost.style.transform = `translate(${at.x}px, ${at.y}px)`;
      ghost.style.width = `${WINDOW_SIZE.w}px`;
      ghost.style.height = `${WINDOW_SIZE.h}px`;
      if (!ghost.isConnected) world.append(ghost);
      ghost.hidden = false;
      return true;
    },
    cancelDrop,
    drop(entry, point) {
      cancelDrop();
      if (!overHost(point)) return null;
      const at = dropPoint(point);
      let item = find(entry);
      if (item) {
        item.x = at.x - item.group.x;
        item.y = at.y - item.group.y;
        moveItem(item);
        shapeFrame(item.group);
        front(item);
        save();
      } else item = place(entry, at);
      refresh();
      select(item, 0);
      return item;
    },
  };
}

/**
 * The surface app.js talks to: the docking API, answered by the canvas while it
 * is on screen. Tools stay in the Windows mode for now, opening one leads there.
 */
export function withCanvas(docking, canvas, { entryOf, isConversation }) {
  return Object.create(docking, {
    active: { get: () => canvas.active || docking.active },
    canvas: { get: () => canvas.active },
    visiblePanels: { value: () => (canvas.active ? canvas.visiblePanels() : docking.visiblePanels()) },
    openPanel: {
      value: (id, ...rest) => {
        if (canvas.active && isConversation(id)) return canvas.show(entryOf(id));
        if (canvas.active) canvas.setOpen(false);
        return docking.openPanel(id, ...rest);
      },
    },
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
