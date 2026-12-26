import { t, bindAttribute, getLanguage } from './i18n.js';

import { appendTags, categoryGroups, sectionHeading } from './tags.js';

const PAGE_SIZE = 5;
// Matches the session-revealed animation: renders in the meantime resume both.
const REVEAL_MS = 1200;
const pathKey = (value) =>
  String(value || '')
    .replaceAll('\\', '/')
    .replace(/\/$/, '')
    .toLowerCase();

export function pendingQuestionCount(run) {
  if (run?.status !== 'running' || !Array.isArray(run.interactions)) return 0;
  // A replayed answer supersedes an older pending snapshot of that request.
  const current = new Map();
  for (const request of run.interactions) {
    if (request && typeof request === 'object') current.set(request.id || request, request);
  }
  return [...current.values()].filter(
    (request) => request.status === 'pending' && request.answer === undefined,
  ).length;
}

export const hasPendingQuestion = (run) => pendingQuestionCount(run) > 0;

export function conversationActivity(session, runs, unread = false) {
  const matching = runs.filter(
    (run) => (session.runId && run.id === session.runId) || (session.id && run.sessionId === session.id),
  );
  if (matching.some(hasPendingQuestion)) return 'question';
  if (session.runId || matching.some((run) => ['running', 'stopping'].includes(run.status))) return 'running';
  return unread ? 'unread' : 'idle';
}

/** Status of the goal a conversation still has to reach: its run knows best, then its history. */
export function conversationGoal(session, runs) {
  const run = runs.find(
    (entry) =>
      ['running', 'stopping'].includes(entry.status) &&
      ((session.runId && entry.id === session.runId) || (session.id && entry.sessionId === session.id)),
  );
  const status = (run || session).goal?.status;
  return status && status !== 'complete' ? status : '';
}

// Folder tint palette. Exactly six choices, first is transparent (reset).
// Mirrors lib/store.mjs PROJECT_FOLDER_COLORS. Folder and pin icons share the tint.
export const PROJECT_FOLDER_COLORS = [
  'transparent',
  '#3b82f6',
  '#16a34a',
  '#d97706',
  '#dc2626',
  '#8b5cf6',
];
// Legacy pastel assignments migrate to the vivid family. Mirrors lib/store.mjs.
export const LEGACY_PROJECT_FOLDER_MAP = {
  '#7fa6c9': '#3b82f6',
  '#8fb49e': '#16a34a',
  '#d0a75e': '#d97706',
  '#c98a7d': '#dc2626',
  '#a99ac9': '#8b5cf6',
};
export const LEGACY_PROJECT_FOLDER_COLORS = Object.keys(LEGACY_PROJECT_FOLDER_MAP);
export function projectFolderColor(project) {
  const raw = typeof project?.color === 'string' ? project.color.toLowerCase() : '';
  if (Object.hasOwn(LEGACY_PROJECT_FOLDER_MAP, raw)) return LEGACY_PROJECT_FOLDER_MAP[raw];
  return /^#[0-9a-f]{6}$/.test(raw) ? raw : '';
}

// Device that last pushed the active leaf of a conversation, for the origin
// marker. Returns the device object when the conversation was last run on
// ANOTHER PC, otherwise null (unconfigured, local, self, or unknown).
export function selfDeviceId(sync) {
  if (!sync || typeof sync !== 'object') return null;
  const devices = Array.isArray(sync.devices) ? sync.devices : [];
  return sync.deviceId || devices.find((d) => d?.self)?.id || null;
}
export function sessionOriginDevice(sessionId, sync) {
  if (!sync?.configured || !sessionId) return null;
  const map =
    sync.sessionDevices && typeof sync.sessionDevices === 'object' ? sync.sessionDevices : null;
  if (!map) return null;
  const deviceId = map[sessionId];
  if (!deviceId) return null;
  const self = selfDeviceId(sync);
  if (self && deviceId === self) return null;
  const devices = Array.isArray(sync.devices) ? sync.devices : [];
  const found = devices.find((d) => d?.id === deviceId);
  if (found) {
    if (found.self) return null;
    return found;
  }
  if (self && deviceId !== self) return { id: deviceId, name: deviceId, color: '' };
  return null;
}

