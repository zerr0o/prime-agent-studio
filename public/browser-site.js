// What a page asks of the user, the files it wants and those it gives: between its address and itself.
import { LOCAL_FILES } from './browser-address.js';
import { formatBytes } from './desktop-storage.js';
import { t as tr, bindText } from './i18n.js';

// Small enough for a slow connection to be answered in time.
const PIECE = 1024 * 1024;
const TRIES = 30;
const PERMANENT = [400, 404, 413];
const MOST = 2 * 1024 ** 3;
const ICONS = {
  camera: 'camera',
  microphone: 'mic',
  geolocation: 'place',
  notifications: 'bell',
  sensors: 'pulse',
  clipboard: 'copy',
  downloads: 'download',
  files: 'pencil',
};
// Long enough to see that a question is there, or that it is another one.
const READ = 500;
const wait = (ms) => new Promise((done) => setTimeout(done, ms));

/** `post`: a request about the page, from the window that shows it, and `link` its address with what goes
    with it. `remote`: on another device than the PC. */
export function createSiteTools({ api, post, link, button, icon, toast, native, remote, nav, field, after }) {
  const node = (tag, label) => {
    const element = document.createElement(tag);
    return label ? bindText(element, label) : element;
  };
  let last = after;
  const place = (name) => {
    const section = node('div');
    section.className = name;
    section.hidden = true;
    last.after(section);
    return (last = section);
  };
  const question = place('browser-approval browser-question');
  const wanted = place('browser-approval browser-wanted');
  const downloads = place('browser-list browser-downloads');
  const choices = place('browser-list browser-choices');
  const row = (glyph, label) => {
    const line = node('div');
    line.className = 'browser-line';
    line.append(icon(glyph), node('span', label));
    return line;
  };
  const may = (kind) => row(ICONS[kind] || 'lock', () => tr(`browser.may.${kind}`));
  const state = (line, label) => {
    const note = node('span', label);
    note.className = 'browser-line-state';
    line.append(note);
  };

  // ------------------------------------------------------------------ questions
  function ask(asks) {
    question.hidden = !asks;
    if (!asks || question.dataset.id === asks.id) return;
    question.dataset.id = asks.id;
    const site = () => (asks.site === LOCAL_FILES ? tr('browser.localFiles') : asks.site.replace(/^https?:\/\//, ''));
    const title = node('strong', () => tr('browser.siteAsks', { site: site() }));
    question.replaceChildren(title, ...asks.kinds.map(may));
    const choices = ['once', 'always', 'deny'].map((choice) =>
      button(question, choice, null, () => post('site-answer', { id: asks.id, choice }), true),
    );
    const allow = (on) => choices.forEach((choice) => (choice.disabled = !on));
    allow(false);
    setTimeout(allow, READ, true);
  }
  const lock = button(field.parentElement, 'siteChoices', 'lock', () => {
    if (choices.hidden) void post('site').then(list);
    else close();
  });
  field.before(lock);
  function close() {
    choices.hidden = true;
    lock.setAttribute('aria-expanded', 'false');
  }
  function list(known) {
    if (!known) return;
    choices.hidden = false;
    lock.setAttribute('aria-expanded', 'true');
    const lines = known.choices.map(({ kind, choice }) => {
      const line = may(kind);
      state(line, () => tr(`browser.choice.${choice}`));
      button(line, 'askAgain', null, () => void post('site-forget', { kind }).then(list), true);
      return line;
    });
    choices.replaceChildren(...(lines.length ? lines : [node('p', () => tr('browser.siteEmpty'))]));
  }

  // ------------------------------------------------------------------ downloads
  let opened = false;
  let known = null;
  let given = [];
  const toggle = button(nav, 'downloads', 'download', () => {
    opened = !opened;
    show();
  });
  function show() {
    toggle.hidden = !given.length;
    toggle.setAttribute('aria-expanded', String(opened));
    downloads.hidden = !opened || !given.length;
  }
  function follow(next) {
    // One that starts shows itself. Those found on arrival wait to be asked for.
    if (known && next.some(({ id }) => !known.has(id))) opened = true;
    known = new Set(next.map(({ id }) => id));
    const drawn = (all) => JSON.stringify(all.map(({ id, state }) => [id, state]));
    if (drawn(next) !== drawn(given)) downloads.replaceChildren(...next.map(download).reverse());
    given = next;
    for (const { id, received, total, state } of given) {
      const line = downloads.querySelector(`[data-id="${id}"]`);
      const size = { done: formatBytes(received), total: formatBytes(total) };
      line.style.setProperty('--done', state === 'running' && total ? `${(received / total) * 100}%` : '0%');
      bindText(line.querySelector('.browser-line-state'), () =>
        state === 'failed'
          ? tr('browser.downloadFailed')
          : state === 'running' && total
            ? tr('browser.progress', size)
            : size.done,
      );
    }
    show();
  }
  function download({ id, name, state: at }) {
    const line = row('download', () => name);
    line.classList.add('is-' + at);
    line.dataset.id = id;
    line.title = name;
    state(line, () => '');
    if (at === 'done' && !remote) button(line, 'showDownload', 'folder', () => post('download-show', { id }), true);
    if (at === 'done' && remote)
      button(line, 'saveDownload', 'download', () => {
        const file = node('a');
        file.href = link('download-file', { id });
        file.download = name;
        file.click();
      }, true);
    button(line, at === 'running' ? 'cancelDownload' : 'dismissDownload', 'x', () => post('download-dismiss', { id }));
    return line;
  }

  // ------------------------------------------------------------------ files of this device
  let picking = null;
  function choose(chooser) {
    if (picking && picking.id !== chooser?.id) {
      picking.life.abort();
      picking = null;
    }
    wanted.hidden = !chooser;
    if (!chooser || picking) return;
    const mine = (picking = { id: chooser.id, life: new AbortController() });
    const input = node('input');
    Object.assign(input, { type: 'file', multiple: chooser.multiple, accept: chooser.accept, hidden: true });
    const cancel = () => post('choose', { id: mine.id, cancelled: true });
    input.onchange = () => void send(mine, [...input.files], cancel);
    input.oncancel = cancel;
    mine.text = node('strong', () => tr('browser.fileWanted'));
    wanted.replaceChildren(mine.text, input);
    mine.pick = button(wanted, 'chooseFile', null, () => input.click(), true);
    button(wanted, 'cancelFiles', null, cancel, true);
    // The touch that asked for it still counts, unless the page took its time.
    if (navigator.userActivation?.isActive) input.click();
  }
  async function send(mine, files, cancel) {
    const total = files.reduce((sum, { size }) => sum + size, 0);
    let before = 0;
    const tell = (done) =>
      bindText(mine.text, () => tr('browser.sendingFiles', { done: formatBytes(done), total: formatBytes(total) }));
    mine.pick.remove();
    tell(0);
    try {
      if (files.some(({ size }) => size > MOST)) throw new Error(tr('browser.fileTooLarge'));
      for (const [index, file] of files.entries()) {
        let offset = 0;
        do {
          const about = { id: mine.id, index, name: file.name, offset };
          offset = (await piece(mine, about, file.slice(offset, offset + PIECE))).size;
          tell(before + offset);
        } while (offset < file.size);
        before += file.size;
      }
      if (!(await post('choose', { id: mine.id })) && picking === mine) choose(null);
    } catch (error) {
      if (mine.life.signal.aborted) return;
      toast(error.message, true);
      void cancel();
    }
  }
  /** A phone leaves this page to choose a file, and its connection with it: the same piece is sent again. */
  async function piece({ life: { signal } }, about, body) {
    for (let left = TRIES; ; left--) {
      try {
        if (native.local) return await api(link('upload', about), { method: 'POST', body, signal });
      } catch (error) {
        if (PERMANENT.includes(error.status)) throw error;
      }
      signal.throwIfAborted();
      if (!left) throw new Error(tr('browser.uploadLost'));
      await wait(1000);
    }
  }

  let shown = '';
  return {
    /** `place`: the conversation and the site of the page, if there is one. */
    paint(browser, { place: [sid, site], ro }) {
      const here = native.local && !ro;
      if (shown !== `${sid} ${site}` || !here) close();
      if (!shown.startsWith(`${sid} `)) {
        choose(null);
        known = null;
        opened = false;
      }
      shown = `${sid} ${site}`;
      lock.disabled = !here || !site;
      ask(here && browser.siteAsks);
      if (here) {
        follow(browser.downloads || []);
        choose(browser.chooser);
      } else if (ro || ['pc', 'taken', 'closed'].includes(native.reason)) choose(null);
      downloads.hidden ||= !here;
      toggle.hidden ||= !here;
    },
    dispose: () => choose(null),
  };
}
