// Stable conversation drag/drop, mirroring project-sorting UX.
// Scoped to one project + pinned + archived bucket; conversations never move
// projects. Touch uses the handle only so list scrolling stays available.
import { createListSorting } from './list-sorting.js';

export function createSessionSorting({
  root,
  scroller,
  canSort,
  move,
  refresh,
  render,
  reportError,
  externalDrop,
}) {
  const groupOf = (entry, all) =>
    all.filter(
      (other) =>
        other.dataset.projectKey === entry.dataset.projectKey &&
        other.dataset.pinned === entry.dataset.pinned &&
        other.dataset.archived === entry.dataset.archived,
    );
  return createListSorting({
    root,
    scroller,
    canSort,
    move,
    refresh,
    render,
    reportError,
    externalDrop,
    entrySelector: '.session-row[data-session-id]',
    handleSelector: '.session-drag-handle',
    ignoreSelector: '.session-more',
    startSelector: '.session-select',
    validEntry: (entry) => !!entry?.dataset.sessionId,
    draggingClass: 'session-dragging',
    sortingClass: 'session-sorting',
    stopPropagationOnStart: true,
    safeCapture: true,
    keyboardStopPropagation: true,
    groupOf,
    limitOf: (group) => {
      const first = group[0]?.getBoundingClientRect(),
        last = group.at(-1)?.getBoundingClientRect();
      if (!first || !last) return null;
      return { min: first.top - 8, max: last.bottom + 8 };
    },
    idKey: 'id',
    targetKey: 'targetId',
    idOf: (entry) => entry.dataset.sessionId,
    targetIdOf: (target) => target.dataset.sessionId,
    keyboardGroupOf: (entry, all) => groupOf(entry, all),
    keyboardBody: (entry, next, direction) =>
      next && entry?.dataset.sessionId ? { id: entry.dataset.sessionId, direction } : null,
    externalBody: (entry, gesture) => ({
      sessionId: entry.dataset.sessionId,
      projectCwd: entry.dataset.projectKey,
      clientX: gesture.x,
      clientY: gesture.y,
    }),
  });
}
