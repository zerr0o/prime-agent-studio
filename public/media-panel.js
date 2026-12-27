import { mediaMenu } from './media-menu.js';

import { marked } from '/vendor/marked.js';
import { t as tr, bindAttribute } from './i18n.js';
import { resolveMediaUrl } from './media-index.js';
import { openMediaViewer } from './media-viewer.js';

function node(tag, cls, text) {
  const element = document.createElement(tag);
  element.className = cls;
  if (text) element.textContent = text;
  return element;
}

export function createMediaPanel({ api, getContext, openDocument, onReference, toast, check, links }) {
  const root = node('section', 'media-panel');
  root.hidden = true;
  const header = node('div', 'media-summary'),
    title = node('strong', 'media-title'),
    count = node('span', 'media-count');
  const grid = node('div', 'media-grid');
  header.append(title, count);
  const tabs = node('div', 'media-tabs'),
    filters = node('div', 'media-tabs media-filters');
  const search = node('input', 'media-search');
  search.type = 'search';
  search.autocomplete = 'off';
  bindAttribute(search, 'placeholder', () => tr('mediaPanel.search'));
  bindAttribute(search, 'aria-label', () => tr('mediaPanel.search'));
  root.append(header, search, tabs, filters, grid);
  const fold = text => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
  const labels = new WeakMap();
  let query = '', searchTimer;
  function matches(item) {
    if (bucket(item) !== category || (category === 'gallery' && filter !== 'all' && item.kind !== filter)) return false;
    if (!query) return true;
    if (!labels.has(item)) labels.set(item, fold([item.name, item.path, item.domain, item.downloadName].filter(Boolean).join(' ')));
    return labels.get(item).includes(query);
  }
  search.oninput = () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      query = fold(search.value.trim());
      grid.scrollTop = limit = 0;
      if (createMediaThumbnails && !root.hidden) render();
    }, 120);
  };
  let key,
    feed,
    timer,
    observer,
    busy = false,
    // Changed while hidden; being replaced by a newer list.
    stale = false,
    renewing = false,
    category = 'gallery',
    filter = 'all',
    items = [],
    limit = 0;
  const visual = (i) => i.kind === 'video' || i.kind === 'image';
  const bucket = (i) => (visual(i) ? 'gallery' : i.kind === 'link' ? 'links' : 'files');
  const resolve = (item) => resolveMediaUrl(item, { api });
  function choices(parent, names, select) {
    for (const name of names) {
      const b = node('button', '', tr(`mediaPanel.${name}`));
      b.type = 'button';
      b.dataset.choice = name;
      b.onclick = () => {
        select(name);
        grid.scrollTop = 0;
        limit = 0;
        render();
      };
      parent.append(b);
    }
  }
  choices(tabs, ['gallery', 'files', 'links'], (name) => (category = name));
  choices(filters, ['all', 'image', 'video'], (name) => (filter = name));
  function render(append = false) {
    const offset = append ? grid.querySelectorAll('.media-tile').length : 0;
    if (!append) observer?.disconnect();
    for (const b of [...tabs.children, ...filters.children])
      b.setAttribute('aria-pressed', String([category, filter].includes(b.dataset.choice)));
    filters.hidden = category !== 'gallery';
    grid.classList.toggle('is-list', filters.hidden);
    const matching = items.filter(matches);

    const cols = filters.hidden ? 1 : Math.max(1, Math.floor((grid.clientWidth - 14) / 136));
    const rows = Math.max(
      1,
      Math.ceil(
        (grid.clientHeight + grid.scrollTop) /
          (filters.hidden ? 58 : Math.max(115, (grid.clientWidth - 24) / cols)),
      ),
    );
    limit = Math.max(limit, rows * cols);
    if (!append || !observer) observer = createMediaThumbnails({ api, grid });
    count.textContent = String(matching.length) + (feed && !feed.done ? '+' : '');
    const fragment = document.createDocumentFragment();
    for (const item of matching.slice(offset, limit)) {
      const tile = node('button', 'media-tile');
      tile.type = 'button';
      item.name ||= tr('ui.image_jointe', { value1: fragment.childElementCount + 1 });
      tile.title = item.path || item.name;
      const thumb = node('span', 'media-thumb is-' + item.kind);
      const ext = item.name.split('.').pop();
      thumb.append(node('span', 'media-format', (ext.length <= 7 ? ext : item.kind).toUpperCase()));
      tile.append(thumb, node('span', 'media-caption', item.name));
      const isVisual = item.kind === 'image' || item.kind === 'video';
      if (isVisual) {
        observer.observe(thumb, item);
      }
      tile.onclick = () => {
        if (isVisual) {
          const visuals = items.filter(matches).reverse();
          openMediaViewer(visuals, visuals.indexOf(item), { resolve, api, context: getContext, toast });
        } else if (item.kind === 'link') window.open(item.url, '_blank', 'noopener,noreferrer');
        else if (item.downloadUrl) {
          const link = document.createElement('a');
          link.href = item.downloadUrl;
          link.download = item.name;
          link.click();
        } else openDocument(item.path || item.name, { cwd: item.cwd, basePath: item.basePath });
      };
      tile.oncontextmenu = (event) =>
        mediaMenu(event, tile, item, { api, context: getContext(), onReference, toast, links });
      if (filters.hidden) {
        const label = tile.lastChild;
        const meta = item.domain || (item.size ? `${Math.ceil(item.size / 1024)} KB` : item.path);
        if (meta) label.append(node('small', '', meta));
      }
      fragment.append(tile);
    }
    const more = matching.length > limit || (feed && !feed.done);
    if (!matching.length && !more) fragment.append(node('p', 'media-status', tr(query ? 'mediaPanel.noResults' : 'mediaPanel.empty')));
    if (append) {
      grid.querySelector('.media-end')?.remove();
      grid.append(fragment);
    } else grid.replaceChildren(fragment);
    if (more) {
      const end = node('div', 'media-end');
      grid.append(end);
      sentinel.disconnect();
      sentinel.observe(end);
    }
  }
  async function more() {
    if (busy || root.hidden || !feed) return;
    if (!renewing && items.filter(matches).length > limit) {
      limit += Math.max(1, Math.floor(grid.clientWidth / 136));
      render(true);
      return;
    }
    if (feed.done) return;
    const source = feed;
    busy = true;
    try {
      const batch = await source.next();
      if (feed !== source) return;
      const available = await Promise.all(batch.map(check));
      if (feed === source) {
        const renewed = renewing;
        if (renewed) items = [];
        renewing = false;
        items.push(...batch.filter((_, i) => available[i]));
        render(!renewed);
      }
    } catch {
      if (feed !== source) return;
      const retry = node('button', 'secondary-button', tr('mediaPanel.retry'));
      retry.onclick = () => update(true);
      grid.replaceChildren(node('p', 'media-status', tr('mediaPanel.error')), retry);
    } finally {
      if (feed === source) busy = false;
    }
  }
  const sentinel = new IntersectionObserver(
    (entries) => {
      if (entries.some((e) => e.isIntersecting && grid.contains(e.target))) void more();
    },
    { root: grid },
  );
  let createMediaThumbnails, createMediaFeed;
  async function update(force = false) {
    if (root.hidden) return;
    const context = getContext(),
      { sessionId: id, run, cwd } = context;
    const next = JSON.stringify([id, run?.id, cwd, context.unavailable, context.online]);
    title.textContent = context.session?.title || tr('docking.media');
    const same = key === next;
    if (!force && !stale && same) return;
    // The same conversation: what is shown stays there until the new list comes.
    const kept = same && items.length > 0;
    stale = false;
    if (kept) stop();
    else reset();
    key = next;
    if (!kept) grid.scrollTop = 0;
    if (!createMediaFeed) {
      try {
        const [thumbs, history] = await Promise.all([
          import('./media-thumbnails.js'),
          import('./media-feed.js'),
        ]);
        if (key !== next || root.hidden) return;
        createMediaThumbnails = thumbs.createMediaThumbnails;
        createMediaFeed = history.createMediaFeed;
      } catch {
        if (key === next) grid.replaceChildren(node('p', 'media-status', tr('mediaPanel.error')));
        return;
      }
    }
    if (!context.online || (!id && !run)) return render();
    const source = createMediaFeed({
      api,
      marked,
      id,
      cwd,
      live: run?.messages || [],
      isCurrent: () => feed === source,
    });
    feed = source;
    renewing = kept;
    if (!kept) render();
    void more();
  }
  function stop() {
    feed = null;
    busy = false;
    sentinel.disconnect();
    clearTimeout(timer);
  }
  function reset() {
    stop();
    items = [];
    limit = 0;
    key = null;
    observer?.disconnect();
    clearTimeout(searchTimer);
    query = fold(search.value.trim());
    grid.replaceChildren();
  }
  return {
    root,
    update,
    dispose: reset,
    setDocked(next) {
      root.hidden = !next?.visible;
      if (!root.hidden) void update();
    },
    runDone(run) {
      if (getContext().sessionId !== run.sessionId) return;
      if (root.hidden) return (stale = true);
      clearTimeout(timer);
      timer = setTimeout(() => update(true), 500);
    },
  };
}
