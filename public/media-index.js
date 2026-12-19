// Ordered, deduplicated index of every local file a conversation links to:
// Markdown links, Markdown images and inline code spans of message text and
// reasoning, plus message attachments. The module stays pure and DOM-free so
// tests import it directly; `marked` is injected (the page passes the
// /vendor/marked.js instance, tests the node_modules copy) and only the
// explicit loader and resolver touch the network.
//
// Parity rules, so the index lists exactly what the transcript renders as a
// file link: public/file-links.js isFileReference + LINE_SUFFIX decide which
// hrefs and code spans qualify, over the same token model as the server-side
// lib/public-api-files.mjs extractLinkedReferences. Fenced code blocks,
// remote and data URLs, prose paths, HTML and tool arguments/results are
// never links.
import { isFileReference, LINE_SUFFIX } from './file-links.js';
import { historyPageUrl, prependHistoryPage, HISTORY_PAGE_SIZE } from './history-pages.js';

// Messages per media page. A media page carries no attachment bytes and no
// tool output (server projection, lib/media-history.mjs), so the whole of a
// long conversation arrives in one or two requests instead of a dozen pages
// of megabytes — which is what makes the media the user attached visible at
// once instead of five scroll-loads deep. 200 is the server page maximum.
export const MEDIA_PAGE_SIZE = 200;

// History page reduced to what this index reads. Same route, same cursors and
// same `historyPage` metadata as historyPageUrl: only the message shape is
// lighter, so the caller walks it exactly the same way.
export function mediaHistoryPageUrl(id, before = null, limit = MEDIA_PAGE_SIZE) {
  const query = new URLSearchParams({ id, limit: String(limit), media: '1' });
  if (before) query.set('before', before);
  return `/api/history?${query}`;
}

// Browser copy of the server allowlist (lib/project-files.mjs `mediaTypes`):
// passive formats a same-origin stream may display, never active content.
// Must equal the server map (unit-tested).
export const MEDIA_TYPES = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.avif': 'image/avif',
  '.bmp': 'image/bmp',
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.webm': 'video/webm',
  '.ogv': 'video/ogg',
  '.mov': 'video/quicktime',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.wav': 'audio/wav',
  '.flac': 'audio/flac',
  '.ogg': 'audio/ogg',
  '.oga': 'audio/ogg',
  '.opus': 'audio/ogg',
  '.pdf': 'application/pdf',
};
// Image formats the lighter reference route (/api/project-files/image) serves
// directly from a conversation reference, without resolving it first.
const INLINE_IMAGE_TYPES = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif']);
// Same scan cap as the server index: a single huge message never stalls the UI.
const MAX_SCANNED_TEXT = 200000;
const ATTACHMENT_ID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;

const kindOfMime = (mime) =>
  mime === 'application/pdf'
    ? 'pdf'
    : ['image', 'video', 'audio'].includes(mime.split('/')[0])
      ? mime.split('/')[0]
      : 'other';

