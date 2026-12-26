import { t, bindAttribute } from './i18n.js';
import { onPressOutside } from './press-outside.js';
import { explorerFilters } from './tool-views.js';

export function explorerContext(context, filters) {
  const selected = (ids, items) => ids.filter((id) => !id || items.some((item) => item.id === id));
  const categories = selected(filters.categories, context.categories);
  const tags = selected(filters.tags, context.tags);
  const projects = categories.length
    ? context.projects.filter((p) => categories.includes(p.category || '')) : context.projects;
  const used = new Set(projects.map((p) => p.category));
  const matchSession = tags.length ? (session) => {
    const has = (id) => id ? session.tags?.includes(id) : !session.tags?.length;
    return filters.all ? tags.every(has) : tags.some(has);
  } : null;
  return { ...context, projects, query: '', archived: false, categories: context.categories.filter((c) => used.has(c.id)),
    filtered: !!(categories.length || tags.length), matchSession, tagSelection: [tags, filters.all] };
}

export function createExplorer({ entry, makeNavigation, getContext, persist, el, icon }) {
  const root = el('section', 'explorer-panel');
  root.hidden = true;
  root.dataset.explorer = entry.id;
  bindAttribute(root, 'aria-label', () => t('docking.explorer'));
  const bar = el('div', 'explorer-filters');
  const scroller = el('div', 'project-list');
  const list = el('div', 'session-list');
  scroller.append(list);
  root.append(bar, scroller);
  const navigation = makeNavigation({ root: list, scroller, reorder: false, idPrefix: `${entry.id}-`,
    read: (_key, fallback) => fallback, write: () => {} });
  const filters = entry.filters = explorerFilters(entry.filters);
  let lastContext, visible = false;
  const controls = [];
  const pressing = new AbortController();
  for (const kind of ['categories', 'tags']) {
    const details = el('details', 'explorer-filter');
    const summary = el('summary');
    const count = el('span', 'explorer-count');
    summary.append(el('span', '', () => t(`tags.${kind}`)), count, icon('chevron'));
    const popup = el('div', 'explorer-popup');
    if (kind === 'tags') {
      const modes = el('div', 'explorer-modes');
      for (const all of [false, true]) {
        const label = el('label');
        const input = el('input');
        input.type = 'radio'; input.name = `${entry.id}-match`; input.checked = filters.all === all;
        label.append(input, el('span', '', () => t(all ? 'explorer.all' : 'explorer.any')));
        input.onchange = () => { filters.all = all; changed(); };
        modes.append(label);
      }
      popup.append(modes);
    }
    const choices = el('div', 'explorer-choices');
    let signature;
    controls.push((items) => {
      const key = JSON.stringify(items);
      if (key !== signature) {
        signature = key;
        choices.replaceChildren();
        for (const item of [{ id: '' }, ...items]) {
          const input = el('input');
          input.type = 'checkbox'; input.value = item.id;
          const label = el('label');
          const text = el('span', item.id ? 'category-label' : '', () => item.label ?? t(
            kind === 'tags' ? 'explorer.no_tag' : 'explorer.no_category'));
          if (item.color) text.style.setProperty('--item-color', item.color);
          label.append(input, text);
          choices.append(label);
          input.onchange = () => {
            filters[kind] = [...choices.querySelectorAll('input:checked')].map((node) => node.value);
            changed();
          };
          input.checked = filters[kind].includes(item.id);
        }
      }
      const n = choices.querySelectorAll('input:checked').length;
      count.textContent = n || ''; count.hidden = !n;
    });
    popup.append(choices); details.append(summary, popup); bar.append(details);
    details.onkeydown = (event) => {
      if (event.key === 'Escape' && details.open) {
        event.stopPropagation(); details.open = false; summary.focus();
      }
    };
    // The keyboard went on to something else.
    details.onfocusout = ({ relatedTarget }) => {
      if (relatedTarget && !details.contains(relatedTarget)) details.open = false;
    };
    onPressOutside(() => [details], () => (details.open = false), pressing);
  }
  function update() {
    const context = getContext();
    if (!visible || !context || context === lastContext) return;
    lastContext = context;
    controls[0](context.categories); controls[1](context.tags);
    navigation.render(explorerContext(context, filters));
  }
  function changed() { persist(); lastContext = null; update(); }
  return { root, update, setDocked(next) {
    visible = !!next?.visible; root.hidden = !visible;
    if (visible) update();
    else for (const details of bar.children) details.open = false;
  }, dispose: () => pressing.abort() };
}
