import { t as tr, bindText, onLanguageChange, translateKnown } from './i18n.js';
import { skillTokens } from './skill-selection.js';

const node = (tag, className, text) => {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text) bindText(element, text);
  return element;
};
const search = (text) => String(text || '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

// Short value shown on the buttons. inherit: wording of an unset subagent level.
export function skillsLabel(value, inherit) {
  if (value === undefined && inherit) return tr(inherit);
  if (value === undefined || value === 'all') return tr('skills.all');
  return value.length ? tr('count.skills', { count: value.length }) : tr('skills.none');
}

export const skillsField = (id, subagent) => `<div class="skills-field${subagent ? ' is-subagent' : ''}"><label for="${id}" data-i18n="skills.title">Skills</label>
  <button id="${id}" class="model-picker-button" type="button" aria-haspopup="dialog" aria-controls="skills-dialog">
    <span class="subagent-model-icon"></span>
    <span class="model-picker-selection"><span class="model-picker-name"></span></span>
    <span class="model-picker-chevron"></span>
  </button></div>`;

export function setupSkillsField(button, { icon, picker, title, inherit, cwd, get, set }) {
  button.querySelector('.subagent-model-icon').append(icon('sparkles'));
  button.querySelector('.model-picker-chevron').append(icon('chevron'));
  const paint = () => {
    bindText(button.querySelector('.model-picker-name'), () => skillsLabel(get(), inherit));
    button.setAttribute('aria-label', `${tr('skills.title')} · ${title()} · ${skillsLabel(get(), inherit)}`);
  };
  button.onclick = () => picker.open({ title, inherit, cwd: cwd(), value: get(), onSelect: (value) => { set(value); paint(); } });
  paint();
  return paint;
}

export function createSkillPicker({ api, icon }) {
  const $ = (id) => document.getElementById(id);
  const dialog = $('skills-dialog'), list = $('skills-list'), field = $('skills-search');
  const cache = new Map();
  let target = null, skills = null, failure = '', checked = new Set(), inherited = false, turn = 0;

  const cost = (names) => skills.reduce((sum, skill) => sum + (names(skill) ? skill.tokens : 0), 0);
  const tokens = (value) => tr('skills.tokens', { value1: value.toLocaleString(document.documentElement.lang || undefined) });
  const shown = () => {
    const query = search(field.value);
    return (skills || []).filter((skill) => search(`${skill.name} ${skill.description}`).includes(query));
  };
  async function load(cwd) {
    const hit = cache.get(cwd);
    if (hit && hit.expires > Date.now()) return hit.skills;
    const { commands } = await api(`/api/commands?cwd=${encodeURIComponent(cwd)}`);
    const found = commands
      .filter((c) => c.source === 'skill' && !c.builtin && !c.explicitOnly)
      .map((c) => {
        const name = c.name.slice('skill:'.length);
        return { name, description: c.description || '', scope: c.sourceInfo?.scope === 'project' ? 'project' : 'global',
          tokens: skillTokens({ name, description: c.description, path: c.sourceInfo?.path }) };
      })
      .sort((a, b) => a.name.localeCompare(b.name));
    cache.set(cwd, { skills: found, expires: Date.now() + 30000 });
    return found;
  }
  function status() {
    bindText($('skills-status'), () => {
      if (failure) return '';
      if (!skills) return tr('skills.loading');
      if (inherited) return tr('count.skills', { count: skills.length });
      const on = (skill) => checked.has(skill.name);
      return `${tr('skills.count', { value1: skills.filter(on).length, value2: skills.length })} · ${tokens(cost(on))}`;
    });
    const editable = !!skills?.length && !inherited;
    $('skills-check-all').disabled = $('skills-check-none').disabled = !editable;
    $('skills-apply').disabled = !skills;
  }
  function empty(symbol, text) {
    const box = node('div', 'model-list-empty');
    box.append(icon(symbol), node('strong', '', text));
    list.append(box);
  }
  function render() {
    list.replaceChildren();
    status();
    if (failure) return empty('alert', () => translateKnown(failure));
    if (!skills) return;
    const visible = shown();
    if (!visible.length) return empty('search', () => tr(skills.length ? 'skills.noMatch' : 'skills.empty'));
    for (const scope of ['project', 'global']) {
      const group = visible.filter((skill) => skill.scope === scope);
      if (!group.length) continue;
      const section = node('section', 'model-group'), rows = node('div', 'model-group-list');
      section.append(node('h3', 'model-group-title', () => tr(`skills.${scope}`)), rows);
      for (const skill of group) {
        const row = node('label', 'model-row skill-row'), box = node('input'), copy = node('span', 'model-choice-copy');
        box.type = 'checkbox';
        box.value = skill.name;
        box.checked = !inherited && checked.has(skill.name);
        box.disabled = inherited;
        box.onchange = () => {
          if (box.checked) checked.add(skill.name);
          else checked.delete(skill.name);
          status();
        };
        copy.append(node('span', 'model-choice-name', () => skill.name), node('span', 'skill-description', () => skill.description));
        row.title = skill.description;
        row.append(box, copy, node('span', 'skill-tokens', () => tokens(skill.tokens)));
        rows.append(row);
      }
      list.append(section);
    }
  }
  function checkShown(on) {
    for (const { name } of shown()) if (on) checked.add(name); else checked.delete(name);
    render();
  }
  function result() {
    if (inherited) return undefined;
    if (skills.every((skill) => checked.has(skill.name))) return 'all';
    // Skills of another project stay in the selection.
    return [...checked].sort();
  }
  async function open(next) {
    const current = ++turn;
    target = next;
    skills = null;
    failure = '';
    field.value = '';
    inherited = !!next.inherit && next.value === undefined;
    bindText($('skills-dialog-target'), next.title);
    $('skills-inherit-row').hidden = !next.inherit;
    $('skills-inherit').checked = inherited;
    if (next.inherit) bindText($('skills-inherit-label'), () => tr(next.inherit));
    render();
    dialog.showModal();
    try {
      if (!next.cwd) throw new Error(tr('skills.noProject'));
      const found = await load(next.cwd);
      if (current !== turn) return;
      skills = found;
      checked = new Set(Array.isArray(next.value) ? next.value : found.map((skill) => skill.name));
    } catch (error) {
      if (current !== turn) return;
      failure = error.message;
    }
    render();
  }
  field.oninput = render;
  $('skills-inherit').onchange = (event) => {
    inherited = event.target.checked;
    render();
  };
  $('skills-check-all').onclick = () => checkShown(true);
  $('skills-check-none').onclick = () => checkShown(false);
  $('skills-form').onsubmit = (event) => {
    event.preventDefault();
    if (!skills) return;
    const { onSelect } = target, value = result();
    dialog.close();
    onSelect(value);
  };
  dialog.addEventListener('close', () => { turn++; });
  onLanguageChange(() => { if (dialog.open) render(); });
  return { open };
}
