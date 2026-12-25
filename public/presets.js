import { t as tr, translateDOM, translateKnown } from './i18n.js';
import { modelThinkingFields, paintThinking } from './subagent-settings.js';
import { setupSkillsField, skillsLabel } from './skill-picker.js';
import { sameSkills } from './skill-selection.js';

const empty = () => ({ model: '', thinking: '' });
const same = (a, b) => (a?.model || '') === (b?.model || '') && (a?.thinking || '') === (b?.thinking || '') && sameSkills(a?.skills, b?.skills);
const levels = { main: 'presets.main', level2: 'presets.level2', level3: 'agents.level3' };
const button = (label, action, cls = 'secondary-button') => {
  const node = document.createElement('button');
  node.type = 'button';
  node.className = cls;
  node.textContent = label;
  node.onclick = action;
  return node;
};

export function createPresetEditor({ $, api, state, icon, openModelPicker, applyStudioPreferences, autosave, skillPicker, skillsCwd }) {
  const form = $('preset-form'), list = $('preset-list'), add = $('preset-add');
  let snapshot;
  function show() {
    snapshot = state.studioPreferences;
    form.hidden = true;
    list.hidden = false;
    list.replaceChildren();
    const presets = snapshot?.presets || [];
    add.hidden = state.readOnly || presets.length >= 4;
    for (const [i, preset] of presets.entries()) {
      const row = document.createElement('div'), label = document.createElement('strong');
      row.className = 'preset-row';
      label.textContent = preset.name;
      const edit = button(tr('ui.modifier'), () => editPreset(i));
      edit.setAttribute('aria-label', tr('common.editName', { value1: preset.name }));
      const del = button(tr('ui.supprimer'), () => {
        if (!state.readOnly && confirm(tr('presets.delete', { value1: preset.name }))) {
          list.inert = add.disabled = true;
          autosave.schedule(async () => {
            try { await save(presets.filter((_, n) => n !== i)); }
            finally { list.inert = add.disabled = false; show(); focusList(); }
          });
        }
      });
      del.setAttribute('aria-label', tr('common.deleteName', { value1: preset.name }));
      row.append(label, edit, del);
      list.append(row);
    }
  }
  const focusList = () => $('model-config-dialog').open && (add.hidden ? list.querySelector('button') : add)?.focus();
  async function save(presets) {
    if (state.readOnly) return;
    try {
      snapshot = await api('/api/studio-preferences', {
        method: 'PATCH', body: { presets, revision: snapshot.revision },
      });
      applyStudioPreferences(snapshot);
    } catch (error) {
      // Do not rebase a stale preset array on a different device's revision.
      if (error.status === 409) {
        const latest = await api('/api/studio-preferences').catch(() => null);
        if (latest) applyStudioPreferences(latest);
      }
      throw error;
    }
  }
  function editPreset(index) {
    if (state.readOnly) return;
    const presets = snapshot?.presets || [];
    const draft = presets[index] ? structuredClone(presets[index]) : { name: '', main: empty(), level2: empty(), level3: empty() };
    add.hidden = list.hidden = true;
    form.hidden = false;
    form.innerHTML = `<label for="preset-name" data-i18n="presets.name"></label><input id="preset-name" required maxlength="60" />` +
      Object.entries(levels).map(([id, title]) => `<fieldset><legend data-i18n="${title}"></legend>${modelThinkingFields(`preset-${id}`, { subagent: id !== 'main' })}</fieldset>`).join('') +
      `<div class="preset-actions"><button type="button" class="secondary-button" data-i18n="ui.retour"></button></div>`;
    translateDOM(form);
    const name = $('preset-name');
    name.value = draft.name;
    name.focus();
    function changed(delayed = false) {
      draft.name = name.value.trim();
      const valid = draft.name && !/[\x00-\x1f\x7f]/.test(draft.name);
      name.setAttribute('aria-invalid', String(!valid));
      if (!valid) { autosave.schedule(null); return; }
      const next = [...presets]; next[index] = structuredClone(draft);
      autosave.schedule(() => save(next), delayed);
    }
    name.oninput = () => changed(true);
    name.onblur = () => void autosave.flush();
    for (const [id, title] of Object.entries(levels)) {
      const control = $(`preset-${id}-model`), sel = $(`preset-${id}-thinking`), item = draft[id];
      const modelDefault = id === 'level3' ? 'agents.inherit_level2' : id === 'level2' ? 'ui.defaut_du_moteur' : 'presets.default';
      const thinkDefault = id === 'level2' ? 'ui.niveau_parent' : id === 'level3' ? 'agents.inherit_level2' : 'ui.effort_par_defaut';
      control.querySelector('.subagent-model-icon').append(icon('model'));
      control.querySelector('.model-picker-chevron').append(icon('chevron'));
      control.setAttribute('aria-label', tr(title));
      function paint(preserve) {
        const m = state.models.find((m) => m.id === item.model);
        control.querySelector('.model-picker-name').textContent = m?.name || item.model || tr(modelDefault);
        control.querySelector('.model-picker-provider').textContent = m?.provider || '';
        paintThinking(sel, item, m, thinkDefault, preserve);
      }
      paint(true);
      sel.onchange = () => { item.thinking = sel.value; changed(); };
      setupSkillsField($(`preset-${id}-skills`), { icon, picker: skillPicker, title: () => tr(title), cwd: skillsCwd,
        inherit: { main: 'presets.default', level2: 'skills.inherit_main', level3: 'agents.inherit_level2' }[id],
        get: () => item.skills,
        set(value) {
          if (value === undefined) delete item.skills;
          else item.skills = value;
          changed();
        } });
      control.onclick = () => openModelPicker({ button: control, title: tr(title), value: item.model,
        defaultLabel: tr(modelDefault), onSelect(model) { item.model = model; paint(false); changed(); } });
    }
    form.querySelector('.preset-actions button').onclick = async () => { await autosave.flush(); show(); focusList(); };
    form.onsubmit = (e) => { e.preventDefault(); void autosave.flush(); };
  }
  add.onclick = () => editPreset(snapshot?.presets?.length || 0);
  // Another setting of the same document was saved here: keep the presets being edited valid.
  function rebase(next) {
    if (JSON.stringify(next.presets) === JSON.stringify(snapshot?.presets)) snapshot = next;
  }
  return { show, rebase };
}

