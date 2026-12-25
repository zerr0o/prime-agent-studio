import {
  t as tr,
  bindText,
  bindAttribute,
  translatedOption,
  onLanguageChange,
  translateKnown,
} from './i18n.js';
import { thinkingLabels } from './reasoning.js';
import { setupSkillsField, skillsField } from './skill-picker.js';

export const modelThinkingFields = (prefix, { subagent = true } = {}) => `<div class="subagent-controls">
          <div class="subagent-model-field"><label id="${prefix}-model-label" data-i18n="ui.modele">Modèle</label>
            <button id="${prefix}-model" class="model-picker-button" type="button" aria-haspopup="dialog" aria-controls="model-dialog" aria-expanded="false">
              <span class="subagent-model-icon"></span>
              <span class="model-picker-selection"><span class="model-picker-name"></span><span class="model-picker-provider"></span></span>
              <span class="model-picker-chevron"></span>
            </button>
          </div>
          <div class="subagent-thinking-field">
            <label for="${prefix}-thinking" data-i18n="ui.reflexion_3">Réflexion</label>
            <select id="${prefix}-thinking"></select>
          </div>
          ${skillsField(`${prefix}-skills`, subagent)}
        </div>`;

export function paintThinking(thinkingSelect, draft, model, defaultKey, preserve = true) {
  const option = (value, label) => translatedOption(label, value);
  const levels = model
    ? model.thinkingLevels || (model.reasoning ? Object.keys(thinkingLabels) : ['off'])
    : Object.keys(thinkingLabels);
  thinkingSelect.replaceChildren(option('', () => tr(defaultKey)));
  for (const level of levels) thinkingSelect.append(option(level, thinkingLabels[level] || level));
  if (draft.thinking && !levels.includes(draft.thinking)) {
    if (preserve) {
      const missing = option(draft.thinking, () =>
        tr('common.unavailable', { value1: thinkingLabels[draft.thinking] || draft.thinking }),
      );
      missing.disabled = true;
      thinkingSelect.append(missing);
    } else draft.thinking = '';
  }
  thinkingSelect.value = draft.thinking;
}

