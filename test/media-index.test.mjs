import test from 'node:test';
import assert from 'node:assert/strict';
import { marked } from 'marked';
import {
  MEDIA_TYPES,
  collectMediaItems,
  extensionOf,
  imageReferenceUrl,
  loadConversationMedia,
  mediaHistoryPageUrl,
  mediaKindFor,
  MEDIA_PAGE_SIZE,
  mergeLiveMessages,
  normalizeReference,
  resolveMediaUrl,
} from '../public/media-index.js';
import { mediaTypeFor } from '../lib/project-files.mjs';
import { extractLinkedReferences } from '../lib/public-api-files.mjs';
import { HISTORY_PAGE_SIZE } from '../public/history-pages.js';

const collect = (messages, options = {}) =>
  collectMediaItems(messages, { marked, cwd: 'C:/project', ...options });

test('media kinds mirror the server allowlist and tolerate already classified items', () => {
  for (const [extension, mime] of Object.entries(MEDIA_TYPES)) {
    const server = mediaTypeFor(`file${extension}`);
    assert.deepEqual(
      server,
      { mime, kind: mime === 'application/pdf' ? 'pdf' : mime.split('/')[0] },
      extension,
    );
    assert.equal(mediaKindFor({ path: `folder/file${extension.toUpperCase()}` }), server.kind, extension);
  }
  // No extension the server streams is missing from the browser copy.
  for (const extension of ['.png', '.mp4', '.mov', '.opus', '.pdf', '.avif'])
    assert.equal(MEDIA_TYPES[extension], mediaTypeFor(`a${extension}`).mime);
  assert.equal(mediaTypeFor('a.svg'), null);
  assert.equal(mediaKindFor({ path: 'a.svg' }), 'other');
  assert.equal(mediaKindFor({ path: 'notes.md' }), 'other');
  assert.equal(mediaKindFor({ name: 'clip.webm' }), 'video');
  assert.equal(mediaKindFor({ mimeType: 'image/png', path: 'strange.bin' }), 'image');
  assert.equal(mediaKindFor({ url: 'data:image/gif;base64,AAA' }), 'image');
  assert.equal(mediaKindFor('shot.jpeg'), 'image');
  // Idempotent for the viewer, which classifies items a second time.
  for (const kind of ['image', 'video', 'audio', 'pdf', 'other'])
    assert.equal(mediaKindFor({ kind, path: 'a.png' }), kind);
  assert.equal(mediaKindFor({ kind: 'bogus', path: 'a.png' }), 'image');
  assert.equal(extensionOf('https://x.test/a.png?v=2#x'), '.png');
});

