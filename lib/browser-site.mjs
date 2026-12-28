// What a page asks of the user: what it may use of this PC, a file to send, one to download. Only the
// user answers. All an agent can do is give a page files of its own project.
import { randomBytes } from 'node:crypto';
import { appendFile, mkdir, readdir, realpath, rm, stat } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { browserOrigin } from '../public/browser-address.js';
import { formatMessage } from '../public/i18n-core.js';
import { within } from './project-files.mjs';

// A call asks for the camera, then for the microphone: one question.
const TOGETHER = 60;
const LISTED = 20;
const MOST = 2 * 1024 ** 3;
const quiet = (promise) => promise.catch(() => {});
const siteOf = (raw) => {
  try {
    return browserOrigin(new URL(raw));
  } catch {
    return '';
  }
};
/** What the page does now is for the user: they drive it, or are giving it an address. */
const forUser = (t) => t.control === 'user' || (!!t.commit && !t.agentAction);
const answer = (t, id, allow, keep = false) => quiet(t.call('site/answer', { id, allow, keep }, null));

/** `t`: a tab of the browser manager. `changed`: what the user sees of a conversation is no longer the same.
    `cancel`: stops a download of the application. `left`: the last download of a closed tab is over. */
export function createPageRequests({ changed, cancel, left }) {
  const downloads = new Map(); // by the number the application gave them, the oldest first
  const of = (sid) => [...downloads.values()].filter((one) => one.tab.sid === sid);
  const loading = (t) => [...downloads.values()].some((one) => one.tab === t && one.state === 'running');

  /** Another document: the questions of the one before end with it. */
  function visited(t) {
    t.visit.abort();
    t.visit = new AbortController();
    t.chooser = null;
    for (const { id } of t.wanted.splice(0)) void answer(t, id, false);
    // Allowed for this time: until another site.
    if (t.site !== t.origin) t.decided.clear();
    t.site = t.origin;
  }
  // By site too: a page may ask before it is known to be there.
  const key = (site, kind) => `${kind} ${site}`;
  function wants(t, { id, kind, origin, user }) {
    const site = siteOf(origin);
    const decided = t.decided.get(key(site, kind));
    if (decided) return answer(t, id, decided !== 'deny');
    // Asked on arrival, without a gesture, notifications only get in the way: other browsers refuse too.
    if ((kind === 'notifications' && !user) || (kind === 'downloads' && !forUser(t))) return answer(t, id, false);
    t.wanted.push({ id, kind, site });
    if (t.wanted.length === 1) setTimeout(() => void put(t), TOGETHER);
  }
  async function put(t) {
    if (t.question || t.dead || !t.wanted.length) return;
    const [{ site }] = t.wanted;
    const wanted = t.wanted.filter((one) => one.site === site);
    t.wanted = t.wanted.filter((one) => one.site !== site);
    const kinds = [...new Set(wanted.map(({ kind }) => kind))].filter((kind) => !t.decided.has(key(site, kind)));
    if (kinds.length) {
      const away = AbortSignal.any([t.life.signal, t.visit.signal]);
      const choice = await new Promise((settle) => {
        away.addEventListener('abort', () => settle(null), { once: true });
        t.question = { id: randomBytes(16).toString('hex'), site, kinds, settle };
        changed(t.sid);
      });
      t.question = null;
      if (choice) for (const kind of kinds) t.decided.set(key(site, kind), choice);
      changed(t.sid);
    }
    // Without a choice, as when the page is left, nothing is kept: it may ask again.
    for (const { id, kind } of wanted) {
      const choice = t.decided.get(key(site, kind));
      void answer(t, id, ['once', 'always'].includes(choice), ['always', 'deny'].includes(choice));
    }
    void put(t);
  }
  async function fetches(t, id) {
    if (!forUser(t)) {
      t.refused = true;
      await answer(t, id, false);
    } else {
      const old = of(t.sid);
      if (old.length >= LISTED) downloads.delete(old.find((one) => one.state !== 'running')?.id);
      downloads.set(id, { id, tab: t, path: '', received: 0, total: 0, state: 'running' });
      await t.call('site/answer', { id, allow: true, keep: false }, null).catch(() => downloads.delete(id));
    }
    t.fetches++;
  }
  function over(one, state) {
    one.state = state;
    changed(one.tab.sid);
    if (state !== 'running' && one.tab.dead && !loading(one.tab)) left(one.tab);
  }

  const kept = async (t) =>
    (await t.call('site/choices', {}, null)).filter(({ origin }) => siteOf(origin) === t.origin);

  return {
    visited,
    loading,
    /** What the application tells of a page. */
    heard(t, { event, params }) {
      if (event === 'permissionRequested') void wants(t, params);
      // The user of this PC then chooses what is shown, in a window of Edge.
      else if (event === 'screenRequested') void answer(t, params.id, t.picksHere);
      else if (event === 'downloadRequested') void fetches(t, params.id);
      else return false;
      return true;
    },
    /** How a download goes, even once its tab is closed. */
    follow({ id, path, received, total, state }) {
      const one = downloads.get(id);
      if (one) over(Object.assign(one, { path, received, total }), state);
    },
    /** The browser of these pages is gone, and what it was downloading with it. */
    gone(environment) {
      for (const one of downloads.values())
        if (one.tab.environment === environment && one.state === 'running') over(one, 'failed');
    },
    /** A page wants a file: `frame` when it is one of another site. */
    async opened(t, { backendNodeId: node, mode }, frame) {
      // Without a field, it is a window that only Windows can open.
      if (!node) return;
      const chooser = { id: randomBytes(16).toString('hex'), node, frame, multiple: mode === 'selectMultiple' };
      const visit = t.visit;
      chooser.accept = (await fieldOf(t, chooser))?.accept || '';
      if (visit !== t.visit) return;
      t.chooser = chooser;
      changed(t.sid);
    },
    /** What the user sees of it. */
    state(sid, t) {
      return {
        downloads: of(sid)
          .filter(({ path }) => path)
          .map(({ id, path, received, total, state }) => ({ id, name: basename(path), received, total, state })),
        ...(t?.question && { siteAsks: { id: t.question.id, site: t.question.site, kinds: t.question.kinds } }),
      };
    },
    answer(t, id, choice) {
      if (t.question?.id !== id) return false;
      t.question.settle(choice);
      return true;
    },
    /** What was decided for the site of a page, for good or for this time. */
    async choices(t) {
      const list = new Map();
      for (const [name, choice] of t.decided)
        if (choice === 'once' && name.endsWith(` ${t.origin}`)) list.set(name.split(' ')[0], choice);
      for (const { kind, allow } of await kept(t)) list.set(kind, allow ? 'always' : 'deny');
      return { site: t.origin, choices: [...list].map(([kind, choice]) => ({ kind, choice })) };
    },
    /** The site will have to ask again, in every page that shares its choices. */
    async forget(t, tabs, kind) {
      for (const tab of tabs) if (tab.environment === t.environment && tab.origin === t.origin) tab.decided.delete(key(t.origin, kind));
      for (const one of await kept(t)) if (one.kind === kind) await t.call('site/forget', { kind, origin: one.origin }, null);
    },
    /** One that is over, with its place on this PC. */
    downloaded(sid, id) {
      const one = downloads.get(id);
      return one?.tab.sid === sid && one.state === 'done' ? { path: one.path, name: basename(one.path) } : null;
    },
    /** Stops a download, or takes it off the list once it is over. */
    async dismiss(sid, id) {
      const one = downloads.get(id);
      if (one?.tab.sid !== sid) return;
      if (one.state === 'running') return cancel(id);
      downloads.delete(id);
      changed(sid);
    },
    /** Stops and forgets those of these tabs, even closed. */
    clear(test) {
      for (const one of [...downloads.values()].filter(({ tab }) => test(tab))) {
        if (one.state === 'running') void quiet(cancel(one.id));
        downloads.delete(one.id);
        if (one.tab.dead && !loading(one.tab)) left(one.tab);
      }
    },
  };
}

