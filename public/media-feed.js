// Page-by-page feed of everything a conversation points at: the media index of
// one history page, plus the web links of that same page, newest first. The
// gallery asks for one page at a time, so a deep history is paid in visible
// chunks instead of one long wait before the first tile appears.
//
// Pages come from the media projection of the history (media=1): the same
// route, the same cursors, messages reduced to what the index reads and
// attachments without their bytes. A conversation whose full history weighs
// tens of megabytes of base64 is then walked in one or two requests, which is
// what makes the media attached by the user appear at once instead of five
// scroll-loads deep.
//
// The module stays pure and DOM-free so tests import it directly: `marked` is
// injected (the page passes the /vendor/marked.js instance, tests the
// node_modules copy), `api` is the only way out, and nothing here ever reaches
// an external host — a web link becomes a listed entry, never a request.
import { collectMediaItems, mediaHistoryPageUrl, mergeLiveMessages, MEDIA_PAGE_SIZE } from './media-index.js';

// Same scan cap as the media index: a single huge message never stalls the UI.
const MAX_SCANNED_TEXT = 200000;

// Readable caption of a link label: the nested text without its inline markup,
// so `[**Guide**](https://example.test)` reads as `Guide`.
function plainText(tokens) {
  let text = '';
  for (const node of Array.isArray(tokens) ? tokens : []) {
    if (!node || typeof node !== 'object') continue;
    if (Array.isArray(node.tokens) && node.tokens.length) text += plainText(node.tokens);
    else if (typeof node.text === 'string') text += node.text;
  }
  return text;
}

// Every Markdown link of a token tree, in document order, including autolinks
// and links nested in lists, quotes and tables. Fenced code carries no inline
// tokens, so it contributes nothing — the same rule the media index follows.
function walkLinks(nodes, push) {
  for (const node of Array.isArray(nodes) ? nodes : []) {
    if (!node || typeof node !== 'object') continue;
    if (node.type === 'link' && typeof node.href === 'string')
      push(node.href, plainText(node.tokens) || node.text);
    for (const value of Object.values(node)) if (Array.isArray(value)) walkLinks(value.flat(), push);
  }
}

// A web page is not a file: it keeps its absolute URL as identity and as
// target, with the host for the caption. http(s) only, so javascript:, data:,
// mailto:, anchors and project paths (the media index owns those) stay out.
function webLinkItem(href, label, context) {
  let parsed;
  try {
    parsed = new URL(String(href || ''));
  } catch {
    return null;
  }
  if (!['http:', 'https:'].includes(parsed.protocol) || !parsed.hostname) return null;
  const url = parsed.href;
  const domain = parsed.hostname.replace(/^www\./, '');
  return {
    id: `link:${url}`,
    kind: 'link',
    // Already usable: the gallery never resolves a link through the file API.
    url,
    name: String(label || '').trim() || domain,
    path: url,
    domain,
    cwd: context.cwd,
    basePath: context.basePath,
    mimeType: null,
    size: null,
    thumbnailUrl: null,
    downloadUrl: null,
    downloadName: null,
    origin: 'link',
    attachment: null,
    messageId: context.messageId,
    role: context.role,
    timestamp: context.timestamp,
    count: 1,
  };
}

// Web links of one message (text and reasoning), in document order.
export function collectWebLinks(message, { marked, cwd = '', basePath = '' } = {}) {
  if (!message || typeof message !== 'object' || typeof marked?.lexer !== 'function') return [];
  const context = {
    cwd,
    basePath,
    messageId: typeof message.id === 'string' ? message.id : null,
    role: typeof message.role === 'string' ? message.role : null,
    timestamp: message.timestamp ?? null,
  };
  const items = [];
  const push = (href, label) => {
    const item = webLinkItem(href, label, context);
    if (item) items.push(item);
  };
  for (const text of [message.text, message.thinking]) {
    if (typeof text !== 'string' || !text) continue;
    try {
      walkLinks(marked.lexer(text.slice(0, MAX_SCANNED_TEXT)), push);
    } catch {
      // A malformed or partially streamed message never breaks the feed.
    }
  }
  return items;
}

// One `next()` call = one history page, newest page first, newest item first
// inside it. Live run messages belong to the newest page only, so a running
// turn never reappears deeper in the feed. Entries are deduplicated for the
// whole feed, so a file linked in ten messages stays one tile whose `count`
// grows as older pages arrive. `done` turns true once the oldest page has been
// returned, or as soon as the walk cannot continue honestly (no cursor,
// repeated cursor, replaced history generation).
let feedRevision = 0;
export function createMediaFeed({
  api,
  marked,
  id,
  cwd = '',
  basePath = '',
  live = [],
  isCurrent = () => true,
} = {}) {
  if (typeof api !== 'function') throw new TypeError('createMediaFeed needs an api function');
  const byId = new Map();
  const revision = ++feedRevision;
  const requested = new Set();
  let cursor = null;
  let started = false;
  let finished = false;
  const alive = () => {
    if (!isCurrent()) throw new DOMException('Media feed binding changed', 'AbortError');
  };

  async function readPage() {
    if (finished) return [];
    const first = !started;
    started = true;
    let messages = [];
    if (id) {
      const before = cursor;
      if (before) requested.add(before);
      let page;
      try {
        page = (await api(mediaHistoryPageUrl(id, before, MEDIA_PAGE_SIZE))) || {};
      } catch (error) {
        alive();
        // A replaced source invalidates the cursor: never splice another
        // generation into the feed. Keep the pages already read, stop there.
        if (error?.status !== 409 || first) throw error;
        finished = true;
        return [];
      }
      alive();
      messages = Array.isArray(page.messages) ? page.messages : [];
      cursor = page.historyPage?.hasBefore === true ? page.historyPage.beforeCursor || null : null;
      if (!cursor || requested.has(cursor)) finished = true;
    } else finished = true;
    if (first) messages = mergeLiveMessages(messages, live);
    const items = [];
    const add = (item) => {
      const known = byId.get(item.id);
      // Already shown by a newer page: one tile, one more occurrence counted.
      if (known) {
        known.count++;
        return;
      }
      if (item.path && (item.kind === 'image' || item.kind === 'video')) {
        item.previewRevision = revision;
        if (item.url) item.thumbnailUrl = item.url = `${item.url}&preview=${revision}`;
      }
      byId.set(item.id, item);
      items.push(item);
    };
    for (const message of messages) {
      if (!message || typeof message !== 'object') continue;
      // ponytail: the media index is called per message so links keep their
      // place in the page; its own deduplication still runs inside a message,
      // and `add` closes the gap across messages and pages.
      for (const item of collectMediaItems([message], { marked, cwd, basePath })) add(item);
      for (const item of collectWebLinks(message, { marked, cwd, basePath })) add(item);
    }
    return items.reverse();
  }

  // Pages are a sequence: two overlapping `next()` calls (a fast scroll, a
  // click during a load) read two different pages instead of the same one.
  let chain = Promise.resolve([]);
  return {
    get done() {
      return finished;
    },
    next() {
      const run = () => readPage();
      chain = chain.then(run, run);
      return chain;
    },
  };
}