export function extensionOf(value) {
  const text = String(value || '').split(/[?#]/)[0];
  const name = text.split(/[\\/]/).pop() || '';
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot).toLowerCase() : '';
}

export function basenameOf(value) {
  const text = String(value || '').replace(/[\\/]+$/, '');
  return text.split(/[\\/]/).pop() || text;
}

const mimeOf = (value) => {
  const mime = String(value || '')
    .split(';')[0]
    .trim()
    .toLowerCase();
  return /^[a-z]+\/[\w.+-]+$/.test(mime) ? mime : '';
};

// Shared classification for the index and the viewer: a declared MIME type
// wins, then the extension of the path, name or URL (data: URLs carry their
// own type). Anything outside the allowlist is 'other' — still a linked file,
// just not playable in place.
export const MEDIA_KINDS = ['image', 'video', 'audio', 'pdf', 'other'];
export function mediaKindFor(item = {}) {
  const value = typeof item === 'string' ? { path: item } : item || {};
  // Idempotent: an item already classified keeps its kind, so the viewer can
  // pass items through a second time without changing anything.
  if (MEDIA_KINDS.includes(value.kind)) return value.kind;
  const declared = mimeOf(value.mimeType);
  if (declared) return kindOfMime(declared);
  const data = /^data:([^;,]+)/i.exec(String(value.url || ''));
  if (data) return kindOfMime(mimeOf(data[1]));
  for (const source of [value.path, value.name, value.url]) {
    const mime = MEDIA_TYPES[extensionOf(source)];
    if (mime) return kindOfMime(mime);
  }
  return 'other';
}

export const mediaMimeFor = (value) => MEDIA_TYPES[extensionOf(value)] || null;

// Markdown link, image and code-span targets, in document order. Mirrors the
// server walker (lib/public-api-files.mjs): fenced code never contributes.
// Readable caption of a link or image label: the nested text without its
// inline markup, so `[**Guide**](docs/guide.md)` reads as `Guide`.
function plainText(tokens) {
  let text = '';
  for (const node of Array.isArray(tokens) ? tokens : []) {
    if (!node || typeof node !== 'object') continue;
    if (Array.isArray(node.tokens) && node.tokens.length) text += plainText(node.tokens);
    else if (typeof node.text === 'string') text += node.text;
  }
  return text;
}

function walkInlineTokens(nodes, push) {
  if (!Array.isArray(nodes)) return;
  for (const node of nodes) {
    if (!node || typeof node !== 'object') continue;
    if ((node.type === 'link' || node.type === 'image') && typeof node.href === 'string')
      push(node.href, node.type === 'image' ? 'inline' : 'link', plainText(node.tokens) || node.text);
    else if (node.type === 'codespan' && typeof node.text === 'string') push(node.text, 'code', '');
    if (Array.isArray(node.tokens)) walkInlineTokens(node.tokens, push);
    if (Array.isArray(node.items)) walkInlineTokens(node.items, push);
    if (node.type === 'table')
      for (const cell of [...(node.header || []), ...(node.rows || []).flat()])
        if (cell && Array.isArray(cell.tokens)) walkInlineTokens(cell.tokens, push);
  }
}

function scanText(text, marked, push) {
  if (typeof text !== 'string' || !text || typeof marked?.lexer !== 'function') return;
  let tokens;
  try {
    tokens = marked.lexer(text.slice(0, MAX_SCANNED_TEXT));
  } catch {
    // A malformed or partially streamed message never breaks the index.
    return;
  }
  walkInlineTokens(tokens, push);
}

// Reference URL of an image, usable at once: this route takes the raw
// conversation reference and re-checks it server side on every request
// (see public/inline-images.js). Heavier media goes through resolveMediaUrl.
export function imageReferenceUrl(reference, { cwd = '', basePath = '' } = {}) {
  const query = new URLSearchParams({ cwd: cwd || '', reference, basePath: basePath || '' });
  return `/api/project-files/image?${query}`;
}

// One entry per file: the line or range suffix of a source link, and a
// trailing Markdown anchor, name a place inside the file, not another file.
// A name that truly contains '#' keeps it, because the remainder would then
// not be a file reference at all.
export function normalizeReference(value) {
  const stripped = String(value || '')
    .trim()
    .replace(LINE_SUFFIX, '');
  const anchored = stripped.replace(/#[^#/\\]*$/, '');
  // Only when what remains still ends with a file extension, the same rule
  // isFileReference applies to bare names: 'notes/a#b.md' keeps its hash.
  return anchored !== stripped && /\.(?=[A-Za-z0-9]*[A-Za-z])[A-Za-z0-9]{1,10}$/.test(anchored)
    ? anchored
    : stripped;
}

function referenceItem(href, origin, label, context) {
  if (!isFileReference(href)) return null;
  const path = normalizeReference(href);
  // A bare separator ('/', '\\') is a candidate link for the transcript but
  // names no file: it never becomes a gallery entry.
  if (!path || !basenameOf(path)) return null;
  const mimeType = mediaMimeFor(path);
  const kind = mediaKindFor({ path, mimeType });
  const url =
    kind === 'image' && INLINE_IMAGE_TYPES.has(extensionOf(path)) ? imageReferenceUrl(path, context) : null;
  return {
    id: `ref:${path}`,
    kind,
    url,
    name: String(label || '').trim() || basenameOf(path),
    path,
    cwd: context.cwd,
    basePath: context.basePath,
    mimeType,
    size: null,
    thumbnailUrl: url,
    downloadUrl: null,
    downloadName: basenameOf(path),
    origin,
    attachment: null,
    messageId: context.messageId,
    role: context.role,
    timestamp: context.timestamp,
    count: 1,
  };
}

// A URL published by the server projection is used as given, but only when it
// names a Studio route: an item never carries an outside target.
const studioUrl = (value) => (typeof value === 'string' && /^\/api\/[\w-]/.test(value) ? value : null);

// Identity of an inline image: the same picture attached twice is one gallery
// entry. Live messages carry the base64 and saved ones only its fingerprint
// (mime, length, first 32 characters, see lib/media-history.mjs), so both
// forms of the same picture land on the same key and never produce two tiles.
const IMAGE_KEY_HEAD = 32;
const imageKey = (mimeType, data) => `${mimeType || 'image'}:${data.length}:${data.slice(0, IMAGE_KEY_HEAD)}`;
// Exact byte length of a base64 payload, without decoding it.
const base64Bytes = (data) =>
  Math.max(0, Math.floor((data.length * 3) / 4) - (data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0));

// Readable download name of an attachment that has none (native inline images
// carry bytes and a type, never a name).
const downloadNameFor = (name, mimeType) => {
  if (name) return name;
  const extension = Object.entries(MEDIA_TYPES).find(([, mime]) => mime === mimeType)?.[0];
  return extension ? `image${extension}` : null;
};

// Attachments of a message: uploaded files stream from their own route,
// inline images either keep their bytes in the message (live run) or point at
// the attachment route (saved history, projected without base64). No data:
// URL is built here, so a long history never duplicates megabytes of base64;
// resolveMediaUrl builds it for the item being displayed.
function attachmentItem(attachment, index, context) {
  if (!attachment || typeof attachment !== 'object') return null;
  const name = typeof attachment.name === 'string' ? attachment.name : '';
  // Slot of the attachment in its message: the identity the server projection
  // publishes, and what a transcript picture is matched against.
  const slot = Number.isSafeInteger(attachment.index) ? attachment.index : index;
  if (attachment.type === 'file') {
    const id = typeof attachment.id === 'string' ? attachment.id : '';
    const url = ATTACHMENT_ID.test(id) ? `/api/files/${id}` : null;
    const kind = mediaKindFor({ name, mimeType: attachment.mimeType });
    return {
      id: url ? `att-file:${id}` : `att-file:${context.messageId}:${slot}`,
      kind,
      // Passive media stream in place from the same route (seekable server
      // side), so an attached picture or video has a thumbnail and plays.
      url: ['image', 'video', 'audio', 'pdf'].includes(kind) ? url : null,
      name,
      path: null,
      cwd: context.cwd,
      basePath: context.basePath,
      mimeType: mimeOf(attachment.mimeType) || mediaMimeFor(name),
      size: Number.isSafeInteger(attachment.size) ? attachment.size : null,
      thumbnailUrl: ['image', 'video'].includes(kind) ? url : null,
      downloadUrl: url,
      downloadName: name || null,
      origin: 'attachment',
      attachment,
      attachmentIndex: slot,
      messageId: context.messageId,
      role: context.role,
      timestamp: context.timestamp,
      count: 1,
    };
  }
  if (attachment.type !== 'image') return null;
  const mimeType = mimeOf(attachment.mimeType) || null;
  const data = typeof attachment.data === 'string' ? attachment.data : '';
  const key = data
    ? imageKey(mimeType, data)
    : typeof attachment.key === 'string' && attachment.key
      ? attachment.key
      : '';
  // A picture without bytes and without fingerprint (an old or partial
  // message) stays listed once, under its message slot.
  const id = key ? `att-img:${key}` : `att-img:${context.messageId}:${slot}`;
  const url = studioUrl(attachment.url);
  return {
    id,
    kind: mimeType ? kindOfMime(mimeType) : 'image',
    url,
    name,
    path: null,
    cwd: context.cwd,
    basePath: context.basePath,
    mimeType,
    size: Number.isSafeInteger(attachment.size) ? attachment.size : data ? base64Bytes(data) : null,
    thumbnailUrl: url,
    downloadUrl: url,
    downloadName: downloadNameFor(name, mimeType),
    origin: 'attachment',
    attachment,
    attachmentIndex: slot,
    messageId: context.messageId,
    role: context.role,
    timestamp: context.timestamp,
    count: 1,
  };
}

// Ordered (oldest message first, document order inside a message, attachments
// last) and deduplicated by `id`: a reference linked ten times is one entry
// whose `count` says ten, keeping the provenance of its first occurrence.
export function collectMediaItems(
  messages,
  { marked, cwd = '', basePath = '', keepAttachments = false } = {},
) {
  const items = [];
  const byId = new Map();
  const add = (item) => {
    if (!item) return;
    if (keepAttachments && item.origin === 'attachment') {
      items.push(item);
      return;
    }
    const known = byId.get(item.id);
    if (known) {
      known.count++;
      return;
    }
    byId.set(item.id, item);
    items.push(item);
  };
  for (const message of Array.isArray(messages) ? messages : []) {
    if (!message || typeof message !== 'object') continue;
    const context = {
      cwd,
      basePath,
      messageId: typeof message.id === 'string' ? message.id : null,
      role: typeof message.role === 'string' ? message.role : null,
      timestamp: message.timestamp ?? null,
    };
    const push = (href, origin, label) => add(referenceItem(href, origin, label, context));
    scanText(message.text, marked, push);
    scanText(message.thinking, marked, push);
    if (Array.isArray(message.attachments))
      message.attachments.forEach((attachment, index) => add(attachmentItem(attachment, index, context)));
  }
  return items;
}

// Live run messages the transcript shows on top of saved history
// (run.base + run.messages). Saved ids win, so a confirmed message is never
// counted twice.
export function mergeLiveMessages(messages, live) {
  const list = (Array.isArray(live) ? live : []).filter((message) => message && typeof message === 'object');
  if (!list.length) return Array.isArray(messages) ? messages : [];
  const known = new Set(
    (messages || []).map((message) => message?.id).filter((id) => typeof id === 'string'),
  );
  return [
    ...(messages || []),
    ...list.filter((message) => typeof message.id !== 'string' || !known.has(message.id)),
  ];
}

// Whole conversation, not only the loaded reading window: pages back through
// /api/history with the shared cursor helpers, then adds the live messages.
// `complete` is false when the walk stopped early (page budget, repeated or
// missing cursor, replaced history generation), so the caller can say the
// index is partial instead of pretending it is exhaustive.
// ponytail: one page is bounded in message count, not bytes, so a very deep
// history is paid in transfer here; a server-side projection is the next step
// only if this becomes a real bottleneck.
export async function loadConversationMedia({
  api,
  marked,
  id,
  live = [],
  cwd = '',
  basePath = '',
  isCurrent = () => true,
  keepAttachments = false,
  mediaOnly = false,
  maxPages = Infinity,
} = {}) {
  if (typeof api !== 'function') throw new TypeError('loadConversationMedia needs an api function');
  const alive = () => {
    if (!isCurrent()) throw new DOMException('Media index binding changed', 'AbortError');
  };
  // mediaOnly: the lean pages of the media projection. Same cursors, same
  // walk, a hundred times less transfer, so the whole conversation can be
  // indexed where a full history would be paid in megabytes of base64.
  const pageUrl = mediaOnly
    ? (cursor, limit = MEDIA_PAGE_SIZE) => mediaHistoryPageUrl(id, cursor, limit)
    : (cursor, limit = HISTORY_PAGE_SIZE) => historyPageUrl(id, cursor, limit);
  let history = { messages: [], historyPage: null };
  let complete = true;
  if (id) {
    history = (await api(pageUrl(null))) || {};
    alive();
    const seen = new Set();
    let pages = 1;
    while (history.historyPage?.hasBefore === true) {
      const cursor = history.historyPage.beforeCursor;
      if (!cursor || seen.has(cursor) || pages >= maxPages) {
        complete = false;
        break;
      }
      seen.add(cursor);
      let older;
      try {
        older = await api(pageUrl(cursor));
      } catch (error) {
        alive();
        // A replaced source invalidates the cursor: never splice another
        // generation into this index. Keep the newest pages, say it is partial.
        if (error?.status !== 409) throw error;
        complete = false;
        break;
      }
      alive();
      history = prependHistoryPage(history, older);
      pages++;
    }
  }
  const messages = mergeLiveMessages(history.messages || [], live);
  return {
    items: collectMediaItems(messages, { marked, cwd, basePath, keepAttachments }),
    complete,
    messages: messages.length,
  };
}

// Lazy URL for the item being displayed. Attachments answer from their own
// bytes or route; a reference is resolved once through the project-files API
// and streamed from the seekable routes, which work for any size and for
// image, video, audio and pdf alike. An outside reference falls back to the
// external media route, which the server gates with the outside-preview
// setting. Nothing here widens access: both routes re-check the reference.
export async function resolveMediaUrl(item, { api } = {}) {
  if (!item || typeof item !== 'object') throw new TypeError('resolveMediaUrl needs a media item');
  const kind = item.kind || mediaKindFor(item);
  if (item.origin === 'attachment') {
    const attachment = item.attachment || {};
    const mimeType = item.mimeType || mimeOf(attachment.mimeType) || null;
    const inline =
      attachment.type === 'image' && typeof attachment.data === 'string' && attachment.data && mimeType
        ? `data:${mimeType};base64,${attachment.data}`
        : null;
    return {
      url: inline || item.url || item.downloadUrl || null,
      downloadUrl: item.downloadUrl || null,
      resolvedPath: null,
      mimeType,
      kind,
      external: false,
    };
  }
  if (typeof api !== 'function') throw new TypeError('resolveMediaUrl needs an api function');
  if (typeof item.path !== 'string' || !item.path)
    return {
      url: null,
      downloadUrl: null,
      resolvedPath: null,
      mimeType: item.mimeType || null,
      kind,
      external: false,
    };
  const reference = { cwd: item.cwd || '', reference: item.path, basePath: item.basePath || '' };
  let resolved;
  try {
    resolved = await api(`/api/project-files/resolve?${new URLSearchParams(reference)}`);
  } catch (error) {
    // Outside the project (or refused there): the exact-reference external
    // route decides, under the outside-preview setting. Missing, ambiguous or
    // invalid references stay errors for the caller to explain.
    if (error?.status !== 403) throw error;
    const query = new URLSearchParams(reference);
    return {
      url: `/api/file-previews/external/media?${query}`,
      downloadUrl: `/api/file-previews/external/media?${query}&download=1`,
      resolvedPath: null,
      mimeType: item.mimeType || mediaMimeFor(item.path),
      kind,
      external: true,
    };
  }
  const path = typeof resolved?.path === 'string' && !resolved.directory ? resolved.path : '';
  if (!path)
    return {
      url: null,
      downloadUrl: null,
      resolvedPath: typeof resolved?.path === 'string' ? resolved.path : null,
      mimeType: item.mimeType || mediaMimeFor(item.path),
      kind,
      external: false,
      ...(Array.isArray(resolved?.matches) ? { matches: resolved.matches } : {}),
      ...(resolved?.directory ? { directory: true } : {}),
    };
  const query = new URLSearchParams({ cwd: item.cwd || '', path });
  const mimeType = mediaMimeFor(path) || item.mimeType || null;
  return {
    url: `/api/project-files/media?${query}`,
    downloadUrl: `/api/project-files/download?${query}`,
    resolvedPath: path,
    mimeType,
    kind: mediaKindFor({ path, mimeType }),
    external: false,
  };
}
