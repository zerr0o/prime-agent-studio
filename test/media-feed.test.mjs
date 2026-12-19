import test from 'node:test';
import assert from 'node:assert/strict';
import { marked } from 'marked';
import { collectWebLinks, createMediaFeed } from '../public/media-feed.js';
import { MEDIA_PAGE_SIZE } from '../public/media-index.js';

// One fake history: pages are keyed by the cursor that asks for them, exactly
// like /api/history answers (newest page first, `before` walks backwards).
function fakeHistory(pages) {
  const calls = [];
  const api = async (url) => {
    assert.equal(url.startsWith('/api/history?'), true, url);
    const query = new URL(url, 'http://local').searchParams;
    calls.push([query.get('before'), query.get('limit')]);
    const page = pages[query.get('before') || 'none'];
    if (typeof page === 'function') return page();
    return structuredClone(page);
  };
  return { api, calls };
}

const paths = (items) => items.map((item) => item.path);

test('a feed reads one history page per call, newest first, live messages on top', async () => {
  const { api, calls } = fakeHistory({
    none: {
      messages: [{ id: 'm3', text: 'Voir ![c](c.png) puis [site](https://example.test/docs)' }],
      historyPage: { hasBefore: true, beforeCursor: 'cursor-2' },
    },
    'cursor-2': {
      messages: [{ id: 'm2', text: '![b](b.png)' }],
      historyPage: { hasBefore: true, beforeCursor: 'cursor-1' },
    },
    'cursor-1': {
      messages: [{ id: 'm1', text: '![a](a.png)' }],
      historyPage: { hasBefore: false, beforeCursor: null },
    },
  });
  const feed = createMediaFeed({
    api,
    marked,
    id: 'session-1',
    cwd: 'C:/project',
    live: [
      { id: 'm3', text: '![c](c.png)' },
      { id: 'run-1', text: '![live](live.png)' },
    ],
  });
  assert.equal(feed.done, false);
  const first = await feed.next();
  // Newest item first: the live message, then the newest saved message, and
  // the web link of that message keeps its place next to its media.
  assert.deepEqual(paths(first), ['live.png', 'https://example.test/docs', 'c.png']);
  assert.deepEqual(calls, [[null, String(MEDIA_PAGE_SIZE)]]);
  assert.equal(feed.done, false);
  assert.equal(first[0].cwd, 'C:/project');

  const second = await feed.next();
  assert.deepEqual(paths(second), ['b.png']);
  assert.deepEqual(calls[1], ['cursor-2', String(MEDIA_PAGE_SIZE)]);
  assert.equal(feed.done, false);

  const third = await feed.next();
  assert.deepEqual(paths(third), ['a.png']);
  assert.deepEqual(calls[2], ['cursor-1', String(MEDIA_PAGE_SIZE)]);
  // Oldest page read: the feed is over and asks nothing more.
  assert.equal(feed.done, true);
  assert.deepEqual(await feed.next(), []);
  assert.equal(calls.length, 3);
});

test('entries stay unique across pages, with the occurrences counted', async () => {
  const { api, calls } = fakeHistory({
    none: {
      messages: [
        { id: 'm2', text: '[plan](docs/plan.md) et [plan](docs/plan.md:12)' },
        { id: 'm3', text: '[plan](docs/plan.md) et [doc](https://example.test/a)' },
      ],
      historyPage: { hasBefore: true, beforeCursor: 'cursor-1' },
    },
    'cursor-1': {
      messages: [{ id: 'm1', text: '[plan](docs/plan.md) ![shot](shot.png) [doc](https://example.test/a)' }],
      historyPage: { hasBefore: false },
    },
  });
  const feed = createMediaFeed({ api, marked, id: 's', cwd: 'C:/project' });
  const first = await feed.next();
  assert.deepEqual(paths(first), ['https://example.test/a', 'docs/plan.md']);
  // Three links to the same file inside one page: one entry, three occurrences.
  assert.equal(first.find((item) => item.path === 'docs/plan.md').count, 3);
  const older = await feed.next();
  // The older page repeats both: nothing is listed twice, counts keep growing.
  assert.deepEqual(paths(older), ['shot.png']);
  assert.equal(first.find((item) => item.path === 'docs/plan.md').count, 4);
  assert.equal(first.find((item) => item.kind === 'link').count, 2);
  assert.equal(feed.done, true);
  assert.equal(calls.length, 2);
});

