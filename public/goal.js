import { t as tr, bindText, bindAttribute } from './i18n.js';
import { positionMenu } from './sidebar-menu.js';
import { GOAL_LIMIT, goalCommand, isPendingGoal, quietNotice } from './goal-command.js';

export function goalDuration(seconds) {
  const minutes = Math.floor(seconds / 60);
  if (minutes < 1) return `${Math.floor(seconds)} s`;
  return minutes < 60
    ? `${minutes} min`
    : `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, '0')}`;
}

/** What the bar says about a goal. Pure, every text already translated. */
export function describeGoal(goal, { running = false, pending = '', activity = '', progress = null } = {}) {
  const status = goal.status === 'active' && !running ? 'paused' : goal.status;
  const elapsed = goalDuration(
    goal.seconds + (status === 'active' ? Math.max(0, Date.now() - goal.at) / 1000 : 0),
  );
  const continuations = goal.continuations && tr('goal.continuations', { count: goal.continuations });
  const tasks = progress && tr('goal.tasks', progress);
  const view = {
    active: { tone: 'active', title: 'goal.active', detail: activity, action: 'pause', icon: 'pause' },
    paused: {
      tone: 'idle',
      title: 'goal.paused',
      detail: tr('goal.paused_detail'),
      action: 'resume',
      icon: 'play',
    },
    error: {
      tone: 'error',
      title: 'goal.error',
      detail: goal.error,
      action: 'resume',
      label: 'goal.restart',
      icon: 'refresh',
    },
    budget_limited: {
      tone: 'warn',
      title: 'goal.budget_limited',
      detail: tr('goal.budget_detail'),
      action: 'restart',
      icon: 'refresh',
    },
    complete: {
      tone: 'done',
      title: 'goal.complete',
      detail: tr('goal.took', { duration: elapsed }),
      action: 'hide',
    },
  }[status];
  if (status === 'paused' && goal.idle)
    Object.assign(view, { tone: 'warn', title: 'goal.idle', detail: tr('goal.idle_detail') });
  if (pending) view.detail = tr(`goal.pending_${pending}`);
  return {
    ...view,
    title: tr(view.title),
    label: tr(view.label || `goal.${view.action}`),
    primary: ['resume', 'restart'].includes(view.action),
    menu: status !== 'complete',
    meta: [status !== 'complete' && elapsed, continuations, tasks].filter(Boolean),
  };
}

