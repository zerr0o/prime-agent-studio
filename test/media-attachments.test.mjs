import test from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { marked } from 'marked';
import { createApp } from '../server.mjs';
import { createFileStore } from '../lib/files.mjs';
import {
  findMediaImage,
  mediaAttachment,
  mediaHistoryMessages,
  mediaImageKey,
} from '../lib/media-history.mjs';
import { collectMediaItems, mediaHistoryPageUrl, MEDIA_PAGE_SIZE } from '../public/media-index.js';

// One real 1x1 PNG, the smallest valid picture Studio accepts in a message.
const PIXEL_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const PIXEL = Buffer.from(PIXEL_PNG_BASE64, 'base64');
const SESSION = 'media-attachments-session';

// Binary-safe request helper: attachment responses are not text.
function http(port, path, { method = 'GET', headers = {} } = {}) {
  return new Promise((done, reject) => {
    const req = request({ hostname: '127.0.0.1', port, path, method, headers }, (response) => {
      const chunks = [];
      response.on('data', (chunk) => chunks.push(chunk));
      response.on('error', reject);
      response.on('end', () => {
        const body = Buffer.concat(chunks);
        let json;
        try {
          json = JSON.parse(body.toString('utf8'));
        } catch {
          /* binary body */
        }
        done({ status: response.statusCode, headers: response.headers, body, json });
      });
    });
    req.setTimeout(10000, () => req.destroy(new Error('fixture request timed out')));
    req.on('error', reject);
    req.end();
  });
}

function fakeRuntime() {
  return {
    async getStatus() {
      return { available: true, version: 'fixture', nodeVersion: process.versions.node };
    },
    async getModels() {
      return { models: [], default: { model: 'fixture/no-provider' } };
    },
    async start() {
      throw new Error('no agents in fixture');
    },
    async close() {},
  };
}