// Sync badge for a project folder. Returns 'synced', 'pending', 'syncing',
// 'error' or null (no badge: sync off, unconfigured, opted out, missing).
// The badge never replaces the folder or its color.
export function projectSyncBadge(project, sync) {
  if (!sync?.configured) return null;
  if (!project || project.sync === false) return null;
  if (project.exists === false) return null;
  if (sync.running) return 'syncing';
  const last = sync.lastSync;
  if (last && last.ok === false) return 'error';
  const map = sync.sessions || {};
  for (const s of project.sessions || []) {
    if (!s?.id) continue;
    const st = map[s.id];
    if (st === 'pending') return 'pending';
    if (st !== 'synced') return 'pending';
  }
  return 'synced';
}



// Disclosure and pagination are view preferences. They never change the selected
// conversation, its draft, or the lifetime of an agent.
export function createProjectNavigation({
  root,
  scroller,
  el,
  icon,
  activityDot,
  read,
  write,
  selectProject,
  selectSession,
  selectRun,
  openProjectMenu,
  openSessionMenu,
  addProject,
  reorder = true,
  follow = false,
  idPrefix = '',
  ranks = { startup: new Map(), sent: new Map(), revision: 0 },
  onRendered,
}) {
  const stored = read('project-disclosures', {});
  const expanded = stored && typeof stored === 'object' && !Array.isArray(stored) ? stored : {};
  const sectionOpen = { pinned: read('pinned-projects-open', true), unpinned: read('unpinned-projects-open', true) };
  const categoryClosed = read('category-disclosures', {}) || {};
  const { startup, sent } = ranks;
  const rank = (mode, key) => (mode === 'sent' && sent.get(key)) || (mode !== 'manual' && startup.get(key)) || 0;
  const limits = new Map();
  let signature = '',
    current,
    followed,
    clicked,
    // Deadline of the current reveal, Infinity until the selected row is listed.
    revealing = 0;
  const setExpanded = (cwd, value) => {
    expanded[pathKey(cwd)] = value;
    write('project-disclosures', expanded);
  };
  // A conversation selected anywhere else is brought into view, whatever is folded.
  function followSelection({ projects, projectCwd, sessionId, viewRunId }) {
    const selection = sessionId || viewRunId;
    if (!follow || selection === followed) return;
    followed = selection;
    revealing = selection && selection !== clicked ? Infinity : 0;
    clicked = null;
    const project = revealing && projects.find((p) => pathKey(p.cwd) === pathKey(projectCwd));
    if (!project) return;
    setExpanded(project.cwd, true);
    const section = project.pinned ? 'pinned' : 'unpinned';
    if (project.category) {
      categoryClosed[project.category] = false;
      write('category-disclosures', categoryClosed);
    } else {
      sectionOpen[section] = true;
      write(`${section}-projects-open`, true);
    }
  }
  const text = (tag, className, key, params) => el(tag, className, () => t(key, params));
  function render(context = current) {
    if (!context) return;
    current = context;
    followSelection(context);
    const { projects, projectCwd, sessionId, viewRunId, archived, query, readOnly, runs, unreadIds, sync } =
      context;
    const { projectOrder = 'manual', sessionOrder = 'manual', tags = [], categories = [] } = context;
    const needle = query.trim().toLocaleLowerCase(getLanguage());
    const activeRuns = runs.filter((run) => ['running', 'stopping'].includes(run.status));
    const nextSignature = JSON.stringify([
      ranks.revision, context.filtered, context.tagSelection,
      projects, projectOrder, sessionOrder, tags, categories, categoryClosed,
      projectCwd,
      sessionId,
      viewRunId,
      archived,
      needle,
      readOnly,
      sync
        ? [
            sync.configured,
            sync.running,
            sync.pending,
            sync.lastSync,
            sync.sessions,
            sync.progress,
            sync.devices,
            sync.sessionDevices,
            sync.deviceId,
            sync.color,
          ]
        : null,
      activeRuns.map((run) => [
        run.id,
        run.cwd,
        run.sessionId,
        run.prompt,
        run.startedAt,
        hasPendingQuestion(run),
        run.goal?.status,
      ]),
      unreadIds,
      context.waking,
      sectionOpen,
      expanded,
      [...limits],
      getLanguage(),
    ]);
    if (nextSignature === signature) return;
    signature = nextSignature;
    onRendered?.(context);
    const scroll = scroller.scrollTop;
    const focused = root.contains(document.activeElement)
      ? document.activeElement.dataset.navigationKey
      : null;
    root.replaceChildren();
    const items = [...projects].sort((a, b) => {
      if (a.category !== b.category) return String(a.category || '').localeCompare(String(b.category || ''));
      if (!a.category && !!a.pinned !== !!b.pinned) return Number(!!b.pinned) - Number(!!a.pinned);
      return rank(projectOrder, pathKey(b.cwd)) - rank(projectOrder, pathKey(a.cwd))
        || (a.categoryOrder || 0) - (b.categoryOrder || 0);
    });
    const tagsById = new Map(tags.map((item) => [item.id, item]));
    const waking = new Map(context.waking);
    const searching = Boolean(needle || archived);
    const groups = categoryGroups(root, categories, categoryClosed, searching, (id) => {
      categoryClosed[id] = !categoryClosed[id];
      write('category-disclosures', categoryClosed);
      render();
    }, icon);
    if (context.matchSession) for (const section of groups.values()) section.hidden = true;
    const counts = new Map();
    let heading, group = null,
      rendered = 0;
    for (const p of items) {
      const key = pathKey(p.cwd),
        name = p.name || p.cwd.split(/[\\/]/).pop();
      const projectRuns = activeRuns.filter((run) => pathKey(run.cwd) === key);
      // Server returns stable manual order (pinned first). Preserve it verbatim;
      // new activity/messages never reorder. Ephemeral runs (no id yet) join
      // the top of unpinned until persisted, then take a stable position.
      const stored = (p.sessions || []).map((s) => ({ ...s, cwd: s.cwd || p.cwd }));
      const sessions = stored;
      const ephemeral = [];
      for (const run of projectRuns) {
        if (!stored.some((s) => s.id && s.id === run.sessionId))
          ephemeral.push({
            id: run.sessionId,
            runId: run.id,
            cwd: p.cwd,
            title: run.prompt?.slice(0, 100) || t('ui.nouvelle_session'),
            updatedAt: run.startedAt,
          });
      }
      const ordered = [
        ...stored.filter((s) => s.pinned),
        ...ephemeral,
        ...stored.filter((s) => !s.pinned),
      ];
      if (sessionOrder !== 'manual') ordered.sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned)
        || rank(sessionOrder, b.id || b.runId) - rank(sessionOrder, a.id || a.runId));
      const matchesProject = `${name} ${p.cwd}`.toLocaleLowerCase(getLanguage()).includes(needle);
      const visible = ordered.filter(
        (s) =>
          Boolean(s.archived) === archived && (!context.matchSession || context.matchSession(s)) &&
          (!needle ||
            matchesProject ||
            String(s.title || '')
              .toLocaleLowerCase(getLanguage())
              .includes(needle)),
      );
      if (!visible.length && ((needle && !matchesProject) || archived || context.matchSession)) continue;
      const pinned = Boolean(p.pinned);
      const category = groups.get(p.category);
      if (category) category.hidden = false;
      const section = pinned ? 'pinned' : 'unpinned';
      if (!category && group !== section) {
        heading = sectionHeading(text('span', '', pinned ? 'navigation.pinned' : 'ui.projets'), `${section}-section`,
          sectionOpen[section], searching, () => {
            sectionOpen[section] = !sectionOpen[section];
            write(`${section}-projects-open`, sectionOpen[section]);
            render();
          }, icon);
        root.append(heading);
        group = section;
      }
      const groupHeading = category?.firstElementChild || heading;
      counts.set(groupHeading, (counts.get(groupHeading) || 0) + 1);
      rendered++;
      if (!searching && (category ? categoryClosed[p.category] : !sectionOpen[section])) continue;
      const isOpen = Boolean(
        needle ||
        archived ||
        (expanded[key] ?? (context.filtered || (pinned && visible.length > 0) || key === pathKey(projectCwd))),
      );
      const entry = el('div', 'project-entry');
      entry.dataset.cwd = p.cwd;
      if (category) entry.dataset.category = p.category;
      entry.dataset.pinned = String(pinned);
      const header = el('div', 'project-header');
      const children = el('div', 'project-conversations');
      children.id = `${idPrefix}project-conversations-${items.indexOf(p)}`;
      children.hidden = !isOpen;
      const toggle = el('button', 'project-toggle');
      toggle.type = 'button';
      toggle.disabled = Boolean(needle || archived);
      toggle.dataset.navigationKey = `toggle:${key}`;
      toggle.setAttribute('aria-expanded', String(isOpen));
      toggle.setAttribute('aria-controls', children.id);
      bindAttribute(toggle, 'aria-label', () =>
        t(isOpen ? 'navigation.collapse' : 'navigation.expand', { name }),
      );
      toggle.append(icon('chevron'));
      toggle.onclick = () => {
        setExpanded(p.cwd, !isOpen);
        render();
      };
      const row = el('button', `project-row${key === pathKey(projectCwd) ? ' active' : ''}`);
      row.type = 'button';
      row.dataset.navigationKey = `project:${key}`;
      row.setAttribute('aria-pressed', String(key === pathKey(projectCwd)));
      bindAttribute(row, 'title', () => p.cwd);
      const status = projectRuns.some(hasPendingQuestion)
        ? 'question'
        : projectRuns.length
          ? 'running'
          : sessions.some((s) => unreadIds.includes(s.id))
            ? 'unread'
            : 'idle';
      row.dataset.activity = status;
      const folderIcon = icon('folder');
      folderIcon.classList.add('project-folder-icon');
      const folderTint = projectFolderColor(p);
      if (folderTint) {
        children.style.setProperty('--project-line', folderTint);
        folderIcon.querySelector('svg').style.fill = folderTint;
        folderIcon.style.color = folderTint;
      }
      row.dataset.projectColor = folderTint || 'transparent';
      const folderWrap = el('span', 'project-folder-wrap');
      folderWrap.append(folderIcon);
      const badgeState = projectSyncBadge(p, sync);
      if (badgeState) {
        const badge = document.createElement('span');
        badge.className = 'sync-badge';
        badge.dataset.state = badgeState;
        badge.setAttribute('role', 'img');
        const [glyph, message] = {
          synced: ['check', 'sync.badge_synced'],
          pending: ['upload', 'sync.badge_pending'],
          syncing: ['refresh', 'sync.badge_syncing'],
          error: ['alert', 'sync.badge_error'],
        }[badgeState] ?? ['alert', 'sync.badge_error'];
        badge.append(icon(glyph));
        bindAttribute(badge, 'aria-label', () => t(message));
        bindAttribute(badge, 'title', () => t(message));
        folderWrap.append(badge);
      }
      row.append(folderWrap, el('span', 'project-label', () => name));
      if (pinned) {
        const projectPin = icon('pin', 'project-pin');
        if (folderTint) projectPin.style.color = folderTint;
        row.append(projectPin);
      }
      if (status !== 'idle') row.append(activityDot(status, true));
      const count = el('span', 'project-count', () => (p.exists === false ? '!' : String(visible.length)));
      if (p.exists === false) bindAttribute(count, 'title', () => t('ui.dossier_introuvable'));
      row.append(count);
      row.onclick = () => toggle.click();
      row.oncontextmenu = (event) => {
        event.preventDefault();
        openProjectMenu(p.cwd, row);
      };
      header.append(toggle, row);
      if (reorder && !readOnly && projectOrder === 'manual' && items.length > 1 && !needle && !archived) {
        const handle = el('button', 'project-drag-handle');
        handle.type = 'button';
        handle.dataset.navigationKey = `drag:${key}`;
        bindAttribute(handle, 'aria-label', () => t('projects.drag', { name }));
        bindAttribute(handle, 'title', () => t('projects.drag_hint'));
        handle.setAttribute('aria-keyshortcuts', 'ArrowUp ArrowDown');
        handle.append(icon('grip'));
        header.append(handle);
      }
      const more = el('button', 'project-more');
      more.type = 'button';
      more.dataset.navigationKey = `menu:${key}`;
      more.setAttribute('aria-haspopup', 'menu');
      bindAttribute(more, 'aria-label', () => t('ui.options_du_projet', { value1: name }));
      more.append(icon('more'));
      more.onclick = () => openProjectMenu(p.cwd, more);
      header.append(more);
      entry.append(header, children);
      // Search and archives reveal every match. Outside those views, keep the
      // selected session present even if it is older than the first page.
      const limit = needle || archived ? visible.length : limits.get(key) || PAGE_SIZE;
      const shown = visible.slice(0, limit);
      const selected = visible.find((s) => (s.id ? s.id === sessionId : s.runId === viewRunId));
      if (selected && !shown.includes(selected)) shown.push(selected);
      if (isOpen) {
        for (const s of shown) {
          const active = s.id ? s.id === sessionId : s.runId === viewRunId;
          const item = el('div', `session-row${active ? ' active' : ''}`);
          item.dataset.sessionId = s.id || '';
          item.dataset.projectKey = key;
          item.dataset.pinned = String(Boolean(s.pinned));
          item.dataset.archived = String(Boolean(s.archived));
          const status = conversationActivity(s, projectRuns, unreadIds.includes(s.id));
          item.dataset.activity = status;
          const button = el('button', 'session-select');
          button.type = 'button';
          button.dataset.navigationKey = `session:${s.id || s.runId}`;
          button.setAttribute('aria-current', active ? 'page' : 'false');
          bindAttribute(button, 'title', () => s.title || t('ui.sans_titre'));
          button.append(el('span', 'session-title', () => s.title || t('ui.nouvelle_session')));
          appendTags(button, s.tags, tagsById);
          item.dataset.projectColor = folderTint || 'transparent';
          const origin = s.id ? sessionOriginDevice(s.id, sync) : null;
          if (origin) {
            const marker = document.createElement('span');
            marker.className = 'session-origin';
            marker.setAttribute('role', 'img');
            marker.append(icon('monitor'));
            const originColor = typeof origin.color === 'string' ? origin.color.toLowerCase() : '';
            if (originColor && originColor !== 'transparent') marker.style.color = originColor;
            const originName = origin.name || origin.id || '';
            bindAttribute(marker, 'title', () => t('sync.origin_last_on', { value1: originName }));
            bindAttribute(marker, 'aria-label', () => t('sync.origin_last_on', { value1: originName }));
            button.append(marker);
          }
          const goal = conversationGoal(s, projectRuns);
          if (goal) {
            const mark = icon('target', 'session-goal');
            mark.dataset.status = goal;
            mark.removeAttribute('aria-hidden');
            mark.setAttribute('role', 'img');
            for (const name of ['title', 'aria-label']) bindAttribute(mark, name, () => t(`goal.${goal}`));
            button.append(mark);
          }
          if (waking.has(s.id)) {
            const mark = icon('clock', 'session-wake');
            mark.dataset.state = waking.get(s.id);
            mark.removeAttribute('aria-hidden');
            mark.setAttribute('role', 'img');
            const label = waking.get(s.id) === 'paused' ? 'activity.wakesPaused' : 'activity.armed';
            for (const name of ['title', 'aria-label']) bindAttribute(mark, name, () => t(label));
            button.append(mark);
          }
          if (status !== 'idle') button.append(activityDot(status));
          else if (s.pinned) {
            const sessionPin = icon('pin', 'session-pin');
            if (folderTint) sessionPin.style.color = folderTint;
            button.append(sessionPin);
          }
          button.onclick = () => {
            clicked = s.id || s.runId;
            return s.id ? selectSession(s.id, s.cwd) : selectRun(projectRuns.find((r) => r.id === s.runId));
          };
          item.append(button);
          if (reorder && !readOnly && sessionOrder === 'manual' && s.id && !needle && visible.length > 1) {
            const handle = el('button', 'session-drag-handle');
            handle.type = 'button';
            handle.dataset.navigationKey = `session-drag:${s.id}`;
            bindAttribute(handle, 'aria-label', () => t('projects.drag', { name: s.title || t('ui.nouvelle_session') }));
            bindAttribute(handle, 'title', () => t('sessions.drag_hint'));
            handle.setAttribute('aria-keyshortcuts', 'ArrowUp ArrowDown');
            handle.append(icon('grip'));
            item.append(handle);
          }
          if (!readOnly && s.id) {
            const menu = el('button', 'icon-button session-more');
            menu.type = 'button';
            menu.dataset.navigationKey = `session-menu:${s.id}`;
            menu.setAttribute('aria-haspopup', 'menu');
            bindAttribute(menu, 'aria-label', () =>
              t('common.options', { value1: s.title || t('ui.nouvelle_session') }),
            );
            menu.append(icon('more'));
            menu.onclick = () => openSessionMenu(s.id, menu);
            item.oncontextmenu = (event) => {
              event.preventDefault();
              openSessionMenu(s.id, menu);
            };
            item.append(menu);
          }
          children.append(item);
        }
        if (!visible.length) children.append(text('div', 'project-conversations-empty', 'navigation.empty'));
        if (visible.length > shown.length) {
          const more = text('button', 'project-show-more', 'navigation.show_more');
          more.type = 'button';
          more.dataset.navigationKey = `more:${key}`;
          bindAttribute(more, 'aria-label', () => t('navigation.show_more_project', { name }));
          more.onclick = () => {
            limits.set(key, limit + PAGE_SIZE);
            render();
          };
          children.append(more);
        }
        if (!needle && !archived && limit > PAGE_SIZE) {
          const less = text('button', 'project-show-more', 'navigation.show_less');
          less.type = 'button';
          less.dataset.navigationKey = `less:${key}`;
          less.onclick = () => {
            limits.delete(key);
            render();
          };
          children.append(less);
        }
      }
      (category || root).append(entry);
    }
    for (const [header, count] of counts) header.querySelector('.project-group-count').textContent = count;
    if (!rendered) {
      const empty = text(
        'div',
        'sidebar-empty',
        needle || context.filtered
          ? 'ui.aucune_session_ne_correspond_a_votre_recherche'
          : archived
            ? 'ui.aucune_session_archivee'
            : 'ui.vos_projets_au_meme_endroit',
      );
      if (!projects.length && !context.filtered && !readOnly) {
        const add = text('button', '', 'ui.ajouter_un_dossier');
        add.onclick = addProject;
        empty.append(add);
      }
      root.append(empty);
    }
    scroller.scrollTop = scroll;
    const row = revealing && root.querySelector('.session-row.active');
    if (row) {
      const now = performance.now();
      revealing = Math.min(revealing, now + REVEAL_MS);
      if (now < revealing) {
        row.classList.add('session-revealed');
        row.style.animationDelay = `${revealing - now - REVEAL_MS}ms`;
        row.scrollIntoView({
          block: 'nearest',
          behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
        });
      } else revealing = 0;
    }
    if (focused)
      [...root.querySelectorAll('[data-navigation-key]')]
        .find((node) => node.dataset.navigationKey === focused)
        ?.focus({ preventScroll: true });
  }
  return {
    render,
    snapshot(projects) {
      ranks.revision++;
      for (const project of projects) {
        let latest = 0;
        for (const s of project.sessions || []) {
          const time = Date.parse(s.updatedAt) || 0;
          startup.set(s.id, time);
          latest = Math.max(latest, time);
        }
        startup.set(pathKey(project.cwd), latest);
      }
    },
    sent(cwd, id, runId) {
      ranks.revision++;
      const now = Date.now();
      for (const key of [pathKey(cwd), id, runId]) if (key) sent.set(key, now);
      signature = '';
    },
    bindSession(runId, id) {
      if (sent.has(runId)) {
        sent.set(id, sent.get(runId));
        ranks.revision++;
      }
    },
    invalidate() {
      signature = '';
    },
    reveal(cwd) {
      setExpanded(cwd, true);
    },
  };
}
