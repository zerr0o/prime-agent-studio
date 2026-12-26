// What the agents have running or programmed, in every conversation: the Activity panel, and the
// word of it under each composer. The overview brings both, the commands of a run also come live.
import { t as tr, bindText, bindAttribute, getLanguage, translateKnown } from './i18n.js';
import { goalDuration } from './goal.js';
import { positionMenu } from './sidebar-menu.js';

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const isArmed = ({ status }) => status === 'active';
const wakesAt = ({ retryAt, nextRunAt }) => Date.parse(retryAt || nextRunAt);

/** "in 4 min", "at 14:35", "on Dec 28 at 09:00". */
export function whenText(time, now = Date.now()) {
  const left = time - now;
  if (left < 1000) return tr('activity.soon');
  if (left < MINUTE) return tr('activity.in', { time: goalDuration(left / 1000) });
  if (left < HOUR) return tr('activity.in', { time: goalDuration(Math.ceil(left / MINUTE) * 60) });
  const date = new Date(time);
  const format = (options) => new Intl.DateTimeFormat(getLanguage(), options).format(date);
  const at = format({ hour: '2-digit', minute: '2-digit' });
  if (date.toDateString() === new Date(now).toDateString()) return tr('activity.at', { time: at });
  return tr('activity.on', { day: format({ day: 'numeric', month: 'short' }), time: at });
}

/** How often a wake-up comes. The engine reads the hours of its cron schedules in UTC. */
export function scheduleText({ kind, expression, intervalMs }) {
  let period = kind === 'interval' ? intervalMs : 0;
  const [minute, hour, ...days] = expression.split(/\s+/);
  if (kind === 'cron' && days.join(' ') === '* * *') {
    const step = /^\*\/(\d+)$/.exec(minute)?.[1];
    if (hour === '*') period = step ? step * MINUTE : /^\d+$/.test(minute) ? HOUR : 0;
    else if (/^\d+$/.test(hour) && /^\d+$/.test(minute)) period = DAY;
  }
  if (!period) return `${expression} (UTC)`;
  if (period % DAY === 0) return tr('activity.everyDays', { count: period / DAY });
  if (period % HOUR === 0) return tr('activity.everyHours', { count: period / HOUR });
  return tr('activity.every', { time: goalDuration(period / 1000) });
}

/** The commands and the wake-ups of one conversation. */
export function activityOf({ runs, wakeUps }, sessionId) {
  const run = runs.find((item) => item.sessionId === sessionId);
  return {
    commands: run?.commands || [],
    wakeUps: sessionId ? wakeUps.filter((item) => item.sessionId === sessionId) : [],
  };
}
/** In a few words, the commands first. Nothing without any. */
export function activityWords({ commands, wakeUps }) {
  const running = commands.filter((command) => command.running).length;
  const next = Math.min(...wakeUps.filter(isArmed).map(wakesAt));
  return [
    running && tr('activity.commands', { count: running }),
    next !== Infinity ? tr('activity.wakes', { when: whenText(next) }) : wakeUps.length && tr('activity.wakesPaused'),
  ].filter(Boolean);
}

// Colors and moves of the cursor mean nothing here, and a progress bar rewrites its own line.
const plain = (text) =>
  text
    .replace(/\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|[@-_])/g, '')
    .replace(/\r+\n/g, '\n')
    .replace(/[^\n]*\r(?!$)/g, '');