export function createPresetCards({ api, state, icon, toast, openEditor, refresh, updateComposer, setMain, current, modelName }) {
  const cache = new Map(), pending = new Set(), signatures = new WeakMap();
  const endpoint = (cwd) => `/api/project-subagent-defaults?cwd=${encodeURIComponent(cwd)}`;
  const defaults = () => ({ model: state.modelCatalogDefault || '', thinking: state.modelCatalogThinking || '', skills: state.studioPreferences?.defaultSkills ?? 'all' });
  const mainFor = (p) => ({ model: p?.main.model || defaults().model, thinking: p ? p.main.thinking : defaults().thinking, skills: p?.main.skills ?? defaults().skills });
  function invalidate(event) {
    const cwd = event.detail?.cwd;
    if (cwd) cache.delete(cwd); else cache.clear();
    refresh();
  }
  document.addEventListener('subagent-defaults-changed', invalidate);
  window.addEventListener('focus', () => { cache.clear(); refresh(); });
  function render(grid, view) {
    if (!grid || state.readOnly) return;
    const { cwd, main } = current(view), presets = state.studioPreferences?.presets || [];
    if (cwd && state.online && !cache.has(cwd)) {
      const entry = {}; cache.set(cwd, entry);
      api(endpoint(cwd)).then((result) => { entry.project = result.project; refresh(); }).catch(() => {});
    }
    const project = cwd ? cache.get(cwd)?.project : null;
    const active = (!cwd || project === null) && same(main, defaults()) ? -1 : presets.findIndex((p) =>
      same(main, mainFor(p)) && (!cwd || (project && same(p.level2, project) && same(p.level3, project.level3))));
    const isDefault = (!cwd || project === null) && same(main, defaults());
    const busy = pending.has(cwd || view) || !state.online || state.sending;
    const subagentSkills = !state.version?.without?.includes('subagent-skills');
    const signature = JSON.stringify([subagentSkills, view?.id, view?.token, cwd, presets, active, isDefault, busy, document.documentElement.lang, defaults()]);
    if (signatures.get(grid) === signature) return;
    signatures.set(grid, signature);
    const focused = grid.contains(document.activeElement) ? document.activeElement?.dataset.preset : null;
    grid.replaceChildren();
    const card = (key, title, symbol, selected, action, preset = null) => {
      const node = button('', action, 'preset-card');
      node.dataset.preset = key;
      node.disabled = busy;
      node.append(icon(symbol), document.createTextNode(title));
      if (preset) {
        // Main agent, then level 2, then level 3, top to bottom.
        const names = [
          modelName(preset.main.model || defaults().model),
          preset.level2.model ? modelName(preset.level2.model) : tr('ui.defaut_du_moteur'),
          preset.level3.model ? modelName(preset.level3.model) : tr('agents.inherit_level2'),
        ].map((name, i) => {
          const { skills } = [preset.main, preset.level2, preset.level3][i];
          return skills === undefined || (i && !subagentSkills) ? name : `${name} · ${skillsLabel(skills)}`;
        });
        const chain = document.createElement('span');
        chain.className = 'preset-chain';
        names.forEach((name, i) => {
          if (i) chain.append(icon('arrow-down', 'preset-chain-arrow'));
          const item = document.createElement('span');
          item.textContent = name;
          chain.append(item);
        });
        node.classList.add('has-chain');
        node.append(chain);
        node.setAttribute('aria-label', `${title} : ${names.join(' → ')}`);
      }
      if (selected !== null) node.setAttribute('aria-pressed', String(selected));
      if (!cwd && key !== 'create') node.title = tr('presets.noProject');
      grid.append(node);
      if (focused === key) node.focus({ preventScroll: true });
    };
    async function apply(p) {
      if (state.readOnly || busy || pending.has(cwd || view)) return;
      const token = view?.token, main = mainFor(p);
      if (p?.main.model && !state.models.some((m) => m.id === main.model && m.availability !== 'unavailable')) {
        toast(() => tr('model.unavailableSelection'), true); return;
      }
      pending.add(cwd || view);
      updateComposer(view);
      try {
        if (cwd) {
          const { revision, project } = await api(endpoint(cwd));
          if (p || project !== null) await api(endpoint(cwd), { method: 'POST', body: {
            cwd, revision, policy: p ? { ...p.level2, level3: p.level3 } : null,
          } });
          document.dispatchEvent(new CustomEvent('subagent-defaults-changed', { detail: { cwd, source: grid } }));
        }
        if (view?.token === token && current(view).cwd === cwd && !view?.sessionId && !view?.viewRunId) setMain(view, main, !p);
      } catch (error) { toast(translateKnown(error.message), true); }
      finally { pending.delete(cwd || view); updateComposer(); }
    }
    card('default', tr('presets.default'), isDefault ? 'check' : 'model', isDefault, () => void apply(null));
    presets.forEach((p, i) => card(String(i), p.name, active === i ? 'check' : 'model', active === i, () => void apply(p), p));
    if (presets.length < 4) card('create', tr('presets.create'), 'plus', null, openEditor);
  }
  return { render, applying: (view) => pending.has(current(view).cwd || view) };
}