test('web links are http(s) only, named by their label and never fetched', async () => {
  const text = [
    'Lire [le guide](https://www.Example.test/guide?a=1#part) et <https://docs.example.test/api>.',
    '',
    '- [**Studio**](http://studio.example.test)',
    '',
    '> [cité](https://quote.example.test)',
    '',
    '| lien |',
    '| --- |',
    '| [tableau](https://table.example.test) |',
    '',
    '```',
    '[caché](https://hidden.example.test)',
    '```',
    '',
    '[ancre](#top) [mail](mailto:a@b.test) [script](javascript:alert(1)) [fichier](docs/plan.md)',
    '[ftp](ftp://files.example.test/a.zip) [data](data:text/html,<b>x</b>)',
  ].join('\n');
  const { api, calls } = fakeHistory({
    none: {
      messages: [
        { id: 'm1', role: 'assistant', timestamp: 7, text, thinking: '[pensé](https://think.example.test)' },
      ],
      historyPage: { hasBefore: false },
    },
  });
  const feed = createMediaFeed({ api, marked, id: 's', cwd: 'C:/project' });
  const items = await feed.next();
  const links = items.filter((item) => item.kind === 'link');
  assert.deepEqual(links.map((item) => [item.url, item.name, item.domain]).reverse(), [
    ['https://www.example.test/guide?a=1#part', 'le guide', 'example.test'],
    ['https://docs.example.test/api', 'https://docs.example.test/api', 'docs.example.test'],
    ['http://studio.example.test/', 'Studio', 'studio.example.test'],
    ['https://quote.example.test/', 'cité', 'quote.example.test'],
    ['https://table.example.test/', 'tableau', 'table.example.test'],
    ['https://think.example.test/', 'pensé', 'think.example.test'],
  ]);
  // Fenced code, anchors, mail, scripts, data and other protocols stay out,
  // and a project path stays a file entry of the media index.
  assert.equal(
    links.some((item) => /hidden|mailto|javascript|ftp|data:|#top/.test(item.url)),
    false,
  );
  assert.deepEqual(
    items.filter((item) => item.kind !== 'link').map((item) => item.path),
    ['docs/plan.md'],
  );
  const [link] = links.slice(-1);
  assert.deepEqual(
    [link.id, link.path, link.origin, link.messageId, link.role, link.timestamp, link.count],
    ['link:https://www.example.test/guide?a=1#part', link.url, 'link', 'm1', 'assistant', 7, 1],
  );
  // Nothing outside /api/history is ever requested: no external call at all.
  assert.deepEqual(calls, [[null, String(MEDIA_PAGE_SIZE)]]);
  assert.deepEqual(link.thumbnailUrl, null);
  assert.deepEqual(link.downloadUrl, null);
  // An unnamed link falls back to its host, a malformed one is not a link.
  const [bare] = collectWebLinks({ id: 'm', text: '[](https://bare.example.test/x)' }, { marked });
  assert.deepEqual([bare.name, bare.domain], ['bare.example.test', 'bare.example.test']);
  assert.deepEqual(collectWebLinks({ id: 'm', text: '[x](https://)' }, { marked }), []);
  assert.deepEqual(collectWebLinks({ id: 'm', text: '[x](https://a.test)' }, {}), []);
  assert.deepEqual(collectWebLinks(null, { marked }), []);
});

test('a feed without a session lists the live messages without any request', async () => {
  const feed = createMediaFeed({
    api: async () => assert.fail('no request expected'),
    marked,
    id: '',
    live: [{ id: 'run-1', text: '![a](a.png) [site](https://example.test)' }],
  });
  assert.deepEqual(paths(await feed.next()), ['https://example.test/', 'a.png']);
  assert.equal(feed.done, true);
  assert.deepEqual(await feed.next(), []);
  assert.throws(() => createMediaFeed({ marked, id: 's' }), TypeError);
});

test('a feed stops honestly instead of looping or mixing history generations', async () => {
  const loop = fakeHistory({
    none: {
      messages: [{ id: 'm2', text: '![b](b.png)' }],
      historyPage: { hasBefore: true, beforeCursor: 'same' },
    },
    same: {
      messages: [{ id: 'm1', text: '![a](a.png)' }],
      historyPage: { hasBefore: true, beforeCursor: 'same' },
    },
  });
  const looping = createMediaFeed({ api: loop.api, marked, id: 's' });
  assert.deepEqual(paths(await looping.next()), ['b.png']);
  assert.deepEqual(paths(await looping.next()), ['a.png']);
  // The same cursor twice would read the same page for ever: the feed ends.
  assert.equal(looping.done, true);
  assert.equal(loop.calls.length, 2);

  const replaced = fakeHistory({
    none: {
      messages: [{ id: 'm2', text: '![b](b.png)' }],
      historyPage: { hasBefore: true, beforeCursor: 'gone' },
    },
    gone: () => {
      throw Object.assign(new Error('History changed'), { status: 409 });
    },
  });
  const feed = createMediaFeed({ api: replaced.api, marked, id: 's' });
  assert.deepEqual(paths(await feed.next()), ['b.png']);
  assert.deepEqual(await feed.next(), []);
  assert.equal(feed.done, true);

  // A real failure stays a failure, on the first page as on a later one.
  const offline = createMediaFeed({
    api: async () => {
      throw Object.assign(new Error('offline'), { status: 500 });
    },
    marked,
    id: 's',
  });
  await assert.rejects(offline.next(), /offline/);
  const gone = createMediaFeed({
    api: async () => {
      throw Object.assign(new Error('History changed'), { status: 409 });
    },
    marked,
    id: 's',
  });
  await assert.rejects(gone.next(), /History changed/);
});

test('an abandoned feed stops at its next page', async () => {
  let current = true;
  const feed = createMediaFeed({
    api: async () => {
      current = false;
      return { messages: [], historyPage: { hasBefore: true, beforeCursor: 'c' } };
    },
    marked,
    id: 's',
    isCurrent: () => current,
  });
  await assert.rejects(feed.next(), (error) => error.name === 'AbortError');
});

test('overlapping calls read two different pages, never the same one twice', async () => {
  const { api, calls } = fakeHistory({
    none: {
      messages: [{ id: 'm2', text: '![b](b.png)' }],
      historyPage: { hasBefore: true, beforeCursor: 'c1' },
    },
    c1: { messages: [{ id: 'm1', text: '![a](a.png)' }], historyPage: { hasBefore: false } },
  });
  const feed = createMediaFeed({ api, marked, id: 's' });
  const [first, second, third] = await Promise.all([feed.next(), feed.next(), feed.next()]);
  assert.deepEqual([paths(first), paths(second), paths(third)], [['b.png'], ['a.png'], []]);
  assert.deepEqual(
    calls.map(([before]) => before),
    [null, 'c1'],
  );
  assert.equal(feed.done, true);
});