async function on(t, { node, frame }, method, params) {
  const sessionId = frame && t.sessionOf(frame);
  if (frame && !sessionId) throw new Error('The frame of this field is gone.');
  return t.call('cdp', { method, params: { ...params, backendNodeId: node }, ...(frame && { sessionId }) }, t.operationSignal);
}
/** The attributes of a file field, or null for anything else. */
export async function fieldOf(t, field) {
  const { localName, attributes = [] } = (await on(t, field, 'DOM.describeNode')).node;
  const read = {};
  for (let i = 0; i < attributes.length; i += 2) read[attributes[i]] = attributes[i + 1];
  return localName === 'input' && /^file$/i.test(read.type) ? read : null;
}
export const fill = (t, field, files) => on(t, field, 'DOM.setFileInputFiles', { files });
/** The field that a click opens, in a moment. */
export async function openedField(t, click) {
  t.chooser = null;
  await click();
  for (let i = 0; i < 40 && !t.chooser; i++) await delay(50, undefined, { signal: t.operationSignal });
  return t.chooser;
}

/** Files an agent gives to a page: those of its project, wherever a link inside it leads. */
export async function projectFiles(files, folder) {
  const root = await realpath(folder);
  return Promise.all(
    files.map(async (file) => {
      // Told apart before it is looked for: Windows would identify the user to the server of a share.
      const asked = resolve(folder, file);
      const path = [folder, root].some((base) => within(base, asked)) ? await realpath(asked).catch(() => '') : '';
      if (!path || !within(root, path) || !(await stat(path)).isFile())
        throw new Error(`Only a file of the project folder can be given to a page: ${file}`);
      return path;
    }),
  );
}

const fileName = (name) => {
  let plain = String(name).replace(/[\x00-\x1f<>:"/\\|?*]/g, '_').slice(-150).replace(/[. ]+$/, '');
  // 255 at most for Linux, which counts bytes, with the underscore that can come first.
  if (process.platform !== 'win32') while (Buffer.byteLength(plain) > 254) plain = plain.slice(1);
  return !plain || /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(plain) ? `_${plain}` : plain;
};
/** Files that a device sends for a page, a piece at a time. They last as long as its tab. */
export function createUploads(folder) {
  // Those of a Studio that stopped before.
  const ready = quiet(rm(folder, { recursive: true, force: true }));
  return {
    /** The size reached. A piece whose answer was lost comes again: it is not written twice. */
    async write({ tab, chooser, index, name, offset }, bytes) {
      await ready;
      const path = join(folder, tab, chooser, String(index), fileName(name));
      await mkdir(dirname(path), { recursive: true });
      const size = await stat(path).then((file) => file.size, () => 0);
      if (offset !== size) return size;
      if (size + bytes.length > MOST) throw Object.assign(new Error(formatMessage('browser.fileTooLarge')), { status: 413 });
      await appendFile(path, bytes);
      return size + bytes.length;
    },
    async files(tab, chooser) {
      const place = join(folder, tab, chooser);
      const order = (await readdir(place).catch(() => [])).sort((a, b) => a - b);
      return Promise.all(order.map(async (index) => join(place, index, (await readdir(join(place, index)))[0])));
    },
    closed: (tab) => void quiet(rm(join(folder, tab), { recursive: true, force: true, maxRetries: 5 })),
  };
}
