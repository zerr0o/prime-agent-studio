// Independent browsers: windows of the user alone, tied to no conversation and no project.
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

// Never a conversation: their identifiers start with a letter or a digit (validId).
export const isFreeBrowser = (sid) => typeof sid === 'string' && /^_free-[a-f0-9]{32}$/.test(sid);
// Folder of their shared profile, apart from the one of each project. See docs/canvas.md.
export const FREE_PROFILE = createHash('sha256').update('studio:independent-browser').digest('hex');
const LIMIT = 16;

/** Addresses of their pages, found again after a restart of Studio. */
export function createFreePages(file) {
  const saved = new Map();
  let timer = null;
  try {
    for (const [sid, tabs] of Object.entries(JSON.parse(readFileSync(file, 'utf8'))).slice(-LIMIT))
      if (isFreeBrowser(sid) && Array.isArray(tabs)) saved.set(sid, tabs.slice(0, LIMIT));
  } catch (error) {
    if (error.code !== 'ENOENT') console.warn(`[native-browser] independent pages: ${error.message}`);
  }
  function flush() {
    if (!timer) return;
    clearTimeout(timer);
    timer = null;
    try {
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(`${file}.tmp`, JSON.stringify(Object.fromEntries(saved)));
      renameSync(`${file}.tmp`, file);
    } catch (error) {
      console.warn(`[native-browser] independent pages: ${error.message}`);
    }
  }
  return {
    flush,
    /** Every saved page, as the closed ones a user can open again. */
    all: () =>
      [...saved].flatMap(([sid, tabs]) =>
        tabs
          .filter((tab) => typeof tab?.url === 'string' && tab.url.length <= 8192 && /^(?:https?|file):/.test(tab.url))
          .map(({ url, title, selected }) => ({
            id: randomBytes(16).toString('hex'),
            sid,
            url,
            title: String(title || '').slice(0, 512),
            selected: selected === true,
          })),
      ),
    set(sid, tabs) {
      const pages = tabs
        .filter((tab) => /^(?:https?|file):/.test(tab.url))
        .map(({ url, title, selected }) => ({ url, title, selected }));
      if (JSON.stringify(saved.get(sid) || []) === JSON.stringify(pages)) return;
      if (pages.length) saved.set(sid, pages);
      else saved.delete(sid);
      timer ||= setTimeout(flush, 1000);
    },
  };
}