function linked(text) {
  return text.split(/(https?:\/\/[^\s"'<>]*[^\s"'<>.,;:!?)\]])/).map((part, index) => {
    if (index % 2 === 0) return part;
    const link = document.createElement('a');
    Object.assign(link, { href: part, textContent: part, target: '_blank', rel: 'noopener noreferrer' });
    return link;
  });
}

/** Under each composer, what its conversation has running or programmed. A press opens the panel. */
export function createActivityChips({ el, icon, open }) {
  const chips = new Map();
  function paint({ button, label, read }) {
    const activity = read();
    const words = activityWords(activity);
    button.hidden = !words.length;
    if (label.textContent === words.join(' · ')) return;
    // Each on its own: short of room, the last one leaves whole.
    label.replaceChildren(...words.map((text, index) => el('span', '', index ? ` · ${text}` : text)));
    button.dataset.state = activity.commands.some(({ running }) => running)
      ? 'running'
      : activity.wakeUps.some(isArmed) ? 'armed' : 'paused';
  }
  setInterval(() => {
    for (const [footnote, chip] of chips) {
      if (footnote.isConnected) paint(chip);
      else chips.delete(footnote);
    }
  }, 1000);
  /** `read()` gives the commands and the wake-ups of the conversation, now and later. */
  return function update(footnote, read) {
    let chip = chips.get(footnote);
    if (!chip) {
      const button = el('button', 'activity-chip');
      button.type = 'button';
      const label = el('span');
      button.append(icon('pulse'), label);
      bindAttribute(button, 'title', () => tr('activity.open'));
      button.onclick = () => open(button);
      footnote.querySelector('.composer-status').append(button);
      chips.set(footnote, (chip = { button, label }));
    }
    chip.read = read;
    paint(chip);
  };
}

/** Puts nodes in order without taking out the ones already there: a focus or an output stays. */
function arrange(parent, nodes) {
  for (const node of [...parent.children]) if (!nodes.includes(node)) node.remove();
  nodes.forEach((node, index) => {
    if (parent.children[index] === node) return;
    const move = node.parentNode === parent && parent.moveBefore ? 'moveBefore' : 'insertBefore';
    parent[move](node, parent.children[index] || null);
  });
}
/** Writing the same text again would drop what the user selects. */
function say(node, text) {
  if (node.textContent !== text) node.textContent = text;
}

/**
 * `getState()` gives { runs, wakeUps, sessionId, readOnly }, `describe(id)` the title and the project
 * of a conversation, `onWakeUps(list)` receives the wake-ups after a change made here.
 */
export function createActivityPanel({ el, icon, api, toast, getState, describe, openSession, onWakeUps }) {
  const root = el('section', 'activity-panel');
  root.hidden = true;
  const summary = el('p', 'activity-summary');
  const list = el('div', 'activity-groups');
  const empty = el('div', 'activity-empty');
  empty.append(
    icon('pulse', 'activity-empty-icon'),
    el('strong', '', () => tr('activity.empty')),
    el('p', '', () => tr('activity.emptyHint')),
    el('p', 'activity-example', () => tr('activity.example')),
  );
  root.append(el('h2', '', () => tr('docking.activity')), summary, list, empty);
  const cards = new Map();
  const groups = new Map();
  let timer = null;
  let menuId = 0;

  async function act(button, path) {
    if (button.getAttribute('aria-disabled') === 'true') return;
    button.setAttribute('aria-disabled', 'true');
    try {
      const { wakeUps } = await api(path, { method: 'POST' });
      if (wakeUps) onWakeUps(wakeUps);
    } catch (error) {
      toast(translateKnown(error.message), true);
    }
    button.removeAttribute('aria-disabled');
  }

  function commandCard(id) {
    const root = el('article', 'activity-card');
    const toggle = el('button', 'activity-toggle');
    toggle.type = 'button';
    toggle.setAttribute('aria-expanded', 'false');
    const name = el('code');
    toggle.append(icon('chevron'), name);
    const stop = el('button', 'secondary-button', () => tr('activity.stop'));
    stop.type = 'button';
    const status = el('p', 'activity-status');
    // As in a terminal: the whole command, then what it writes.
    const whole = el('pre', 'activity-command');
    const output = el('pre', 'activity-output');
    output.tabIndex = 0;
    bindAttribute(output, 'aria-label', () => tr('activity.output'));
    const terminal = el('div', 'activity-terminal');
    terminal.hidden = true;
    terminal.append(whole, output);
    const head = el('div', 'activity-card-head');
    head.append(toggle, stop);
    root.append(head, status, terminal);
    // What the output shows, and whether nothing can come after it.
    let command, runId, shown, complete;
    let reading = false;
    async function read() {
      if (terminal.hidden || reading || complete) return;
      reading = true;
      const last = !command.running;
      try {
        const text = plain((await api(`/api/runs/${runId}/commands/${id}`)).output);
        const selected = getSelection();
        // The user may be copying a line.
        if (selected.isCollapsed || !output.contains(selected.anchorNode)) {
          const follows = output.scrollHeight - output.clientHeight - output.scrollTop < 24;
          if (text !== shown) output.replaceChildren(...linked(text || tr('activity.silent')));
          if (follows) output.scrollTop = output.scrollHeight;
          shown = text;
          complete = last;
        }
      } catch {
        // The conversation has just closed: the last lines stay until the card leaves.
      }
      reading = false;
    }
    toggle.onclick = () => {
      terminal.hidden = !terminal.hidden;
      toggle.setAttribute('aria-expanded', String(!terminal.hidden));
      void read();
    };
    stop.onclick = () => act(stop, `/api/runs/${runId}/commands/${id}/stop`);
    return {
      root,
      paint(next, { readOnly, now }) {
        ({ runId } = command = next);
        const { running, agent, exitCode } = command;
        const seconds = running ? (now - Date.parse(command.startedAt)) / 1000 : command.durationMs / 1000;
        root.dataset.state = running ? 'running' : exitCode ? 'failed' : 'done';
        say(name, command.command.replace(/\s+/g, ' ').trim());
        say(whole, (name.title = command.command.trim()));
        const facts = [
          running ? tr('activity.running') : exitCode ? tr('activity.failed', { code: exitCode }) : tr('activity.done'),
          goalDuration(Math.max(0, seconds)),
          agent,
        ];
        say(status, facts.filter(Boolean).join(' · '));
        stop.hidden = !running || readOnly;
        void read();
      },
    };
  }

  function wakeUpCard(id) {
    const root = el('article', 'activity-card');
    const title = el('strong');
    // Two lines of it, the whole once pressed.
    const instruction = el('summary');
    const fold = el('details', 'activity-instruction');
    fold.append(instruction);
    const status = el('p', 'activity-status');
    const error = el('p', 'activity-error');
    const main = el('button', 'icon-button');
    main.type = 'button';
    const more = el('button', 'icon-button');
    more.type = 'button';
    more.append(icon('more'));
    bindAttribute(more, 'aria-label', () => tr('activity.options'));
    const menu = el('div', 'popover-menu activity-menu');
    menu.id = `activity-menu-${(menuId += 1)}`;
    menu.popover = 'auto';
    more.setAttribute('popovertarget', menu.id);
    // The browser opens it one step before it can be measured: show it once placed.
    menu.addEventListener('beforetoggle', () => (menu.style.opacity = '0'));
    menu.addEventListener('toggle', (event) => {
      if (event.newState !== 'open') return;
      positionMenu(menu, more);
      menu.style.opacity = '';
      menu.querySelector('button').focus({ preventScroll: true });
    });
    const remove = el('button', 'danger-text');
    remove.type = 'button';
    remove.append(
      icon('trash'),
      el('span', '', () => tr('activity.delete')),
    );
    remove.onclick = () => {
      menu.hidePopover();
      void act(more, `/api/wake-ups/${id}/stop`);
    };
    menu.append(remove);
    const actions = el('div', 'activity-actions');
    actions.append(main, more, menu);
    const head = el('div', 'activity-card-head');
    head.append(icon('clock', 'activity-mark'), title, actions);
    root.append(head, fold, status, error);
    let paused;
    main.onclick = () => act(main, `/api/wake-ups/${id}/${paused ? 'resume' : 'pause'}`);
    return {
      root,
      paint(wakeUp, { readOnly, now }) {
        if (paused !== !isArmed(wakeUp)) {
          paused = !isArmed(wakeUp);
          main.replaceChildren(icon(paused ? 'play' : 'pause'));
          for (const name of ['title', 'aria-label'])
            bindAttribute(main, name, () => tr(paused ? 'activity.resume' : 'activity.pause'));
        }
        root.dataset.state = paused ? 'paused' : wakeUp.error ? 'delayed' : 'armed';
        say(title, wakeUp.label || tr('activity.notice'));
        say(instruction, wakeUp.instruction);
        const facts = [
          paused
            ? tr('activity.paused')
            : tr(wakeUp.error ? 'activity.retry' : 'activity.next', { when: whenText(wakesAt(wakeUp), now) }),
          scheduleText(wakeUp.schedule),
          wakeUp.runCount && tr('activity.count', { count: wakeUp.runCount }),
          wakeUp.agent,
        ];
        say(status, facts.filter(Boolean).join(' · '));
        error.hidden = !wakeUp.error;
        say(error, translateKnown(wakeUp.error || ''));
        actions.hidden = readOnly;
      },
    };
  }

  function group(sessionId) {
    const root = el('section', 'activity-group');
    const heading = el('h3', 'activity-heading');
    const body = el('div', 'activity-cards');
    root.append(heading, body);
    let signature;
    return {
      root,
      body,
      paint(current) {
        const { title, project, color } = describe(sessionId);
        const next = JSON.stringify([current, title, project, color, getLanguage()]);
        if (next === signature) return;
        signature = next;
        if (current) return bindText(heading, () => tr('activity.here'));
        const open = el('button', 'activity-conversation');
        open.type = 'button';
        open.title = [project, title].filter(Boolean).join(' / ');
        const mark = icon('folder');
        if (color) mark.style.color = color;
        open.append(mark, el('span', '', title));
        open.onclick = () => openSession(sessionId);
        heading.replaceChildren(open);
      },
    };
  }

  const kept = (map, key, create) => map.get(key) || map.set(key, create()).get(key);
  function update() {
    if (root.hidden) return;
    const { runs, wakeUps, sessionId, readOnly } = getState();
    const now = Date.now();
    const bySession = new Map();
    const entry = (id) => kept(bySession, id, () => ({ commands: [], wakeUps: [] }));
    for (const run of runs)
      for (const command of run.commands || []) entry(run.sessionId).commands.push({ ...command, runId: run.id });
    for (const wakeUp of wakeUps) entry(wakeUp.sessionId).wakeUps.push(wakeUp);
    const soonest = ({ commands, wakeUps: items }) => (commands.length ? 0 : Math.min(...items.filter(isArmed).map(wakesAt)));
    const order = [...bySession].sort(
      ([a, left], [b, right]) => (b === sessionId) - (a === sessionId) || soonest(left) - soonest(right) || 0,
    );
    const seen = new Set();
    const card = (key, create, item) => {
      seen.add(key);
      const own = kept(cards, key, create);
      own.paint(item, { readOnly, now });
      return own.root;
    };
    arrange(
      list,
      order.map(([id, { commands, wakeUps: items }]) => {
        const own = kept(groups, id, () => group(id));
        own.paint(id === sessionId);
        arrange(own.body, [
          ...commands
            .toSorted((a, b) => b.running - a.running)
            .map((item) => card(`command:${item.id}`, () => commandCard(item.id), item)),
          ...items.map((item) => card(`wake-up:${item.id}`, () => wakeUpCard(item.id), item)),
        ]);
        return own.root;
      }),
    );
    for (const key of cards.keys()) if (!seen.has(key)) cards.delete(key);
    for (const key of groups.keys()) if (!bySession.has(key)) groups.delete(key);
    const running = runs.flatMap((run) => run.commands || []).filter((command) => command.running).length;
    const counts = [
      running && tr('activity.commands', { count: running }),
      wakeUps.length && tr('activity.wakeUps', { count: wakeUps.length }),
    ];
    say(summary, counts.filter(Boolean).join(' · '));
    summary.hidden = !order.length;
    empty.hidden = !!order.length;
  }

  return {
    root,
    update,
    setDocked(next) {
      root.hidden = !next?.visible;
      clearInterval(timer);
      if (root.hidden) return;
      update();
      // Durations, and the output of the open commands.
      timer = setInterval(() => document.hidden || update(), 1000);
    },
    dispose: () => clearInterval(timer),
  };
}