test('links, images and code spans of text and reasoning become ordered items', () => {
  const items = collect([
    {
      id: 'm1',
      role: 'assistant',
      timestamp: '2026-01-01T10:00:00.000Z',
      text: [
        'See ![shot](assets/shot.png) then [the clip](media/clip.mp4) and `docs/report.pdf`.',
        '',
        '| file |',
        '| --- |',
        '| [table](media/table.webm) |',
        '',
        '```',
        '[hidden](secret/never.png)',
        '```',
        '',
        '[remote](https://example.test/a.png) [anchor](#top) [mail](mailto:a@b.test)',
      ].join('\n'),
      thinking: 'Checked [the sound](media/take.mp3).',
    },
  ]);
  assert.deepEqual(
    items.map((item) => [item.path, item.kind, item.origin, item.name]),
    [
      ['assets/shot.png', 'image', 'inline', 'shot'],
      ['media/clip.mp4', 'video', 'link', 'the clip'],
      ['docs/report.pdf', 'pdf', 'code', 'report.pdf'],
      ['media/table.webm', 'video', 'link', 'table'],
      ['media/take.mp3', 'audio', 'link', 'the sound'],
    ],
  );
  // Fenced code and remote or non-file targets never enter the index.
  assert.equal(
    items.some((item) => /never\.png|example\.test|#top|mailto/.test(item.path)),
    false,
  );
  const [image] = items;
  assert.equal(image.id, 'ref:assets/shot.png');
  assert.equal(image.url, imageReferenceUrl('assets/shot.png', { cwd: 'C:/project' }));
  assert.equal(image.url, image.thumbnailUrl);
  assert.equal(image.mimeType, 'image/png');
  assert.deepEqual(
    [image.messageId, image.role, image.timestamp, image.cwd, image.count],
    ['m1', 'assistant', '2026-01-01T10:00:00.000Z', 'C:/project', 1],
  );
  // Heavy media stays lazy: no URL before resolveMediaUrl.
  assert.equal(items[1].url, null);
  assert.equal(items[2].url, null);
});

test('the index keeps the viewer link rules and the server reference parity', () => {
  const text = [
    'Open [app](public/app.js:12) and [again](public/app.js#L4-L9).',
    'Absolute [log](C:\\Project\\notes.md) and [url](file:///C:/Project/report.pdf).',
    'Prose docs/guide.md stays prose, v4.4.3 is not a file, `README` is not a file.',
  ].join('\n');
  const items = collect([{ id: 'm1', text }]);
  assert.deepEqual(
    items.map((item) => item.path),
    ['public/app.js', 'C:\\Project\\notes.md', 'file:///C:/Project/report.pdf'],
  );
  // Line and range suffixes are one file, not three gallery entries.
  assert.equal(items[0].count, 2);
  assert.equal(items[0].name, 'app');
  // Same reference set as the server-side index, once suffixes are stripped.
  const server = [
    ...new Set(
      extractLinkedReferences([{ text }]).map((value) =>
        value.replace(/(?:#L?\d+(?:[-:]L?\d+)?|:\d+(?:[-:]\d+)?)$/, ''),
      ),
    ),
  ];
  assert.deepEqual(
    items.map((item) => item.path),
    server,
  );
});

test('one entry per file: line suffixes, anchors and separators are normalized', () => {
  const items = collect([
    {
      id: 'm1',
      text: [
        'Read [guide](docs/guide.md#install) then [guide again](docs/guide.md) at [line](docs/guide.md:42).',
        'Open [page](docs/report.pdf#page=3).',
        'Separators `/` and `\\` name nothing.',
        'A real name keeps its hash: [odd](notes/a#b.md).',
      ].join('\n'),
    },
  ]);
  assert.deepEqual(
    items.map((item) => [item.path, item.count]),
    [
      ['docs/guide.md', 3],
      ['docs/report.pdf', 1],
      ['notes/a#b.md', 1],
    ],
  );
  // Inline markup never leaks into a caption.
  assert.deepEqual(
    collect([{ id: 'm2', text: '[**Guide** `v2`](docs/guide.md) ![*shot*](a/shot.png)' }]).map((i) => i.name),
    ['Guide v2', 'shot'],
  );
  assert.equal(normalizeReference('docs/guide.md#install'), 'docs/guide.md');
  assert.equal(normalizeReference('docs/guide.md:42'), 'docs/guide.md');
  assert.equal(normalizeReference('file:///C:/x/report.pdf#page=3'), 'file:///C:/x/report.pdf');
  assert.equal(normalizeReference('notes/a#b.md'), 'notes/a#b.md');
});

test('attachments are listed after the text of their message and deduped by content', () => {
  const data = 'QUJD'.repeat(8);
  const messages = [
    {
      id: 'm1',
      role: 'user',
      timestamp: 1,
      text: 'Look at [plan](docs/plan.md)',
      attachments: [
        { type: 'image', mimeType: 'image/png', data },
        { type: 'file', id: '11111111-2222-4333-8444-555555555555', name: 'build.zip', size: 2048 },
        { type: 'element', name: 'card' },
      ],
    },
    {
      id: 'm2',
      role: 'user',
      timestamp: 2,
      attachments: [
        { type: 'image', mimeType: 'image/png', data },
        { type: 'image', mimeType: 'image/png' },
        { type: 'file', id: 'not-a-uuid', name: 'orphan.bin' },
      ],
    },
  ];
  const items = collect(messages);
  assert.deepEqual(
    items.map((item) => [item.origin, item.kind, item.name, item.messageId]),
    [
      ['link', 'other', 'plan', 'm1'],
      ['attachment', 'image', '', 'm1'],
      ['attachment', 'other', 'build.zip', 'm1'],
      ['attachment', 'image', '', 'm2'],
      ['attachment', 'other', 'orphan.bin', 'm2'],
    ],
  );
  const [, inlineImage, file, nativeImage, orphan] = items;
  // The same picture attached twice is one entry that counts two occurrences.
  assert.equal(inlineImage.count, 2);
  assert.equal(inlineImage.id.startsWith('att-img:image/png:'), true);
  assert.equal(inlineImage.url, null, 'base64 is never copied into the item');
  assert.equal(inlineImage.attachment.data, data);
  assert.equal(file.id, 'att-file:11111111-2222-4333-8444-555555555555');
  assert.equal(file.downloadUrl, '/api/files/11111111-2222-4333-8444-555555555555');
  assert.equal(file.size, 2048);
  // A native image without bytes and an attachment without a valid id stay
  // listed once, with no invented URL.
  assert.equal(nativeImage.id, 'att-img:m2:1');
  assert.equal(nativeImage.attachment.data, undefined);
  assert.equal(orphan.downloadUrl, null);
  // Composer element cards are not files.
  assert.equal(
    items.some((item) => item.name === 'card'),
    false,
  );
});

test('a broken or empty conversation yields an empty index', () => {
  assert.deepEqual(collect(null), []);
  assert.deepEqual(collect([null, 42, {}, { text: '' }, { attachments: 'no' }]), []);
  assert.deepEqual(collectMediaItems([{ text: '[a](a.png)' }], {}), [], 'no marked, no parsing');
});

test('live messages extend saved history without counting a message twice', () => {
  const saved = [{ id: 'm1' }, { id: 'm2' }];
  assert.equal(mergeLiveMessages(saved, []), saved);
  assert.deepEqual(
    mergeLiveMessages(saved, [{ id: 'm2' }, { id: 'run-1' }, { role: 'assistant' }, null]).map(
      (m) => m.id || m.role,
    ),
    ['m1', 'm2', 'run-1', 'assistant'],
  );
});

test('the loader walks the whole paginated history and appends live messages', async () => {
  const pages = {
    none: {
      messages: [{ id: 'm3', text: '![c](c.png)' }],
      historyPage: { hasBefore: true, beforeCursor: 'cursor-2' },
    },
    'cursor-2': {
      messages: [{ id: 'm2', text: '![b](b.png)' }],
      historyPage: { hasBefore: true, beforeCursor: 'cursor-1' },
    },
    'cursor-1': { messages: [{ id: 'm1', text: '![a](a.png)' }], historyPage: { hasBefore: false } },
  };
  const calls = [];
  const api = async (url) => {
    const query = new URL(url, 'http://local');
    calls.push([query.searchParams.get('before'), query.searchParams.get('limit')]);
    return structuredClone(pages[query.searchParams.get('before') || 'none']);
  };
  const result = await loadConversationMedia({
    api,
    marked,
    id: 'session-1',
    cwd: 'C:/project',
    live: [
      { id: 'm3', text: '![c](c.png)' },
      { id: 'run-1', text: '![live](live.png)' },
    ],
  });
  assert.deepEqual(calls, [
    [null, String(HISTORY_PAGE_SIZE)],
    ['cursor-2', String(HISTORY_PAGE_SIZE)],
    ['cursor-1', String(HISTORY_PAGE_SIZE)],
  ]);
  assert.equal(result.complete, true);
  assert.equal(result.messages, 4);
  // Oldest first, and the live message closes the list exactly once.
  assert.deepEqual(
    result.items.map((item) => item.path),
    ['a.png', 'b.png', 'c.png', 'live.png'],
  );
  assert.deepEqual(
    result.items.map((item) => item.count),
    [1, 1, 1, 1],
  );
});

test('the loader reports a partial index instead of looping or mixing generations', async () => {
  const page = (cursor) => ({
    messages: [{ id: cursor, text: `![${cursor}](${cursor}.png)` }],
    historyPage: { hasBefore: true, beforeCursor: cursor },
  });
  const budget = await loadConversationMedia({
    api: async () => page('same'),
    marked,
    id: 's',
    maxPages: 3,
  });
  assert.equal(budget.complete, false);
  const replaced = await loadConversationMedia({
    api: async (url) => {
      if (!url.includes('before=')) return page('gone');
      throw Object.assign(new Error('History changed'), { status: 409 });
    },
    marked,
    id: 's',
  });
  assert.equal(replaced.complete, false);
  assert.deepEqual(
    replaced.items.map((item) => item.path),
    ['gone.png'],
  );
  await assert.rejects(
    loadConversationMedia({
      api: async () => {
        throw Object.assign(new Error('offline'), { status: 500 });
      },
      marked,
      id: 's',
    }),
    /offline/,
  );
  await assert.rejects(loadConversationMedia({ marked, id: 's' }), TypeError);
  // No session yet: only the live messages are indexed, with no request at all.
  const live = await loadConversationMedia({
    api: async () => assert.fail('no request expected'),
    marked,
    id: '',
    live: [{ id: 'run-1', text: '![a](a.png)' }],
  });
  assert.deepEqual(
    live.items.map((item) => item.path),
    ['a.png'],
  );
  assert.equal(live.complete, true);
});

test('an abandoned media index stops at the next page', async () => {
  let current = true;
  await assert.rejects(
    loadConversationMedia({
      api: async () => {
        current = false;
        return { messages: [], historyPage: { hasBefore: true, beforeCursor: 'c' } };
      },
      marked,
      id: 's',
      isCurrent: () => current,
    }),
    (error) => error.name === 'AbortError',
  );
});

test('resolveMediaUrl serves image, video and pdf references from the secure routes', async () => {
  const [image, video, pdf] = collect([
    { id: 'm1', text: '![s](assets/shot.png) [v](media/clip.mp4) [p](docs/report.pdf)' },
  ]);
  const api = async (url) => {
    assert.equal(url.startsWith('/api/project-files/resolve?'), true);
    const query = new URL(url, 'http://local').searchParams;
    assert.equal(query.get('cwd'), 'C:/project');
    return { path: `resolved/${query.get('reference').split('/').pop()}` };
  };
  for (const [item, kind, mime] of [
    [image, 'image', 'image/png'],
    [video, 'video', 'video/mp4'],
    [pdf, 'pdf', 'application/pdf'],
  ]) {
    const resolved = await resolveMediaUrl(item, { api });
    assert.equal(resolved.kind, kind);
    assert.equal(resolved.mimeType, mime);
    assert.equal(resolved.external, false);
    assert.equal(resolved.resolvedPath, `resolved/${item.path.split('/').pop()}`);
    assert.equal(
      resolved.url,
      `/api/project-files/media?${new URLSearchParams({ cwd: 'C:/project', path: resolved.resolvedPath })}`,
    );
    assert.equal(
      resolved.downloadUrl,
      `/api/project-files/download?${new URLSearchParams({ cwd: 'C:/project', path: resolved.resolvedPath })}`,
    );
  }
});

test('resolveMediaUrl falls back to the gated outside route and never invents a URL', async () => {
  const [outside] = collect([{ id: 'm1', text: '[clip](C:/elsewhere/clip.mp4)' }]);
  const refused = async () => {
    throw Object.assign(new Error('Ce fichier ne se trouve pas dans le projet'), { status: 403 });
  };
  const external = await resolveMediaUrl(outside, { api: refused });
  const query = new URLSearchParams({ cwd: 'C:/project', reference: 'C:/elsewhere/clip.mp4', basePath: '' });
  assert.equal(external.external, true);
  assert.equal(external.url, `/api/file-previews/external/media?${query}`);
  assert.equal(external.downloadUrl, `/api/file-previews/external/media?${query}&download=1`);
  // A missing or ambiguous reference stays an error or an explicit no-URL answer.
  await assert.rejects(
    resolveMediaUrl(outside, {
      api: async () => {
        throw Object.assign(new Error('Document introuvable'), { status: 404 });
      },
    }),
    /introuvable/,
  );
  const ambiguous = await resolveMediaUrl(outside, {
    api: async () => ({ matches: [{ path: 'a/clip.mp4' }, { path: 'b/clip.mp4' }] }),
  });
  assert.equal(ambiguous.url, null);
  assert.equal(ambiguous.matches.length, 2);
  const directory = await resolveMediaUrl(outside, { api: async () => ({ path: 'media', directory: true }) });
  assert.equal(directory.url, null);
  assert.equal(directory.directory, true);
});

test('resolveMediaUrl builds attachment URLs without touching the network', async () => {
  const data = 'QUJD'.repeat(8);
  const items = collect([
    {
      id: 'm1',
      attachments: [
        { type: 'image', mimeType: 'image/webp', data },
        { type: 'file', id: '11111111-2222-4333-8444-555555555555', name: 'notes.pdf' },
        { type: 'image', mimeType: 'image/png' },
      ],
    },
  ]);
  const api = async () => assert.fail('attachments need no request');
  const inline = await resolveMediaUrl(items[0], { api });
  assert.equal(inline.url, `data:image/webp;base64,${data}`);
  assert.equal(inline.kind, 'image');
  assert.equal(inline.resolvedPath, null);
  const file = await resolveMediaUrl(items[1], { api });
  assert.equal(file.url, '/api/files/11111111-2222-4333-8444-555555555555');
  assert.equal(file.downloadUrl, file.url);
  assert.equal(file.kind, 'pdf');
  const native = await resolveMediaUrl(items[2], { api });
  assert.equal(native.url, null);
  await assert.rejects(resolveMediaUrl(null, { api }), TypeError);
  await assert.rejects(resolveMediaUrl({ path: 'a.png', origin: 'link' }, {}), TypeError);
});

test('an uploaded picture or video streams from its own route, a document does not', () => {
  const upload = (name) => ({
    type: 'file',
    id: '11111111-2222-4333-8444-555555555555',
    name,
    size: 10,
  });
  const route = '/api/files/11111111-2222-4333-8444-555555555555';
  const kinds = {};
  for (const name of ['shot.png', 'clip.mp4', 'take.mp3', 'notes.pdf', 'build.zip']) {
    const [item] = collect([{ id: `m-${name}`, attachments: [upload(name)] }]);
    kinds[name] = [item.kind, item.url, item.thumbnailUrl, item.downloadUrl];
  }
  // Passive media display in place; a thumbnail is asked only where a picture
  // can be drawn; every upload keeps its download link.
  assert.deepEqual(kinds, {
    'shot.png': ['image', route, route, route],
    'clip.mp4': ['video', route, route, route],
    'take.mp3': ['audio', route, null, route],
    'notes.pdf': ['pdf', route, null, route],
    'build.zip': ['other', null, null, route],
  });
  // An attachment with no usable id invents no route at all.
  const [orphan] = collect([{ id: 'm1', attachments: [{ type: 'file', id: 'nope', name: 'a.png' }] }]);
  assert.deepEqual([orphan.url, orphan.thumbnailUrl, orphan.downloadUrl], [null, null, null]);
  assert.equal(orphan.attachmentIndex, 0);
});

test('mediaOnly walks the lean media pages, with the same cursors', async () => {
  const calls = [];
  const pages = {
    none: {
      messages: [
        {
          id: 'm2',
          role: 'user',
          text: 'La capture',
          attachments: [
            {
              type: 'image',
              mimeType: 'image/png',
              index: 0,
              key: 'image/png:96:AAAA',
              url: '/api/session-attachments/image?id=s&message=m2&index=0',
              size: 70,
            },
          ],
        },
      ],
      historyPage: { hasBefore: true, beforeCursor: 'cursor-1' },
    },
    'cursor-1': {
      messages: [{ id: 'm1', role: 'user', text: '![a](a.png)', attachments: [] }],
      historyPage: { hasBefore: false },
    },
  };
  const api = async (url) => {
    const query = new URL(url, 'http://local');
    calls.push([
      query.pathname,
      query.searchParams.get('media'),
      query.searchParams.get('limit'),
      query.searchParams.get('before'),
    ]);
    return structuredClone(pages[query.searchParams.get('before') || 'none']);
  };
  const result = await loadConversationMedia({ api, marked, id: 's', cwd: 'C:/project', mediaOnly: true });
  assert.deepEqual(calls, [
    ['/api/history', '1', String(MEDIA_PAGE_SIZE), null],
    ['/api/history', '1', String(MEDIA_PAGE_SIZE), 'cursor-1'],
  ]);
  assert.equal(result.complete, true);
  const picture = result.items.find((item) => item.origin === 'attachment');
  // Enough to display it and to find it again in the transcript: the route,
  // the message and the slot of the attachment.
  assert.equal(picture.id, 'att-img:image/png:96:AAAA');
  assert.equal(picture.url, '/api/session-attachments/image?id=s&message=m2&index=0');
  assert.deepEqual([picture.messageId, picture.attachmentIndex], ['m2', 0]);
  assert.equal(picture.size, 70);
  assert.equal(mediaHistoryPageUrl('s'), `/api/history?id=s&limit=${MEDIA_PAGE_SIZE}&media=1`);
  assert.equal(mediaHistoryPageUrl('s', 'c', 5), '/api/history?id=s&limit=5&media=1&before=c');
  // The default loader keeps the full pages, untouched.
  const full = [];
  await loadConversationMedia({
    api: async (url) => {
      full.push(new URL(url, 'http://local').searchParams.get('media'));
      return { messages: [], historyPage: { hasBefore: false } };
    },
    marked,
    id: 's',
  });
  assert.deepEqual(full, [null]);
});
