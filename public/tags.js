import { t, bindText, bindAttribute } from './i18n.js';

function node(type, cls, text) {
  const el = document.createElement(type);
  if (cls) el.className = cls;
  if (text) el.textContent = text;
  if (type === 'button') el.type = 'button';
  return el;
}
function action(key, cls) {
  const el = node('button', cls);
  bindText(el, () => t(key));
  return el;
}
export function badge(item) {
  const el = node('span', 'tag-capsule', item.label);
  el.style.setProperty('--item-color', item.color);
  el.title = item.label;
  return el;
}
export function appendTags(button, ids, tags) {
  const items = ids?.map((id) => tags.get(id)).filter(Boolean);
  if (!items?.length) return;
  const column = node('span', 'tagged-title');
  const list = node('span', 'tag-capsules');
  list.append(...items.map(badge));
  column.append(button.firstChild, list);
  button.append(column);
}

export function sectionHeading(label, key, open, searching, toggle, icon) {
  const heading = node('h2', 'project-group-label');
  const button = node('button', 'projects-disclosure');
  button.dataset.navigationKey = key;
  button.disabled = searching;
  button.setAttribute('aria-expanded', String(open || searching));
  button.onclick = toggle;
  button.append(label, node('span', 'project-group-count', '0'), icon('chevron'));
  heading.append(button);
  return heading;
}

export function categoryGroups(root, categories, closed, searching, toggle, icon) {
  const groups = new Map();
  for (const item of categories) {
    const group = node('section', 'category-group');
    group.dataset.category = item.id;
    const label = node('span', 'category-label', item.label);
    label.style.setProperty('--item-color', item.color);
    group.append(sectionHeading(label, `category:${item.id}`, !closed[item.id], searching, () => toggle(item.id), icon));
    if (!closed[item.id] && !searching) {
      const hint = node('p', 'category-hint');
      bindText(hint, () => t('tags.drop'));
      group.append(hint);
    }
    if (searching) group.hidden = true;
    root.append(group);
    groups.set(item.id, group);
  }
  return groups;
}

export function categoryDrop(isEnabled, assign) {
  let highlighted;
  const at = (x, y) => document.elementFromPoint(x, y)?.closest('#session-list .category-group');
  const cancel = () => { highlighted?.classList.remove('category-drop'); highlighted = null; };
  return {
    isEnabled,
    preview({ clientX, clientY, entry }) {
      cancel();
      const target = at(clientX, clientY);
      highlighted = target?.dataset.category !== entry.dataset.category ? target : null;
      highlighted?.classList.add('category-drop');
      return !!highlighted;
    },
    cancel,
    drop({ cwd, x, y }) {
      const id = at(x, y)?.dataset.category;
      if (id) return assign({ kind: 'project', cwd, id });
    },
  };
}

// Inline disclosure inside the existing, viewport-clamped menu (also on touch).
export function setupTagMenu(button, items, selected, assign, manage, multiple) {
  const list = button.nextElementSibling;
  list.hidden = true;
  list.replaceChildren();
  button.setAttribute('aria-expanded', 'false');
  button.onclick = () => {
    list.hidden = !list.hidden;
    button.setAttribute('aria-expanded', String(!list.hidden));
    if (!list.hidden) list.querySelector('button')?.focus();
  };
  for (const item of items) {
    const option = node('button');
    option.setAttribute('role', multiple ? 'menuitemcheckbox' : 'menuitemradio');
    option.setAttribute('aria-checked', String(selected(item.id)));
    if (item.id) option.append(badge(item));
    else bindText(option, () => t('ui.aucune'));
    let pending = false;
    option.onclick = async () => {
      if (pending) return;
      pending = true;
      const next = option.getAttribute('aria-checked') !== 'true';
      try {
        if (await assign(item.id, next)) option.setAttribute('aria-checked', String(next));
      } finally { pending = false; }
    };
    list.append(option);
  }
  if (manage) {
    const open = action('tags.manage');
    open.setAttribute('role', 'menuitem');
    open.onclick = manage;
    list.append(open);
  }
}

export function tagSettings(panel, { state, icon, save, selectColor, palette }) {
  const iconButton = (key, name, cls) => {
    const button = node('button', `icon-button small ${cls}`);
    bindAttribute(button, 'aria-label', () => t(key));
    bindAttribute(button, 'title', () => t(key));
    button.append(icon(name));
    return button;
  };
  panel.replaceChildren();
  for (const [kind, items, title] of [['tag', state.tags, 'tags.tags'], ['category', state.categories, 'tags.categories']]) {
    const section = node('section', 'tag-settings-section');
    section.dataset.kind = kind;
    const heading = node('div', 'tag-setting-row');
    const h = node('h3');
    bindText(h, () => t(title));
    const add = action('ui.ajouter', 'secondary-button');
    add.prepend(icon('plus'));
    heading.append(h, add);
    section.append(heading);
    panel.append(section);
    const open = (item, opener) => {
      panel.querySelector('.tag-editor')?.remove();
      const form = node('form', 'tag-editor');
      const label = node('input');
      label.type = 'text'; label.required = true; label.maxLength = 100;
      bindAttribute(label, 'aria-label', () => t('tags.label'));
      bindAttribute(label, 'placeholder', () => t('tags.label'));
      label.value = item?.label || '';
      const colors = node('div', 'project-color-group');
      colors.append(palette.querySelector('.project-color-row').cloneNode(true));
      colors.querySelector('[data-project-color="transparent"]').remove();
      for (const swatch of colors.querySelectorAll('button')) swatch.setAttribute('role', 'radio');
      colors.setAttribute('role', 'radiogroup');
      bindAttribute(colors, 'aria-label', () => t('tags.color'));
      selectColor(colors, item?.color || '#3b82f6');
      colors.onclick = (event) => {
        const swatch = event.target.closest('[data-project-color]');
        if (swatch) selectColor(colors, swatch.dataset.projectColor);
      };
      colors.oninput = (event) => selectColor(colors, event.target.value);
      const submit = action('ui.enregistrer', 'primary-button');
      submit.type = 'submit';
      const cancel = action('ui.annuler', 'secondary-button');
      cancel.onclick = () => { form.remove(); opener.focus(); };
      form.onsubmit = async (e) => {
        e.preventDefault();
        if (submit.disabled || !label.value.trim()) return;
        submit.disabled = true;
        if (await save({ kind, id: item?.id, label: label.value, color: colors.dataset.color })) refresh(kind);
        submit.disabled = false;
      };
      form.append(label, colors, submit, cancel);
      opener.parentElement.after(form);
      label.focus();
    };
    add.onclick = () => open(null, add);
    for (const item of items || []) {
      const row = node('div', 'tag-setting-row');
      const rename = iconButton('ui.modifier', 'pencil', '');
      rename.onclick = () => open(item, rename);
      const remove = iconButton('ui.supprimer', 'trash', 'danger-text');
      remove.onclick = async () => {
        if (!window.confirm(t('tags.confirm', { name: item.label }))) return;
        if (await save({ kind, id: item.id, deleted: true })) refresh(kind);
      };
      row.append(badge(item), rename, remove);
      section.append(row);
    }
  }
  function refresh(kind) {
    tagSettings(panel, { state, icon, save, selectColor, palette });
    panel.querySelector(`[data-kind="${kind}"] button`)?.focus();
  }
}
