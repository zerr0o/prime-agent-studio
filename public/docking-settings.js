import { t as tr, bindText, bindAttribute } from './i18n.js';
import { createDefaultLayout } from './docking-layout.js';
import { MAX_PRESETS, createPresetLayout, sameArrangement, validatePresets } from './docking-presets.js';

const $ = (id) => document.getElementById(id);
const el = (tag, cls = '', ...children) => {
  const node = document.createElement(tag);
  node.className = cls;
  node.append(...children);
  return node;
};
const isRetired = (item) => [1, 2, 3].includes(item?.layout?.version);

/**
 * The Layout dialog: the switch of the modular workspace, and its layouts, each
 * drawn as the workspace it gives. A layout holds geometry and anonymous slots,
 * never session data.
 *
 * `current` returns the layout on screen, `apply` shows one and tells whether it could.
 */
export function createDockingSettings({ opener, returnTo, icon, tabIcon, read, write, current, apply, onToggle }) {
  const dialog = $('docking-settings');
  const toggle = $('docking-toggle');
  const list = $('docking-layout-list');
  const saveCard = $('docking-save-card');
  const saveOpener = $('docking-new-layout');
  const form = $('docking-save-form');
  const nameField = $('docking-preset-name');
  const saveButton = $('docking-save-layout');
  const status = $('docking-preset-status');

  let saved = [];
  let replacing = null;
  let applying = false;

  /** Retired layouts are left out without losing the others of the same list. */
  function load() {
    const stored = read('docking.presets', null);
    if (!Array.isArray(stored?.items)) return [];
    return validatePresets({ ...stored, items: stored.items.filter((item) => !isRetired(item)) })?.items || [];
  }

  function say(key, name = '', error = false) {
    bindText(status, () => (key ? tr(key, { name }) : ''));
    status.classList.toggle('is-error', error);
  }

  /** The workspace in small: the same splits, a mark per tab, the icon of what each panel shows. */
  function drawing(layout) {
    const draw = (node) => {
      if (node.kind === 'group') {
        const tabs = el('span', 'docking-drawing-tabs');
        tabs.append(...node.panels.map((id) => el('span', id === node.active ? 'is-active' : '')));
        return el('span', 'docking-drawing-group', tabs, ...(node.active ? [tabIcon(node.active)] : []));
      }
      const parts = [draw(node.first), draw(node.second)];
      parts[0].style.flexGrow = node.ratio;
      parts[1].style.flexGrow = 1 - node.ratio;
      const split = el('span', 'docking-drawing-split', ...parts);
      split.dataset.direction = node.dir;
      return split;
    };
    const frame = el('span', 'docking-drawing', draw(layout.root));
    frame.setAttribute('aria-hidden', 'true');
    return frame;
  }

  function card(layout, title, name = '') {
    const label = el('span', 'docking-card-name');
    bindText(label, title);
    const load = el('button', 'docking-card-load', drawing(layout), label);
    load.type = 'button';
    load.dataset.layout = name;
    load.title = name;
    if (sameArrangement(layout, current())) load.setAttribute('aria-current', 'true');
    load.onclick = () => void use(layout);
    return el('li', 'docking-card', load, ...(name ? [removal(name)] : []));
  }

  /** The first press asks, the second one deletes. */
  function removal(name) {
    const button = el('button', 'docking-card-delete');
    button.type = 'button';
    let asking = false;
    const ask = (value) => {
      asking = value;
      button.classList.toggle('is-asking', value);
      if (value) bindText(button, () => tr('ui.supprimer'));
      else button.replaceChildren(icon('trash'));
      const text = () => tr(value ? 'docking.confirm_delete' : 'docking.delete_layout', { name });
      bindAttribute(button, 'title', text);
      bindAttribute(button, 'aria-label', text);
    };
    ask(false);
    button.onblur = () => ask(false);
    // Neither a double click nor a key held down is a second press.
    button.onkeydown = (event) => {
      if (event.repeat) event.preventDefault();
    };
    button.onclick = (event) => {
      if (event.detail > 1) return;
      if (!asking) return ask(true);
      if (!store(saved.filter((item) => item.name !== name))) return;
      say('docking.deleted', name);
      saveOpener.focus();
    };
    return button;
  }

  function draw() {
    for (const node of [...list.children]) if (node !== saveCard) node.remove();
    saveCard.before(
      card(createDefaultLayout(), () => tr('docking.default')),
      ...saved.map(({ name, layout }) => card(layout, () => name, name)),
    );
    saveOpener.querySelector('.docking-drawing')?.remove();
    saveOpener.prepend(drawing(current()));
  }

  async function use(layout) {
    if (applying) return;
    applying = true;
    say('');
    try {
      if (await apply(layout)) dialog.close();
      else say('docking.load_failed', '', true);
    } finally {
      applying = false;
    }
  }

  function store(items) {
    const next = validatePresets({ version: 1, items });
    if (!next || write('docking.presets', next) === false) {
      say('docking.save_failed', '', true);
      return false;
    }
    saved = next.items;
    draw();
    return true;
  }

  function askReplace(name) {
    replacing = name;
    bindText(saveButton, () => tr(name ? 'docking.overwrite' : 'ui.enregistrer'));
  }

  function naming(open) {
    form.hidden = !open;
    saveOpener.setAttribute('aria-expanded', String(open));
    askReplace(null);
    nameField.value = '';
    say('');
    if (open) nameField.focus();
  }

  function save() {
    const name = nameField.value.trim();
    if (!name) {
      say('docking.name_required', '', true);
      nameField.focus();
      return;
    }
    const entry = { name, layout: createPresetLayout(current()) };
    const index = saved.findIndex((item) => item.name.toLowerCase() === name.toLowerCase());
    if (index >= 0 && replacing !== name) {
      askReplace(name);
      say('docking.confirm_overwrite', name);
      return;
    }
    if (index < 0 && saved.length >= MAX_PRESETS) {
      say('docking.preset_limit', '', true);
      return;
    }
    if (!store(index < 0 ? [...saved, entry] : saved.map((item, i) => (i === index ? entry : item)))) return;
    naming(false);
    say('docking.saved', name);
    saveOpener.focus();
  }

  function show({ saving = false } = {}) {
    saved = load();
    draw();
    dialog.showModal();
    opener.setAttribute('aria-expanded', 'true');
    naming(saving);
  }
  opener.onclick = () => show();
  dialog.addEventListener('close', () => {
    opener.setAttribute('aria-expanded', 'false');
    returnTo().focus({ preventScroll: true });
  });
  toggle.onchange = () => onToggle(toggle.checked);
  saveOpener.onclick = () => naming(form.hidden);
  const cancel = () => {
    naming(false);
    saveOpener.focus();
  };
  $('docking-preset-cancel').onclick = cancel;
  nameField.oninput = () => {
    askReplace(null);
    say('');
  };
  form.onkeydown = (event) => {
    if (event.key === 'Enter' && event.repeat) event.preventDefault();
    if (event.key !== 'Escape') return;
    event.preventDefault();
    cancel();
  };
  form.onsubmit = (event) => {
    event.preventDefault();
    save();
  };

  return {
    get open() {
      return dialog.open;
    },
    show,
    refresh({ enabled, available, active }) {
      toggle.checked = enabled;
      toggle.disabled = !available;
      $('docking-layouts').hidden = !active;
      if (dialog.open && active) draw();
    },
  };
}
