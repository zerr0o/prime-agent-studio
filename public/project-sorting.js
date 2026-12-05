// Pointer events work inside WebView2 and allow a touch handle without blocking list scrolling.
import { createListSorting } from './list-sorting.js';

export function createProjectSorting({ root, canSort, move, refresh, render, reportError, externalDrop }) {
  return createListSorting({
    root,
    canSort,
    externalDrop,
    externalBody: (entry, { x, y }) => ({ cwd: entry.dataset.cwd, x, y }),
    move,
    refresh,
    render,
    reportError,
    entrySelector: '.project-entry',
    handleSelector: '.project-drag-handle',
    touchSelector: '.project-folder-icon',
    ignoreSelector: '.project-more',
    startSelector: '.project-row',
    // Conversations own their drag; never let a session row steal a project move.
    preIgnore: (event) =>
      !!event.target.closest('.session-row, .session-drag-handle, .project-conversations'),
    validEntry: (entry) => !!entry,
    draggingClass: 'project-dragging',
    sortingClass: 'project-sorting',
    groupOf: (entry, all) => all.filter((other) => other.dataset.category === entry.dataset.category && (entry.dataset.category || other.dataset.pinned === entry.dataset.pinned)),
    limitOf: (group, all, bounds) => {
      const first = group[0]?.getBoundingClientRect(),
        last = group.at(-1)?.getBoundingClientRect();
      if (!first || !last) return null;
      const heading = group[0]?.previousElementSibling;
      const groupTop = heading?.classList.contains('project-group-label')
        ? heading.getBoundingClientRect().top
        : first?.top;
      // The first heading is part of its group's drop area, including the list's
      // top autoscroll edge. A later group still starts at its own heading.
      return { min: group[0] === all[0] ? bounds.top - 20 : groupTop - 8, max: last.bottom + 8 };
    },
    idKey: 'cwd',
    targetKey: 'targetCwd',
    idOf: (entry) => entry.dataset.cwd,
    targetIdOf: (target) => target.dataset.cwd,
    keyboardGroupOf: (entry, all) => all.filter((other) => other.dataset.category === entry.dataset.category),
    keyboardBody: (entry, next, direction) =>
      next && (entry.dataset.category || next.dataset.pinned === entry.dataset.pinned) ? { cwd: entry.dataset.cwd, direction } : null,
  });
}