// Isolated Studio: one project, one saved conversation whose user messages
// carry a native inline image and an uploaded file. Never reads real sessions.
async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'prime-media-attachments-'));
  t.after(async () => {
    assert.equal(dirname(resolve(root)), resolve(tmpdir()));
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const project = join(root, 'project');
  const sessionDir = join(root, 'sessions');
  const dataDir = join(root, 'data');
  await mkdir(project, { recursive: true });
  await mkdir(sessionDir, { recursive: true });
  const uploads = createFileStore(join(dataDir, 'attachments'));
  const [picture, archive] = await uploads.save([
    { name: 'capture jointe.png', data: PIXEL_PNG_BASE64 },
    { name: 'build.bin', data: Buffer.from('ARCHIVE-BYTES').toString('base64') },
  ]);
  const at = (minute) => new Date(Date.UTC(2026, 11, 18, 10, minute)).toISOString();
  const entries = [
    { type: 'session', id: SESSION, cwd: project, timestamp: at(0), version: 3 },
    { type: 'session_info', id: 'name', parentId: null, name: 'Pieces jointes', timestamp: at(0) },
    {
      type: 'message',
      id: 'user-image',
      parentId: 'name',
      timestamp: at(1),
      message: {
        role: 'user',
        content: [
          { type: 'text', text: 'Voici la capture.' },
          { type: 'image', mimeType: 'image/png', data: PIXEL_PNG_BASE64 },
        ],
      },
    },
    {
      type: 'message',
      id: 'user-files',
      parentId: 'user-image',
      timestamp: at(2),
      message: {
        role: 'user',
        content: `Et les fichiers.\n\n<prime_studio_files>\n${JSON.stringify([
          { id: picture.id, name: picture.name, size: picture.size },
          { id: archive.id, name: archive.name, size: archive.size },
        ])}\n</prime_studio_files>`,
      },
    },
    {
      type: 'message',
      id: 'answer',
      parentId: 'user-files',
      timestamp: at(3),
      message: { role: 'assistant', content: 'Bien recu.', stopReason: 'stop' },
    },
  ];
  await writeFile(
    join(sessionDir, `${SESSION}.jsonl`),
    entries.map((e) => JSON.stringify(e)).join('\n') + '\n',
  );
  const app = createApp({
    agentHome: join(root, 'agent'),
    sessionDir,
    dataDir,
    initialCwd: project,
    runtime: fakeRuntime(),
  });
  await new Promise((done) => app.server.listen(0, '127.0.0.1', done));
  t.after(() => app.close());
  return { port: app.server.address().port, project, picture, archive };
}

test('the media projection keeps what the index reads and drops the bytes', () => {
  const messages = [
    {
      id: 'm1',
      role: 'user',
      timestamp: 7,
      text: 'Voir [plan](docs/plan.md)',
      thinking: 'reflexion',
      tools: [{ id: 't1', name: 'shell', result: 'x'.repeat(100000) }],
      usage: { input: 10 },
      attachments: [
        { type: 'image', mimeType: 'image/png', data: PIXEL_PNG_BASE64 },
        { type: 'file', id: '11111111-2222-4333-8444-555555555555', name: 'build.zip', size: 2048 },
      ],
    },
    null,
    { id: 'm2', role: 'assistant', text: 'ok' },
  ];
  const projected = mediaHistoryMessages('session-1', messages);
  assert.equal(projected.length, 2);
  const [first, second] = projected;
  // Only the fields the browser index reads survive.
  assert.deepEqual(Object.keys(first).sort(), ['attachments', 'id', 'role', 'text', 'thinking', 'timestamp']);
  assert.equal(JSON.stringify(projected).includes(PIXEL_PNG_BASE64), false, 'no base64 is ever sent');
  assert.equal(JSON.stringify(projected).includes('shell'), false, 'tool output is not media');
  assert.deepEqual(second.attachments, []);
  const [image, file] = first.attachments;
  assert.deepEqual(image, {
    type: 'image',
    mimeType: 'image/png',
    index: 0,
    key: mediaImageKey('image/png', PIXEL_PNG_BASE64),
    url: '/api/session-attachments/image?id=session-1&message=m1&index=0',
    size: PIXEL.length,
  });
  // An upload keeps its own route and its metadata, with its slot.
  assert.deepEqual(file, {
    type: 'file',
    id: '11111111-2222-4333-8444-555555555555',
    name: 'build.zip',
    size: 2048,
    index: 1,
  });
  // A message that cannot be found again publishes no byte route.
  assert.equal(mediaAttachment({ type: 'image', mimeType: 'image/png', data: 'QUJD' }, 0, {}).url, undefined);
});

test('the projected fingerprint equals the identity the browser computes', () => {
  const message = {
    id: 'm1',
    role: 'user',
    attachments: [{ type: 'image', mimeType: 'image/png', data: PIXEL_PNG_BASE64 }],
  };
  const live = collectMediaItems([message], { marked });
  const saved = collectMediaItems(mediaHistoryMessages('session-1', [message]), { marked });
  // The same picture seen live (with its bytes) and read back from saved
  // history (fingerprint only) is ONE gallery entry, never two tiles.
  assert.equal(live[0].id, saved[0].id);
  assert.equal(
    collectMediaItems([message, ...mediaHistoryMessages('session-1', [{ ...message, id: 'm2' }])], {
      marked,
    }).length,
    1,
  );
  // Only the saved copy carries a route; both carry the same slot.
  assert.equal(live[0].url, null);
  assert.equal(saved[0].url, '/api/session-attachments/image?id=session-1&message=m1&index=0');
  assert.equal(saved[0].thumbnailUrl, saved[0].url);
  assert.equal(saved[0].downloadUrl, saved[0].url);
  assert.equal(saved[0].downloadName, 'image.png');
  assert.equal(saved[0].size, PIXEL.length);
  assert.deepEqual([live[0].attachmentIndex, saved[0].attachmentIndex], [0, 0]);
  // A target outside the Studio routes is never adopted.
  const foreign = collectMediaItems(
    [{ id: 'm3', attachments: [{ type: 'image', mimeType: 'image/png', url: 'https://evil.test/a.png' }] }],
    { marked },
  );
  assert.equal(foreign[0].url, null);
});

test('a media page is the same page, a hundred times lighter', async (t) => {
  const { port } = await fixture(t);
  const full = await http(port, `/api/history?id=${SESSION}&limit=80`);
  const media = await http(port, mediaHistoryPageUrl(SESSION, null, 80));
  assert.equal(full.status, 200);
  assert.equal(media.status, 200);
  assert.equal(MEDIA_PAGE_SIZE, 200);
  // Same messages, same pagination metadata, same session fields.
  assert.deepEqual(
    media.json.messages.map((m) => m.id),
    full.json.messages.map((m) => m.id),
  );
  assert.deepEqual(media.json.historyPage, full.json.historyPage);
  assert.equal(media.json.title, full.json.title);
  // The bytes stay on the server.
  assert.equal(JSON.stringify(full.json).includes(PIXEL_PNG_BASE64), true);
  assert.equal(JSON.stringify(media.json).includes(PIXEL_PNG_BASE64), false);
  assert.equal(media.body.length < full.body.length, true);
  const [picture] = media.json.messages.find((m) => m.id === 'user-image').attachments;
  assert.equal(picture.url, `/api/session-attachments/image?id=${SESSION}&message=user-image&index=0`);
  // Paging keeps working with the lean shape.
  const newest = await http(port, mediaHistoryPageUrl(SESSION, null, 1));
  assert.equal(newest.json.messages.length, 1);
  assert.equal(newest.json.historyPage.hasBefore, true);
  const older = await http(port, mediaHistoryPageUrl(SESSION, newest.json.historyPage.beforeCursor, 2));
  assert.deepEqual(
    older.json.messages.map((m) => m.id),
    ['user-image', 'user-files'],
  );
});

test('an inline image of a saved conversation streams by message and slot', async (t) => {
  const { port } = await fixture(t);
  const url = `/api/session-attachments/image?id=${SESSION}&message=user-image&index=0`;
  const answer = await http(port, url);
  assert.equal(answer.status, 200);
  assert.equal(answer.headers['content-type'], 'image/png');
  assert.equal(answer.headers['x-content-type-options'], 'nosniff');
  assert.equal(answer.headers['cache-control'], 'no-store');
  assert.equal(answer.headers['content-length'], String(PIXEL.length));
  assert.deepEqual(answer.body, PIXEL);
  const head = await http(port, url, { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(head.body.length, 0);
  // Nothing else is reachable: unknown message, unknown slot, wrong kind.
  for (const query of [
    `id=${SESSION}&message=user-image&index=1`,
    `id=${SESSION}&message=user-files&index=0`,
    `id=${SESSION}&message=answer&index=0`,
    `id=${SESSION}&message=absent&index=0`,
    `id=${SESSION}&message=user-image&index=-1`,
    `id=${SESSION}&message=user-image&index=x`,
    `id=${SESSION}&message=user-image`,
  ])
    assert.equal((await http(port, `/api/session-attachments/image?${query}`)).status, 404, query);
  assert.equal((await http(port, '/api/session-attachments/image?id=absent&message=m&index=0')).status, 404);
});

test('an uploaded picture streams in place, other uploads stay downloads', async (t) => {
  const { port, picture, archive } = await fixture(t);
  const image = await http(port, `/api/files/${picture.id}`);
  assert.equal(image.status, 200);
  // A picture or a video attached to a message is displayed, not downloaded.
  assert.equal(image.headers['content-type'], 'image/png');
  assert.equal(image.headers['accept-ranges'], 'bytes');
  assert.equal(image.headers['x-content-type-options'], 'nosniff');
  assert.match(image.headers['content-disposition'], /^inline; /);
  assert.match(image.headers['content-disposition'], /capture%20jointe\.png/);
  assert.deepEqual(image.body, PIXEL);
  // Seekable, which is what a video thumbnail and the viewer need.
  const range = await http(port, `/api/files/${picture.id}`, { headers: { Range: 'bytes=0-3' } });
  assert.equal(range.status, 206);
  assert.equal(range.headers['content-range'], `bytes 0-3/${PIXEL.length}`);
  assert.deepEqual(range.body, PIXEL.subarray(0, 4));
  const head = await http(port, `/api/files/${picture.id}`, { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(head.headers['content-length'], String(PIXEL.length));
  assert.equal(head.body.length, 0);
  // An explicit download, and any other format, keep the download answer.
  const forced = await http(port, `/api/files/${picture.id}?download=1`);
  assert.equal(forced.headers['content-type'], 'application/octet-stream');
  assert.match(forced.headers['content-disposition'], /^attachment; /);
  assert.deepEqual(forced.body, PIXEL);
  const binary = await http(port, `/api/files/${archive.id}`);
  assert.equal(binary.status, 200);
  assert.equal(binary.headers['content-type'], 'application/octet-stream');
  assert.match(binary.headers['content-disposition'], /^attachment; /);
  assert.equal(binary.body.toString(), 'ARCHIVE-BYTES');
  // An unknown or malformed id stays a plain 404.
  assert.equal((await http(port, '/api/files/00000000-0000-4000-8000-000000000000')).status, 404);
  assert.equal((await http(port, '/api/files/not-a-uuid')).status, 404);
});

test('findMediaImage refuses anything but a declared inline picture', () => {
  const history = {
    messages: [
      {
        id: 'm1',
        attachments: [
          { type: 'image', mimeType: 'image/png', data: PIXEL_PNG_BASE64 },
          { type: 'image', mimeType: 'image/svg+xml', data: 'PHN2Zy8+' },
          { type: 'image', mimeType: 'image/png' },
          { type: 'file', id: 'x', name: 'a.png' },
        ],
      },
    ],
  };
  assert.deepEqual(findMediaImage(history, { messageId: 'm1', index: '0' }), {
    type: 'image/png',
    data: PIXEL,
  });
  // An active format is never served, whatever the message declares.
  for (const index of [1, 2, 3, 4, '1e1', 4000, -1, null])
    assert.equal(findMediaImage(history, { messageId: 'm1', index }), null, String(index));
  assert.equal(findMediaImage(history, { messageId: 'absent', index: 0 }), null);
  assert.equal(findMediaImage(null, { messageId: 'm1', index: 0 }), null);
});