/** Bars above the composers, the composer switch and the goal dialogs. */
export function createGoalUI({ el, icon, act }) {
  const bars = new Map();
  let menuId = 0;

  function build(area) {
    const root = el('section', 'goal-bar');
    bindAttribute(root, 'aria-label', () => tr('goal.label'));
    const mark = el('span', 'goal-mark');
    const title = el('strong');
    const state = el('span', 'sr-only');
    state.setAttribute('role', 'status');
    const objective = el('span', 'goal-objective');
    const heading = el('div', 'goal-heading');
    heading.append(title, objective);
    const detail = el('span', 'goal-detail');
    const meta = el('span', 'goal-meta');
    const facts = el('div', 'goal-facts');
    facts.append(detail, meta);
    const body = el('div', 'goal-body');
    body.append(heading, facts, state);
    const main = el('button', 'goal-action');
    main.type = 'button';
    const mainIcon = el('span', 'goal-action-icon');
    const mainLabel = el('span', 'goal-action-label');
    main.append(mainIcon, mainLabel);
    const more = el('button', 'icon-button goal-more');
    more.type = 'button';
    more.append(icon('more'));
    bindAttribute(more, 'aria-label', () => tr('goal.options'));
    const menu = el('div', 'popover-menu goal-menu');
    menu.id = `goal-menu-${(menuId += 1)}`;
    menu.popover = 'auto';
    more.setAttribute('popovertarget', menu.id);
    // The browser opens it one step before it can be measured: show it once placed.
    menu.addEventListener('beforetoggle', () => (menu.style.opacity = '0'));
    menu.addEventListener('toggle', (event) => {
      if (event.newState !== 'open') return;
      positionMenu(menu, more);
      menu.style.opacity = '';
      menu.querySelector('button:enabled')?.focus({ preventScroll: true });
    });
    const actions = el('div', 'goal-actions');
    actions.append(main, more, menu);
    root.append(mark, body, actions);
    const bar = { root, signature: '', model: null, context: null };
    for (const [name, symbol] of [
      ['edit', 'pencil'],
      ['clear', 'x'],
    ]) {
      const item = el('button');
      item.type = 'button';
      item.append(
        icon(symbol),
        el('span', '', () => tr(`goal.${name}`)),
      );
      item.onclick = () => {
        menu.hidePopover();
        act(name, bar.context);
      };
      menu.append(item);
    }
    // Not `disabled`: the keyboard focus stays on the action while it is applied.
    main.onclick = () => bar.context.disabled || act(bar.model.action, bar.context);
    bar.paint = () => {
      const { goal, disabled, ...options } = bar.context;
      const model = describeGoal(goal, options);
      const signature = JSON.stringify([model, goal.objective, disabled]);
      if (signature === bar.signature) return;
      bar.signature = signature;
      if (bar.model?.title !== model.title) state.textContent = model.title;
      if (bar.model?.icon !== model.icon || !bar.model)
        mainIcon.replaceChildren(...(model.icon ? [icon(model.icon)] : []));
      if (bar.model?.tone !== model.tone)
        mark.replaceChildren(icon(model.tone === 'done' ? 'check' : 'target'));
      bar.model = model;
      root.dataset.tone = model.tone;
      title.textContent = model.title;
      objective.textContent = goal.objective.replace(/\s+/g, ' ');
      objective.title = goal.objective;
      detail.textContent = model.detail || '';
      detail.title = model.detail || '';
      meta.textContent = model.meta.map((part) => ` · ${part}`).join('');
      mainLabel.textContent = model.label;
      main.title = main.ariaLabel = model.label;
      main.classList.toggle('is-primary', model.primary);
      main.setAttribute('aria-disabled', String(disabled));
      more.hidden = !model.menu;
      for (const item of menu.children) item.disabled = disabled;
    };
    return bar;
  }

  /** Show, refresh or remove the goal bar of one composer. Returns whether it is visible. */
  function update(area, context) {
    if (!area) return false;
    let bar = bars.get(area);
    if (!context?.goal) {
      bar?.root.remove();
      return false;
    }
    if (!bar) bars.set(area, (bar = build(area)));
    bar.context = context;
    bar.paint();
    if (!bar.root.isConnected) {
      const status = area.querySelector(':scope > .run-status');
      if (status) status.after(bar.root);
      else area.prepend(bar.root);
    }
    return true;
  }
  // Elapsed time only. A composer removed with its pane leaves with it.
  setInterval(() => {
    for (const [area, bar] of bars) {
      if (!area.isConnected) bars.delete(area);
      else if (bar.root.isConnected) bar.paint();
    }
  }, 1000);

  /** Composer switch: writes or removes the /goal command at the start of the message. */
  function updateComposer(form, { active, disabled, toggle }) {
    const options = form?.querySelector('.composer-permissions');
    if (!options) return;
    let button = options.querySelector('.goal-toggle');
    if (!button) {
      button = el('button', 'goal-toggle');
      button.type = 'button';
      button.append(
        icon('target'),
        el('span', 'option-name', () => tr('goal.label')),
      );
      bindAttribute(button, 'title', () => tr('goal.toggle'));
      bindAttribute(button, 'aria-label', () => tr('goal.toggle'));
      options.prepend(button);
    }
    button.onclick = toggle;
    button.disabled = disabled;
    button.setAttribute('aria-pressed', String(active));
    let hint = form.querySelector('.goal-hint');
    if (!hint && active) {
      hint = el('p', 'goal-hint', () => tr('goal.hint'));
      form.querySelector('.composer-toolbar').before(hint);
    }
    if (hint) hint.hidden = !active;
  }

  function ask({ title, note, objective, compare, confirm }) {
    const dialog = el('dialog', 'modal goal-dialog');
    const form = el('form');
    form.method = 'dialog';
    dialog.ariaLabel = title;
    form.append(
      el('h2', '', () => title),
      el('p', '', () => note),
    );
    let field = null;
    if (compare) {
      const list = el('dl', 'goal-compare');
      for (const [name, text] of Object.entries(compare))
        list.append(
          el('dt', '', () => tr(`goal.compare_${name}`)),
          el('dd', '', () => text),
        );
      form.append(list);
    } else {
      field = el('textarea');
      field.value = objective;
      field.maxLength = GOAL_LIMIT;
      field.rows = 7;
      field.required = true;
      field.ariaLabel = title;
      // `/goal stop` and the like are orders for the engine, not objectives.
      field.oninput = () =>
        field.setCustomValidity(
          goalCommand(`/goal ${field.value}`).action === 'start' ? '' : tr('goal.reserved'),
        );
      form.append(field);
    }
    const actions = el('div', 'modal-actions');
    const cancel = el('button', 'secondary-button', () => tr('ui.annuler'));
    cancel.type = 'button';
    cancel.onclick = () => dialog.close();
    const accept = el('button', 'primary-button', () => confirm);
    accept.value = 'confirm';
    actions.append(cancel, accept);
    form.append(actions);
    dialog.append(form);
    document.body.append(dialog);
    return new Promise((resolve) => {
      dialog.onclose = () => {
        dialog.remove();
        const accepted = dialog.returnValue === 'confirm';
        resolve(accepted && field ? field.value.trim() : accepted);
      };
      dialog.showModal();
      field?.setSelectionRange(field.value.length, field.value.length);
    });
  }

  return {
    update,
    updateComposer,
    /** Resolves to the new objective, or '' when nothing changes. */
    async edit(goal, pursued) {
      const objective = await ask({
        title: tr('goal.edit'),
        note: tr('goal.edit_note'),
        objective: goal.objective,
        confirm: tr(pursued ? 'ui.enregistrer' : 'goal.save_resume'),
      });
      return objective || '';
    },
    /** A pending goal is never replaced by accident: `/goal stop it` would do just that. */
    confirmReplace: async (goal, objective) =>
      !isPendingGoal(goal) ||
      ask({
        title: tr('goal.replace_title'),
        note: tr('goal.replace_note'),
        compare: { current: goal.objective, next: objective },
        confirm: tr('goal.replace'),
      }),
  };
}

/** One quiet transcript line; the engine's full notice stays one click away. */
export function renderQuietNotice(message, id, { el, icon, makeDetails, dateLabel }) {
  const notice = quietNotice(message);
  if (!notice) return null;
  const node = makeDetails('goal-notice', `goal:${id}`);
  node.dataset.messageId = id;
  const summary = el('summary');
  summary.append(
    icon(notice.icon),
    el('span', '', () => tr(notice.key, notice.params)),
  );
  if (notice.preview === undefined) bindAttribute(summary, 'title', () => dateLabel(message.timestamp));
  else
    summary.append(
      el('span', 'goal-notice-preview', notice.preview.replace(/\s+/g, ' ')),
      el('time', '', () => dateLabel(message.timestamp)),
    );
  const text = el('div', 'goal-notice-text');
  bindText(text, () => notice.text || message.text);
  node.append(summary, text);
  return node;
}
