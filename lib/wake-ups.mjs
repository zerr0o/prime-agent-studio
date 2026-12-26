// The wake-ups that the agents program. The engine keeps and delivers them, but only to the
// conversations that it holds, and Studio closes a conversation at the end of its turn. Here,
// Studio opens it again when a wake-up is due: the engine then starts the turn by itself.
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { formatMessage as tr } from '../public/i18n-core.js';
import { replaceFile } from './replace-file.mjs';
import { HttpError } from './store.mjs';

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
// The engine wakes the conversations that it already holds: it goes first.
const HEAD_START = 1000;
// Too many agents at work, or Studio about to close: the wake-up has done nothing wrong.
const NOT_NOW = [429, 503];

export function createWakeUps({ dataDir, wake, manage, busy = () => false, onFailure = () => {}, now = Date.now }) {
  const file = join(dataDir, 'wake-ups.json');
  // By conversation, as the engine told them last.
  const known = new Map();
  // After a failure, a conversation waits longer each time.
  const delayed = new Map();
  // When the user last heard about a conversation that wakes often.
  const told = new Map();
  // The conversations being opened, and the time of the wake-up that each was opened for.
  const opening = new Set();
  const openedFor = new Map();
  let writes = Promise.resolve();
  let timer;

  try {
    for (const [sessionId, { cwd, wakeUps }] of Object.entries(JSON.parse(readFileSync(file, 'utf8')))) {
      // Those of the sub-agents ended with the turn.
      const own = wakeUps.filter(({ agent }) => !agent);
      if (own.length) known.set(sessionId, { cwd, wakeUps: own });
    }
  } catch (error) {
    if (error.code !== 'ENOENT') console.warn(`[wake-ups] ${error.message}`);
  }

  function save() {
    const text = JSON.stringify(Object.fromEntries(known));
    writes = writes
      .then(() => {
        mkdirSync(dataDir, { recursive: true });
        return replaceFile(file, text);
      })
      .catch(({ message }) => console.error(`[wake-ups] ${message}`));
  }

  const isArmed = ({ agent, status }) => !agent && status === 'active';
  /** The next wake-up of a conversation, or Infinity. */
  const nextOf = (sessionId) =>
    Math.min(
      ...(known.get(sessionId)?.wakeUps || [])
        .filter(isArmed)
        .map(({ nextRunAt }) => Date.parse(nextRunAt))
        .filter(Number.isFinite),
    );
  const openAt = (sessionId) => Math.max(nextOf(sessionId), delayed.get(sessionId)?.until || 0) + HEAD_START;
  function arm() {
    clearTimeout(timer);
    const next = Math.min(...[...known.keys()].map(openAt));
    if (next === Infinity) return;
    // At least once a minute: the PC sleeps, and its clock can change.
    timer = setTimeout(check, Math.min(MINUTE, Math.max(HEAD_START, next - now())));
    timer.unref();
  }
  function check() {
    for (const sessionId of known.keys())
      if (openAt(sessionId) <= now() && !opening.has(sessionId) && !busy(sessionId)) void open(sessionId);
    arm();
  }
  async function open(sessionId) {
    opening.add(sessionId);
    openedFor.set(sessionId, nextOf(sessionId));
    try {
      // The conversation itself may be gone.
      if (!(await wake(sessionId))) forget(sessionId);
    } catch (error) {
      // The user may just have written there: the engine wakes the agent during that turn.
      if (NOT_NOW.includes(error.status) || busy(sessionId))
        delayed.set(sessionId, { ...delayed.get(sessionId), until: now() + MINUTE / 2 });
      // Without a turn, nobody else tells the user. The wake-up may just have been deleted.
      else if (known.has(sessionId) && fail(sessionId, error.message) === 1)
        onFailure({ sessionId, cwd: known.get(sessionId).cwd });
    } finally {
      opening.delete(sessionId);
      arm();
    }
  }
  function forget(sessionId) {
    openedFor.delete(sessionId);
    delayed.delete(sessionId);
    told.delete(sessionId);
    known.delete(sessionId);
    save();
  }
  /** Two minutes, then twice as long each time, up to an hour. */
  function fail(sessionId, error) {
    const failures = (delayed.get(sessionId)?.failures || 0) + 1;
    delayed.set(sessionId, { failures, error, until: now() + Math.min(HOUR, 2 ** failures * MINUTE) });
    return failures;
  }

  /** What the engine holds for a conversation: it replaces what was known. */
  function note({ sessionId, cwd, wakeUps }) {
    const entry = { cwd, wakeUps };
    if (JSON.stringify(entry) === JSON.stringify(known.get(sessionId))) return;
    if (wakeUps.length) {
      known.set(sessionId, entry);
      save();
    } else if (known.has(sessionId)) forget(sessionId);
    arm();
  }

  async function change(id, action) {
    const [sessionId] = [...known].find(([, { wakeUps }]) => wakeUps.some((wakeUp) => wakeUp.id === id)) || [];
    if (!sessionId) throw new HttpError(404, tr('wakeups.gone'));
    const { activeSessionId } = known.get(sessionId).wakeUps.find((wakeUp) => wakeUp.id === id);
    let changed = null;
    try {
      const wakeUp = await manage({ sessionId, activeSessionId, id, action });
      if (action !== 'stop') changed = wakeUp;
    } catch (error) {
      // Withdrawn by its agent in the meantime.
      if (!/^No active heartbeat found/.test(error.message)) throw new HttpError(409, error.message);
    }
    if (action === 'resume') delayed.delete(sessionId);
    const { cwd, wakeUps } = known.get(sessionId) || { wakeUps: [] };
    note({
      sessionId,
      cwd,
      wakeUps: wakeUps.flatMap((wakeUp) => (wakeUp.id !== id ? wakeUp : changed ? { ...wakeUp, ...changed } : [])),
    });
    arm();
    if (action !== 'stop' && !changed) throw new HttpError(404, tr('wakeups.gone'));
  }

  arm();
  return {
    note,
    change,
    /** For the pages: a delay and its reason go with the wake-ups that it holds back. */
    list: () =>
      [...known].flatMap(([sessionId, { cwd, wakeUps }]) => {
        const { error, until } = delayed.get(sessionId) || {};
        return wakeUps.map(({ activeSessionId, ...wakeUp }) => ({
          ...wakeUp,
          sessionId,
          cwd,
          // The engine delivers nothing before the time of the wake-up.
          ...(error && isArmed(wakeUp)
            ? { error, retryAt: new Date(Math.max(until, Date.parse(wakeUp.nextRunAt) || 0)).toISOString() }
            : {}),
        }));
      }),
    /** Every wake-up of the conversations that match, until the user resumes it. */
    async pause(matches) {
      const paused = [...known].filter(([sessionId, { cwd }]) => matches({ sessionId, cwd }));
      for (const [sessionId] of paused) opening.add(sessionId);
      for (const [sessionId, { wakeUps }] of paused) {
        for (const { id } of wakeUps.filter(isArmed))
          await change(id, 'pause').catch(({ message }) => console.warn(`[wake-ups] ${message}`));
        opening.delete(sessionId);
      }
    },
    /** A turn ended. Returns whether the user hears about it: a conversation that wakes often says
     * so once an hour, when it begins to fail, and when its agent stops watching. */
    ended({ sessionId, status, error, prompt }) {
      let heard = true;
      const next = nextOf(sessionId);
      // The user asked nothing: Studio woke this conversation, or the engine that still held it.
      const woke = !prompt && next !== Infinity;
      if (woke && status === 'failed') heard = fail(sessionId, error) === 1;
      else if (woke && status === 'completed' && next === openedFor.get(sessionId)) {
        // The engine left it where it was: opening again at once would never end.
        fail(sessionId, tr('wakeups.unanswered'));
        heard = false;
      } else if (status === 'completed') {
        delayed.delete(sessionId);
        if (woke) heard = now() - (told.get(sessionId) || 0) >= HOUR;
        if (woke && heard) told.set(sessionId, now());
      }
      arm();
      return heard;
    },
    async close() {
      clearTimeout(timer);
      await writes;
    },
  };
}
