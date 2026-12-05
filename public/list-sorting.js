// Shared pointer drag-sort skeleton for the project and conversation lists.
// The gesture lifecycle, auto-scroll, drop targeting, aria-busy commit and
// keyboard handles live here once. session-sorting.js and project-sorting.js
// only configure selectors, grouping and drop bodies.
export function createListSorting({
  root,
  scroller = null,
  canSort,
  move,
  refresh,
  render,
  reportError,
  externalDrop = null,
  entrySelector,
  handleSelector,
  touchSelector = handleSelector,
  ignoreSelector,
  startSelector,
  preIgnore = null,
  validEntry,
  draggingClass,
  sortingClass,
  stopPropagationOnStart = false,
  safeCapture = false,
  keyboardStopPropagation = false,
  groupOf,
  limitOf,
  idKey,
  targetKey,
  idOf,
  targetIdOf,
  keyboardGroupOf,
  keyboardBody,
  externalBody = null,
}) {
  let gesture = null,
    saving = false,
    frame = 0,
    suppressClickUntil = 0;
  const scrollEl = () => scroller || root;
  const entries = () => [...root.querySelectorAll(entrySelector)];
  const clearTargets = () => {
    for (const entry of entries()) delete entry.dataset.drop;
  };
  async function commit(body, focusHandle = false) {
    saving = true;
    root.setAttribute('aria-busy', 'true');
    try {
      await move(body);
      await refresh();
    } catch (error) {
      reportError(error);
    } finally {
      saving = false;
      root.removeAttribute('aria-busy');
      render();
      if (focusHandle)
        entries()
          .find((entry) => idOf(entry) === body[idKey])
          ?.querySelector(handleSelector)
          ?.focus({ preventScroll: true });
    }
  }
  function targetAtPointer() {
    clearTargets();
    gesture.target = null;
    gesture.external =
      !!externalDrop?.isEnabled?.() &&
      !!externalDrop.preview({
        entry: gesture.entry,
        clientX: gesture.x,
        clientY: gesture.y,
      });
    if (gesture.external || !canSort()) return;
    const bounds = scrollEl().getBoundingClientRect();
    if (
      gesture.x < bounds.left ||
      gesture.x > bounds.right ||
      gesture.y < bounds.top - 20 ||
      gesture.y > bounds.bottom + 20
    )
      return;
    const all = entries();
    const group = groupOf(gesture.entry, all);
    const limit = limitOf(group, all, bounds);
    if (!limit) return;
    if (gesture.y < limit.min || gesture.y > limit.max) return;
    const candidates = group.filter((entry) => entry !== gesture.entry);
    const target =
      candidates.find((entry) => {
        const rect = entry.getBoundingClientRect();
        return gesture.y < rect.top + rect.height / 2;
      }) || candidates.at(-1);
    if (!target) return;
    const rect = target.getBoundingClientRect();
    const position = gesture.y < rect.top + rect.height / 2 ? 'before' : 'after';
    const from = group.indexOf(gesture.entry),
      to = group.indexOf(target);
    if ((position === 'before' && to === from + 1) || (position === 'after' && to === from - 1)) return;
    target.dataset.drop = position;
    gesture.target = { [targetKey]: targetIdOf(target), position };
  }
  function autoScroll() {
    if (!gesture?.dragging) return;
    const el = scrollEl();
    const bounds = el.getBoundingClientRect();
    if (gesture.x >= bounds.left && gesture.x <= bounds.right) {
      const edge = 32;
      const speed = gesture.y < bounds.top + edge ? -8 : gesture.y > bounds.bottom - edge ? 8 : 0;
      if (speed) {
        el.scrollTop += speed;
        targetAtPointer();
      }
    }
    frame = requestAnimationFrame(autoScroll);
  }
  function finish(cancelled = false) {
    if (!gesture) return;
    const current = gesture;
    gesture = null;
    cancelAnimationFrame(frame);
    if (root.hasPointerCapture(current.pointerId)) root.releasePointerCapture(current.pointerId);
    clearTargets();
    current.entry.classList.remove(draggingClass);
    scrollEl().classList.remove(sortingClass);
    root.classList.remove(sortingClass);
    externalDrop?.cancel?.();
    if (!current.dragging) return;
    suppressClickUntil = performance.now() + 350;
    if (!cancelled && current.external && externalDrop?.isEnabled?.()) {
      Promise.resolve()
        .then(() => externalDrop.drop(externalBody(current.entry, current)))
        .catch(reportError);
      return;
    }
    if (!cancelled && current.target && canSort())
      void commit({ [idKey]: idOf(current.entry), ...current.target });
    else render();
  }
  root.addEventListener('pointerdown', (event) => {
    suppressClickUntil = 0; // A new physical click is never the previous drag's release.
    if (
      (!canSort() && !externalDrop?.isEnabled?.()) ||
      saving ||
      gesture ||
      event.button !== 0 ||
      !event.isPrimary
    )
      return;
    if (preIgnore?.(event)) return;
    const entry = event.target.closest(entrySelector);
    const handle = event.target.closest(handleSelector);
    if (!validEntry(entry) || event.target.closest(ignoreSelector) || (event.pointerType === 'touch' && !event.target.closest(touchSelector)))
      return;
    if (!handle && !event.target.closest(startSelector)) return;
    gesture = {
      entry,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      x: event.clientX,
      y: event.clientY,
      dragging: false,
      target: null,
      external: false,
    };
    // The session list sits inside the project list: a session drag must not
    // let the outer project handler steal the gesture.
    if (stopPropagationOnStart) event.stopPropagation();
  });
  window.addEventListener(
    'pointermove',
    (event) => {
      if (!gesture || event.pointerId !== gesture.pointerId) return;
      gesture.x = event.clientX;
      gesture.y = event.clientY;
      if (!gesture.dragging) {
        if (Math.hypot(event.clientX - gesture.startX, event.clientY - gesture.startY) < 6) return;
        gesture.dragging = true;
        if (safeCapture) {
          try {
            root.setPointerCapture(event.pointerId);
          } catch {}
        } else root.setPointerCapture(event.pointerId);
        gesture.entry.classList.add(draggingClass);
        scrollEl().classList.add(sortingClass);
        root.classList.add(sortingClass);
        autoScroll();
      }
      event.preventDefault();
      targetAtPointer();
    },
    { passive: false },
  );
  window.addEventListener('pointerup', (event) => {
    if (gesture?.pointerId === event.pointerId) finish();
  });
  root.addEventListener('lostpointercapture', (event) => {
    // Touch starts with implicit capture on the handle; transferring it to the list
    // must not be mistaken for cancelling the drag.
    if (event.target === root) finish(true);
  });
  window.addEventListener('pointercancel', () => finish(true));
  window.addEventListener('blur', () => finish(true));
  document.addEventListener('keydown', (event) => {
    if (gesture && event.key === 'Escape') {
      event.preventDefault();
      finish(true);
    }
  });
  root.addEventListener(
    'click',
    (event) => {
      if (event.detail !== 0 && performance.now() < suppressClickUntil) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    },
    true,
  );
  root.addEventListener('dragstart', (event) => event.preventDefault());
  root.addEventListener('keydown', (event) => {
    const handle = event.target.closest(handleSelector);
    if (!handle || !['ArrowUp', 'ArrowDown'].includes(event.key)) return;
    event.preventDefault();
    if (keyboardStopPropagation) event.stopPropagation();
    if (saving || gesture || !canSort()) return;
    const entry = handle.closest(entrySelector);
    const group = keyboardGroupOf(entry, entries());
    const direction = event.key === 'ArrowUp' ? -1 : 1;
    const next = group[group.indexOf(entry) + direction];
    const body = keyboardBody(entry, next, direction);
    if (!body) return;
    void commit(body, true);
  });
  return {
    get active() {
      return !!gesture || saving;
    },
  };
}