export function createSubagentSettings({
  api,
  root,
  getModels,
  openModelPicker,
  skillPicker,
  skillsCwd,
  icon,
  project = false,
  prefix: prefixOverride,
}) {
  // Scoped prefix for multi-instance hosts. Default preserves legacy IDs.
  // Clones pass a unique prefix (e.g. `tool-agents-<nonce>--project-subagent`)
  // so model/thinking/save IDs never collide across instances. All lookups
  // stay scoped to `root`, so duplicate legacy IDs cannot leak across roots.
  const prefix = prefixOverride || (project ? 'project-subagent' : 'default-subagent');
  let data = null,
    cwd = '',
    busy = false,
    generation = 0,
    needsLoad = true;
  let context = {},
    policy = { model: '', thinking: '', level3: { model: '', thinking: '' } };
  root.innerHTML = `
    <form class="subagent-form">
      <div class="subagent-heading">
        <h3>${project ? tr('ui.sous_agents_du_projet') : tr('agents.subagents')}</h3>
        ${
          project
            ? '<select class="subagent-scope" aria-label="Réglages des sous-agents du projet" data-i18n-aria-label="ui.reglages_des_sous_agents_du_projet"><option value="global" data-i18n="agents.global">Globaux</option><option value="project" data-i18n="ui.ce_projet">Ce projet</option></select>'
            : ''
        }
      </div>
      <fieldset class="subagent-fields">
        ${modelThinkingFields(prefix)}
        <h3 data-i18n="agents.level3">${tr('agents.level3')}</h3>
        ${modelThinkingFields(`${prefix}-level3`)}
      </fieldset>
      <p class="subagent-status" role="status"></p>
      ${project ? '' : '<p class="model-defaults-note" data-i18n="ui.valeurs_par_defaut_pour_tous_les_projets_les_reglages_propres_a_u">Valeurs par défaut pour tous les projets. Les réglages propres à un projet se trouvent dans l’onglet Agents d’une session. Les choix explicites restent prioritaires ; les sous-agents déjà créés conservent leurs réglages.</p>'}
      <p class="subagent-error form-error" role="alert" hidden></p>
      <button class="subagent-reload inspector-refresh" type="button" hidden data-i18n="ui.recharger_les_reglages">Recharger les réglages</button>
    </form>`;
  const $ = (selector) => root.querySelector(selector);
  // Instance prefixes embed tool ids (`tool:agents:<nonce>`); raw colons are
  // valid in HTML ids and getElementById, but `#a:b` parses as pseudo-classes
  // in querySelector. Escape logical IDs (native CSS.escape in browsers).
  const escapeCssId = (value) =>
    typeof CSS !== 'undefined' && CSS?.escape
      ? CSS.escape(value)
      : String(value).replace(/[^A-Za-z0-9_-]/g, (ch) => `\\${ch}`);
  const byId = (id) => root.querySelector(`#${escapeCssId(id)}`);
  bindText($('.subagent-heading h3'), () => tr(project ? 'ui.sous_agents_du_projet' : 'agents.subagents'));
  function setupLevel(nested) {
    const id = nested ? `${prefix}-level3` : prefix;
    const defaultLabel = nested ? 'agents.inherit_level2' : 'ui.defaut_du_moteur';
    const defaultDetail = nested ? 'agents.inherit_level2' : 'ui.modele_natif_sinon_parent';
    const modelButton = byId(`${id}-model`),
      thinkingSelect = byId(`${id}-thinking`);
    modelButton.querySelector('.subagent-model-icon').append(icon('model'));
    modelButton.querySelector('.model-picker-chevron').append(icon('chevron'));
    byId(`${id}-model-label`).setAttribute('for', modelButton.id);
    function paint(preserve = true) {
      const draft = nested ? policy.level3 : policy;
      const model = getModels().find((m) => m.id === draft.model);
      const name =
        model?.name ||
        (draft.model ? tr('common.unavailable', { value1: draft.model }) : tr(defaultLabel));
      modelButton.value = draft.model;
      bindText(modelButton.querySelector('.model-picker-name'), () => name);
      bindText(
        modelButton.querySelector('.model-picker-provider'),
        () => model?.provider || (draft.model ? tr('ui.modele_indisponible') : tr(defaultDetail)),
      );
      bindAttribute(modelButton, 'title', () => draft.model || tr(defaultDetail));
      bindAttribute(modelButton, 'aria-label', () =>
        tr('ui.modele_des_sous_agents', { value1: name, value2: model ? ', ' + model.id : '' }),
      );
      paintThinking(thinkingSelect, draft, model, nested ? 'agents.inherit_level2' : 'ui.niveau_parent', preserve);
    }
    modelButton.onclick = () => {
      const draft = nested ? policy.level3 : policy;
      paint();
      const turn = generation;
      openModelPicker({
        button: modelButton,
        value: draft.model,
        get title() {
          return tr('ui.modele_des_sous_agents_2');
        },
        get defaultLabel() {
          return tr(defaultLabel);
        },
        get defaultDetail() {
          return tr(defaultDetail);
        },
        onSelect(model) {
          if (turn !== generation || busy || !data) return;
          draft.model = model;
          paint(false);
          void save();
        },
      });
    };
    thinkingSelect.onchange = () => {
      const draft = nested ? policy.level3 : policy;
      draft.thinking = thinkingSelect.value;
      void save();
    };
    const paintSkills = setupSkillsField(byId(`${id}-skills`), {
      icon,
      picker: skillPicker,
      title: () => tr(nested ? 'agents.level3' : 'presets.level2'),
      inherit: nested ? 'agents.inherit_level2' : 'skills.inherit_main',
      cwd: () => (project ? cwd : skillsCwd()),
      get: () => (nested ? policy.level3 : policy).skills,
      set(value) {
        if (busy || !data) return;
        const draft = nested ? policy.level3 : policy;
        if (value === undefined) delete draft.skills;
        else draft.skills = value;
        void save();
      },
    });
    return (preserve) => {
      paint(preserve);
      paintSkills();
    };
  }
  const paintLevels = [setupLevel(false), setupLevel(true)];
  function error(message = '') {
    bindText($('.subagent-error'), () => translateKnown(message));
    $('.subagent-error').hidden = !message;
  }
  function controls() {
    const disabled = busy || !data || (project && (context.readOnly || !context.online));
    $('.subagent-fields').hidden = project && (!data || $('.subagent-scope').value === 'global');
    $('.subagent-fields').disabled = disabled;
    if (project) $('.subagent-scope').disabled = disabled;
  }
  function render(preserve = true) {
    for (const paint of paintLevels) paint(preserve);
    if (project) $('.subagent-scope').value = data?.project === null ? 'global' : 'project';
    controls();
  }
  function status(message) {
    bindText($('.subagent-status'), () => message);
  }
  function savedStatus() {
    status(() =>
      project
        ? tr('ui.prochaines_delegations_2', {
            value1: data.project === null ? tr('ui.reglages_globaux') : tr('ui.reglages_du_projet'),
          })
        : tr('ui.applique_aux_prochaines_delegations_dans_tous_les_projets'),
    );
  }
  const endpoint = () =>
    project ? `/api/project-subagent-defaults?cwd=${encodeURIComponent(cwd)}` : '/api/subagent-defaults';
  function applyResponse(next) {
    data = next;
    const source = project ? data.effective : data.global;
    const level = (value) => ({
      model: value?.model || '',
      thinking: value?.thinking || '',
      ...(value?.skills && { skills: value.skills }),
    });
    policy = { ...level(source), level3: level(source?.level3) };
    $('.subagent-reload').hidden = true;
    render();
    savedStatus();
  }
  async function load() {
    const turn = ++generation;
    busy = true;
    needsLoad = false;
    error();
    status(() => tr('ui.chargement_des_reglages'));
    controls();
    try {
      const response = await api(endpoint());
      if (turn !== generation) return;
      applyResponse(response);
    } catch (e) {
      if (turn !== generation) return;
      data = null;
      status(() => tr('ui.reglages_indisponibles'));
      error(() =>
        e.status === 404
          ? tr('ui.rechargez_le_studio_apres_sa_mise_a_jour_pour_acceder_a_ces_regla')
          : translateKnown(e.message),
      );
      $('.subagent-reload').hidden = false;
    } finally {
      if (turn === generation) {
        busy = false;
        controls();
      }
    }
  }
  async function save(selected = policy) {
    if (busy || !data || (project && (context.readOnly || !context.online))) return;
    const turn = ++generation;
    const body = { revision: data.revision, policy: selected, ...(project ? { cwd } : {}) };
    busy = true;
    controls();
    error();
    status(() => tr('common.saving'));
    try {
      const saved = await api(endpoint(), { method: 'POST', body });
      if (turn !== generation) return;
      applyResponse(saved);
      document.dispatchEvent(
        new CustomEvent('subagent-defaults-changed', { detail: { source: root, cwd: project ? cwd : null } }),
      );
    } catch (e) {
      if (turn !== generation) return;
      status(() => tr('ui.modification_non_enregistree'));
      if (project) $('.subagent-scope').value = data.project === null ? 'global' : 'project';
      error(translateKnown(e.message));
      $('.subagent-reload').hidden = false;
    } finally {
      if (turn === generation) {
        busy = false;
        controls();
      }
    }
  }
  if (project)
    $('.subagent-scope').onchange = () => {
      void save($('.subagent-scope').value === 'global' ? null : policy);
    };
  $('.subagent-form').onsubmit = (event) => {
    event.preventDefault();
  };
  $('.subagent-reload').onclick = () => void load();
  function update(next = context) {
    context = next;
    if (!project) return;
    const nextCwd = context.enabled ? context.cwd || '' : '';
    if (cwd !== nextCwd) {
      generation++;
      cwd = nextCwd;
      data = null;
      busy = false;
      needsLoad = true;
      error();
      policy = { model: '', thinking: '', level3: { model: '', thinking: '' } };
      render();
    }
    root.hidden = !cwd;
    controls();
    if (cwd && context.active && context.online && needsLoad && !busy) void load();
  }
  const onDefaultsChanged = (event) => {
    if (!project || event.detail.source === root || (event.detail.cwd && event.detail.cwd !== cwd)) return;
    needsLoad = true;
    update();
  };
  document.addEventListener('subagent-defaults-changed', onDefaultsChanged);
  const stopLanguage = onLanguageChange(() => {
    if (!root.isConnected) return;
    render();
    if (data && !busy) savedStatus();
  });
  render();
  return {
    open: load,
    update,
    destroy() {
      generation++;
      document.removeEventListener('subagent-defaults-changed', onDefaultsChanged);
      try {
        stopLanguage?.();
      } catch {}
    },
  };
}
