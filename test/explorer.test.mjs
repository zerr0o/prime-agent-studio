import test from 'node:test';
import assert from 'node:assert/strict';
import { explorerContext } from '../public/explorer.js';
import { explorerFilters, validateToolBindings } from '../public/tool-views.js';
import { presetToolNeeds, applyPresetLayout } from '../public/docking-presets.js';
const projects = [
  { cwd: 'a', category: 'work', sessions: [{ id: 's1', tags: ['red', 'blue'] }, { id: 's2', tags: ['blue'] }] },
  { cwd: 'b', sessions: [{ id: 's3' }, { id: 's4', tags: ['red'], archived: true }] },
  { cwd: 'c', sessions: [] },
];
const ctx = { projects, tags: ['red', 'blue'].map((id) => ({ id })), categories: [{ id: 'work' }],
  runs: [{ cwd: 'a', status: 'running', sessionId: 's2' }, { cwd: 'C', status: 'running', id: 'new' }] };
const view = (value) => explorerContext(ctx, explorerFilters(value));
test('unchecked, deleted definitions and category-only filters preserve empty projects', () => {
  assert.equal(view({}).projects, projects);
  assert.equal(view({ tags: ['gone'] }).projects, projects);
  assert.deepEqual(view({ categories: [''] }).projects, projects.slice(1));
  assert.deepEqual(view({ categories: ['work', ''] }).projects, projects);
});
test('any/all and no-tag match stored sessions and ephemeral rows before pagination', () => {
  const sessionRows = [...projects.flatMap((p) => p.sessions), { runId: 'new' }];
  const ids = (filters) => sessionRows.filter((s) => !s.archived && view(filters).matchSession(s)).map((s) => s.id || s.runId);
  assert.deepEqual(ids({ tags: ['red','blue'] }), ['s1','s2']);
  assert.deepEqual(ids({ tags: ['red','blue'], all: true }), ['s1']);
  assert.deepEqual(ids({ tags: [''] }), ['s3','new']);
  assert.deepEqual(ids({ tags: ['', 'red'], all: true }), []);
  assert.equal(view({ tags: ['gone'] }).matchSession, null);
  // Whole-project status and sync badges must not depend on the filter.
  assert.equal(view({ tags: ['red'] }).projects[0], projects[0]);
});
test('dock tool state restores only safe Explorer selections per instance', () => {
  const doc = validateToolBindings({ version: 1, entries: [
    { id: 'explorer', locked: false, filters: { tags: ['blue','blue',{},''], categories: 'bad' } },
    { id: 'tool:explorer:two', locked: false, filters: { all: true } },
    { id: 'files', locked: false, filters: { tags: ['red'] } },
  ] });
  assert.deepEqual(doc.entries[0].filters, { tags: ['blue',''], categories: [], all: false });
  assert.equal(doc.entries[1].filters.all, true);
  assert.equal(doc.entries[2].filters, undefined);
});
test('layout presets bind Explorer slots without embedding filters or conversations', () => {
  const doc = { version: 4, root: { kind: 'group', id: 'g', panels: ['explorer', 'tool:explorer:slot-1'], active: 'explorer' } };
  assert.deepEqual(presetToolNeeds(doc), ['explorer']);
  assert.deepEqual(applyPresetLayout(doc, [], ['tool:explorer:new']).root.panels, ['explorer', 'tool:explorer:new']);
});
