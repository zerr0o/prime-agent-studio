import test from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { mkdtemp, mkdir, writeFile, truncate, rm, realpath, symlink, open } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createApp } from '../server.mjs';
import { createProjectFiles, parseByteRange, mediaTypeFor } from '../lib/project-files.mjs';

const PIXEL_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const HUGE = 52 * 1024 * 1024;

// Binary-safe request helper: media responses are not text.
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

async function tempProject(t) {
  const root = await mkdtemp(join(tmpdir(), 'prime-media-preview-'));
  const project = join(root, 'project');
  const outside = join(root, 'outside');
  await mkdir(project, { recursive: true });
  await mkdir(outside, { recursive: true });
  t.after(async () => {
    assert.equal(dirname(resolve(root)), resolve(tmpdir()));
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  return { root, project, outside };
}

const filesOf = (project, protectedRoots = []) =>
  createProjectFiles({ store: { findProject: async () => ({ cwd: project }) }, protectedRoots });

// A heavy file without writing its bytes: logical size only, so the test
// stays fast while exercising the >50 MiB path.
async function hugeFile(path, { head = 'HEAD', tail = 'TAIL' } = {}) {
  await writeFile(path, head);
  await truncate(path, HUGE);
  const handle = await open(path, 'r+');
  try {
    await handle.write(Buffer.from(tail), 0, tail.length, HUGE - tail.length);
  } finally {
    await handle.close();
  }
}

test('byte ranges follow HTTP: single range, suffix, clamp, ignore and 416', async () => {
  assert.deepEqual(parseByteRange(undefined, 100), { full: true });
  assert.deepEqual(parseByteRange('', 100), { full: true });
  assert.deepEqual(parseByteRange('bytes=0-9', 100), { start: 0, end: 9, length: 10, partial: true });
  assert.deepEqual(parseByteRange('bytes=90-', 100), { start: 90, end: 99, length: 10, partial: true });
  assert.deepEqual(parseByteRange('bytes=-10', 100), { start: 90, end: 99, length: 10, partial: true });
  // An end past the file is clamped, as HTTP requires.
  assert.deepEqual(parseByteRange('bytes=95-500', 100), { start: 95, end: 99, length: 5, partial: true });
  assert.deepEqual(parseByteRange('bytes=-500', 100), { start: 0, end: 99, length: 100, partial: true });
  // Unsatisfiable: past the end, zero suffix, reversed, empty file.
  for (const header of ['bytes=100-', 'bytes=100-200', 'bytes=-0', 'bytes=5-1'])
    assert.deepEqual(parseByteRange(header, 100), { unsatisfiable: true }, header);
  assert.deepEqual(parseByteRange('bytes=0-0', 0), { unsatisfiable: true });
  // Anything else is ignored and answered whole, never guessed.
  for (const header of [
    'bytes=0-1, 5-6',
    'items=0-1',
    'bytes=abc',
    'bytes=-',
    'bytes=0-1;x',
    'bytes=1234567890123456-',
    {},
    null,
  ])
    assert.deepEqual(parseByteRange(header, 100), { full: true }, String(header));
});

test('inline stream types stay a passive allowlist', async () => {
  assert.deepEqual(mediaTypeFor('clip.mp4'), { mime: 'video/mp4', kind: 'video' });
  assert.deepEqual(mediaTypeFor('TAKE.MOV'), { mime: 'video/quicktime', kind: 'video' });
  assert.deepEqual(mediaTypeFor('a/b/song.flac'), { mime: 'audio/flac', kind: 'audio' });
  assert.deepEqual(mediaTypeFor('book.pdf'), { mime: 'application/pdf', kind: 'pdf' });
  assert.deepEqual(mediaTypeFor('shot.png'), { mime: 'image/png', kind: 'image' });
  // Active or sniffable formats are never inline-streamed.
  for (const name of ['page.html', 'icon.svg', 'data.xml', 'app.js', 'notes.txt', 'tool.exe', 'noext'])
    assert.equal(mediaTypeFor(name), null, name);
});

test('preview describes heavy media without reading it and bounds large text', async (t) => {
  const { project } = await tempProject(t);
  const files = filesOf(project);
  await mkdir(join(project, 'media'), { recursive: true });
  await hugeFile(join(project, 'media', 'clip.mp4'));
  await hugeFile(join(project, 'media', 'book.pdf'));
  await hugeFile(join(project, 'media', 'photo.png'));
  await writeFile(join(project, 'media', 'pixel.png'), Buffer.from(PIXEL_PNG_BASE64, 'base64'));
  await writeFile(join(project, 'media', 'tool.exe'), Buffer.from([0x4d, 0x5a, 0x00, 0xff]));
  await writeFile(join(project, 'media', 'huge.log'), 'e'.repeat(700 * 1024));
  await writeFile(join(project, 'media', 'small.txt'), 'hello\n');

  const video = await files.preview(project, 'media/clip.mp4');
  assert.equal(video.type, 'media');
  assert.equal(video.size, HUGE);
  assert.deepEqual(video.media, {
    kind: 'video',
    mime: 'video/mp4',
    url: `/api/project-files/media?cwd=${encodeURIComponent(project)}&path=media%2Fclip.mp4`,
  });
  assert.equal(video.download.name, 'clip.mp4');
  assert.match(video.download.url, /^\/api\/project-files\/download\?cwd=/);
  assert.equal(video.text, undefined);
  assert.equal(video.image, undefined);

  assert.equal((await files.preview(project, 'media/book.pdf')).type, 'pdf');
  assert.equal((await files.preview(project, 'media/book.pdf')).media.mime, 'application/pdf');

  // An image past the inline data limit keeps a stream URL and no data URL.
  const photo = await files.preview(project, 'media/photo.png');
  assert.equal(photo.type, 'image');
  assert.equal(photo.image, undefined);
  assert.equal(photo.media.kind, 'image');

  // Small images keep the inline data URL the viewer already displays.
  const pixel = await files.preview(project, 'media/pixel.png');
  assert.equal(pixel.type, 'image');
  assert.match(pixel.image, /^data:image\/png;base64,/);
  assert.equal(pixel.media.url.includes('pixel.png'), true);

  // Other formats keep their message and gain a download link.
  const binary = await files.preview(project, 'media/tool.exe');
  assert.equal(binary.type, 'binary');
  assert.equal(binary.media, undefined);
  assert.equal(binary.download.name, 'tool.exe');

  // Large text is bounded, never the whole file.
  const log = await files.preview(project, 'media/huge.log');
  assert.equal(log.type, 'text');
  assert.equal(log.truncated, true);
  assert.equal(log.text.length, 512 * 1024);
  assert.equal(log.previewBytes, 512 * 1024);
  const small = await files.preview(project, 'media/small.txt');
  assert.equal(small.type, 'text');
  assert.equal(small.truncated, undefined);
  assert.equal(small.text, 'hello\n');
});

test('a cut multi-byte character does not turn a text preview into binary', async (t) => {
  const { project } = await tempProject(t);
  const files = filesOf(project);
  // The 512 KiB boundary falls inside the last two-byte character.
  const padding = 'a'.repeat(512 * 1024 - 1);
  await writeFile(join(project, 'accents.txt'), padding + 'é' + 'b'.repeat(100), 'utf8');
  const preview = await files.preview(project, 'accents.txt');
  assert.equal(preview.type, 'text');
  assert.equal(preview.truncated, true);
  assert.equal(preview.text, padding);
});

test('project media streams with Range, HEAD and 416 without a size cap', async (t) => {
  const { project, root } = await tempProject(t);
  await hugeFile(join(project, 'clip.mp4'));
  await writeFile(join(project, 'notes.txt'), 'plain text\n');
  await writeFile(join(project, 'empty.mp4'), '');
  const app = createApp({
    agentHome: join(root, 'agent'),
    sessionDir: join(root, 'sessions'),
    dataDir: join(root, 'data'),
    initialCwd: project,
    runtime: fakeRuntime(),
  });
  await mkdir(join(root, 'sessions'), { recursive: true });
  await new Promise((done) => app.server.listen(0, '127.0.0.1', done));
  t.after(() => app.close());
  const port = app.server.address().port;
  const query = (path) => new URLSearchParams({ cwd: project, path }).toString();
  const media = (path, options) => http(port, `/api/project-files/media?${query(path)}`, options);

  const head = await media('clip.mp4', { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(head.headers['content-length'], String(HUGE));
  assert.equal(head.headers['accept-ranges'], 'bytes');
  assert.equal(head.headers['content-type'], 'video/mp4');
  assert.equal(head.headers['x-content-type-options'], 'nosniff');
  assert.equal(head.headers['cache-control'], 'no-store');
  assert.match(head.headers['content-disposition'], /^inline; filename="file"/);
  assert.match(head.headers['last-modified'], /GMT$/);
  // Framing is opened to this origin only, for the PDF viewer.
  assert.equal(head.headers['x-frame-options'], 'SAMEORIGIN');
  assert.equal(head.headers['content-security-policy'], "frame-ancestors 'self'");
  assert.equal(head.body.length, 0);

  const first = await media('clip.mp4', { headers: { Range: 'bytes=0-3' } });
  assert.equal(first.status, 206);
  assert.equal(first.headers['content-range'], `bytes 0-3/${HUGE}`);
  assert.equal(first.body.toString(), 'HEAD');
  // Seeking past 50 MiB works: the old in-memory cap is gone.
  const last = await media('clip.mp4', { headers: { Range: `bytes=-4` } });
  assert.equal(last.status, 206);
  assert.equal(last.headers['content-range'], `bytes ${HUGE - 4}-${HUGE - 1}/${HUGE}`);
  assert.equal(last.body.toString(), 'TAIL');

  // A conditional range is honoured only for the exact served date, so a file
  // changed between two seeks answers with the whole file, never mixed bytes.
  const fresh = await media('clip.mp4', {
    method: 'HEAD',
    headers: { Range: 'bytes=0-3', 'If-Range': head.headers['last-modified'] },
  });
  assert.equal(fresh.status, 206);
  assert.equal(fresh.headers['content-range'], `bytes 0-3/${HUGE}`);
  const staleRange = await media('clip.mp4', {
    method: 'HEAD',
    headers: { Range: 'bytes=0-3', 'If-Range': 'Tue, 01 Jan 2030 00:00:00 GMT' },
  });
  assert.equal(staleRange.status, 200);
  assert.equal(staleRange.headers['content-length'], String(HUGE));
  assert.equal(staleRange.headers['content-range'], undefined);
  const taggedRange = await media('clip.mp4', {
    method: 'HEAD',
    headers: { Range: 'bytes=0-3', 'If-Range': '"an-etag-we-never-serve"' },
  });
  assert.equal(taggedRange.status, 200);

  const unsatisfiable = await media('clip.mp4', { headers: { Range: `bytes=${HUGE}-${HUGE + 10}` } });
  assert.equal(unsatisfiable.status, 416);
  assert.equal(unsatisfiable.headers['content-range'], `bytes */${HUGE}`);
  assert.equal(unsatisfiable.body.length, 0);
  // An invalid range is ignored, not guessed: here the empty file answers 416.
  const ignored = await media('clip.mp4', { headers: { Range: 'bytes=weird' }, method: 'HEAD' });
  assert.equal(ignored.status, 200);
  assert.equal(ignored.headers['content-length'], String(HUGE));
  const emptyFile = await media('empty.mp4');
  assert.equal(emptyFile.status, 200);
  assert.equal(emptyFile.headers['content-length'], '0');
  assert.equal((await media('empty.mp4', { headers: { Range: 'bytes=0-1' } })).status, 416);

  // Non-media formats never stream inline; they keep the download fallback.
  assert.equal((await media('notes.txt')).status, 415);
  const download = await http(port, `/api/project-files/download?${query('clip.mp4')}`, {
    headers: { Range: 'bytes=0-3' },
  });
  assert.equal(download.status, 206);
  assert.equal(download.body.toString(), 'HEAD');
  assert.equal(download.headers['content-type'], 'application/octet-stream');
  assert.match(download.headers['content-disposition'], /^attachment; filename="file"/);
  assert.equal(download.headers['x-frame-options'], 'DENY');
  const text = await http(port, `/api/project-files/download?${query('notes.txt')}`);
  assert.equal(text.status, 200);
  assert.equal(text.body.toString(), 'plain text\n');
});

test('the media route keeps every project path check', async (t) => {
  const { project, outside, root } = await tempProject(t);
  const dataDir = join(root, 'data');
  await mkdir(join(project, '.git'), { recursive: true });
  await mkdir(join(project, 'node_modules'), { recursive: true });
  await mkdir(dataDir, { recursive: true });
  await writeFile(join(project, '.git', 'secret.mp4'), 'x');
  await writeFile(join(project, 'node_modules', 'dep.mp4'), 'x');
  await writeFile(join(outside, 'private.mp4'), 'x');
  await writeFile(join(dataDir, 'studio.mp4'), 'x');
  await symlink(join(outside, 'private.mp4'), join(project, 'link.mp4')).catch(() => {});
  const files = createProjectFiles({
    store: { findProject: async () => ({ cwd: project }) },
    protectedRoots: [dataDir],
  });
  for (const [path, expected] of [
    ['.git/secret.mp4', 403],
    ['node_modules/dep.mp4', 403],
    ['../outside/private.mp4', 403],
    ['/etc/hosts', 400],
    ['missing.mp4', 404],
    // The project root is not a media file: refused before any read.
    ['', 415],
  ])
    await assert.rejects(files.stream(project, path), (error) => {
      assert.equal(error.status, expected, `${path} -> ${error.status}`);
      return true;
    });
  // A symlink out of the project is refused on the stream path too.
  await assert.rejects(files.stream(project, 'link.mp4'), (error) => {
    assert.ok([403, 404].includes(error.status));
    return true;
  });
  // Private Studio data stays unreachable even as an allowlisted media type.
  await assert.rejects(files.stream(project, '../data/studio.mp4'), (error) => {
    assert.ok([403, 404].includes(error.status));
    return true;
  });
  // An unknown type is never inline, but it stays downloadable.
  await writeFile(join(project, 'notes.txt'), 'x');
  await assert.rejects(files.stream(project, 'notes.txt'), { status: 415 });
  const fallback = await files.stream(project, 'notes.txt', { download: true });
  assert.equal(fallback.mime, 'application/octet-stream');
  assert.equal(fallback.name, 'notes.txt');
  await fallback.handle.close();
});

test('outside media needs the setting and refuses secrets, even for a download', async (t) => {
  const { project, outside, root } = await tempProject(t);
  const protectedDir = join(root, 'protected');
  await mkdir(protectedDir, { recursive: true });
  await mkdir(join(outside, '.ssh'), { recursive: true });
  await mkdir(join(outside, 'videos'), { recursive: true });
  await hugeFile(join(outside, 'videos', 'clip.mp4'));
  await writeFile(join(outside, 'videos', 'notes.txt'), 'outside text\n');
  await writeFile(join(outside, '.ssh', 'id_rsa.pem'), 'PRIVATE KEY');
  await writeFile(join(outside, 'secret.key'), 'PRIVATE KEY');
  await writeFile(join(outside, '.env'), 'TOKEN=redacted');
  await writeFile(join(outside, '.env.local'), 'TOKEN=redacted');
  await writeFile(join(outside, '.git-credentials'), 'redacted');
  const privateNames = ['credentials.json', 'auth.json', 'tokens.yaml', 'Login Data', 'Cookies', 'logins.json'];
  for (const name of privateNames) await writeFile(join(outside, name), 'redacted');
  await writeFile(join(protectedDir, 'engine.mp4'), 'x');
  const files = filesOf(project, [protectedDir]);
  const allow = { allowOutsideProject: true };
  const clip = join(outside, 'videos', 'clip.mp4');

  // The outside setting gates the stream exactly like the preview.
  for (const options of [undefined, {}, { allowOutsideProject: false }, { download: true }])
    await assert.rejects(files.externalStream(project, clip, '', options), { status: 403 });

  const stream = await files.externalStream(project, clip, '', allow);
  assert.equal(stream.size, HUGE);
  assert.equal(stream.mime, 'video/mp4');
  await stream.handle.close();
  const asDownload = await files.externalStream(project, join(outside, 'videos', 'notes.txt'), '', {
    ...allow,
    download: true,
  });
  assert.equal(asDownload.mime, 'application/octet-stream');
  await asDownload.handle.close();
  // Inline refuses a type it cannot serve passively.
  await assert.rejects(files.externalStream(project, join(outside, 'videos', 'notes.txt'), '', allow), {
    status: 415,
  });

  // Credentials and key material stay unreadable outside the project, on
  // every outside route: preview, inline stream and download alike.
  for (const secret of [
    join(outside, '.ssh', 'id_rsa.pem'),
    join(outside, 'secret.key'),
    join(outside, '.env'),
    join(outside, '.env.local'),
    join(outside, '.git-credentials'),
    ...privateNames.map((name) => join(outside, name)),
    join(protectedDir, 'engine.mp4'),
  ]) {
    await assert.rejects(files.externalPreview(project, secret, '', allow), { status: 403 });
    await assert.rejects(files.externalStream(project, secret, '', allow), { status: 403 });
    await assert.rejects(files.externalStream(project, secret, '', { ...allow, download: true }), {
      status: 403,
    });
  }

  // The outside preview payload points at the outside stream route.
  const preview = await files.externalPreview(project, clip, '', allow);
  assert.equal(preview.type, 'media');
  assert.equal(preview.external, true);
  assert.equal(preview.absolutePath, clip);
  assert.match(preview.media.url, /^\/api\/file-previews\/external\/media\?cwd=/);
  assert.match(preview.download.url, /&download=1$/);
});

test('another project is reachable only as an explicit document, never its secrets', async (t) => {
  const { root, project } = await tempProject(t);
  const other = join(root, 'other-project');
  await mkdir(join(other, 'media'), { recursive: true });
  await mkdir(join(other, 'config'), { recursive: true });
  await hugeFile(join(other, 'media', 'clip.mp4'));
  await writeFile(join(other, '.env'), 'TOKEN=redacted');
  await writeFile(join(other, 'config', 'app.pem'), 'PRIVATE KEY');
  await writeFile(join(other, 'config', 'id_ed25519'), 'PRIVATE KEY');
  await writeFile(join(project, 'inside.txt'), 'project file\n');
  const files = filesOf(project);
  const allow = { allowOutsideProject: true };
  const clip = join(other, 'media', 'clip.mp4');

  // Another project is outside this one: project routes never cross over.
  for (const path of ['../other-project/media/clip.mp4', '../other-project/.env'])
    for (const call of [() => files.preview(project, path), () => files.stream(project, path)])
      await assert.rejects(call, (error) => {
        assert.ok([400, 403, 404].includes(error.status), `${path} -> ${error.status}`);
        return true;
      });

  // The outside routes serve an explicit document of that project...
  const stream = await files.externalStream(project, clip, '', allow);
  assert.equal(stream.size, HUGE);
  await stream.handle.close();
  assert.equal(await files.externalFile(project, clip, '', allow), await realpath(clip));

  // ...but never its credentials, through any outside route.
  for (const secret of [
    join(other, '.env'),
    join(other, 'config', 'app.pem'),
    join(other, 'config', 'id_ed25519'),
  ])
    for (const call of [
      () => files.externalPreview(project, secret, '', allow),
      () => files.externalStream(project, secret, '', allow),
      () => files.externalStream(project, secret, '', { ...allow, download: true }),
      () => files.externalFile(project, secret, '', allow),
    ])
      await assert.rejects(call, { status: 403 });

  // The local open path keeps the same gate, folders and project paths out.
  for (const options of [undefined, {}, { allowOutsideProject: false }])
    await assert.rejects(files.externalFile(project, clip, '', options), { status: 403 });
  await assert.rejects(files.externalFile(project, join(other, 'media'), '', allow), { status: 400 });
  await assert.rejects(files.externalFile(project, join(project, 'inside.txt'), '', allow), { status: 400 });
  await assert.rejects(files.externalFile(project, 'clip.mp4', '', allow), { status: 400 });
  await assert.rejects(files.externalFile(project, join(other, 'media', 'missing.mp4'), '', allow), {
    status: 404,
  });
});

test('the outside media route re-checks the reference on every request', async (t) => {
  const { project, outside, root } = await tempProject(t);
  await hugeFile(join(outside, 'clip.mp4'));
  await writeFile(join(outside, 'secret.pem'), 'PRIVATE KEY');
  const app = createApp({
    agentHome: join(root, 'agent'),
    sessionDir: join(root, 'sessions'),
    dataDir: join(root, 'data'),
    initialCwd: project,
    runtime: fakeRuntime(),
  });
  await mkdir(join(root, 'sessions'), { recursive: true });
  await new Promise((done) => app.server.listen(0, '127.0.0.1', done));
  t.after(() => app.close());
  const port = app.server.address().port;
  const external = (reference, extra = '', options) =>
    http(
      port,
      `/api/file-previews/external/media?${new URLSearchParams({ cwd: project, reference })}${extra}`,
      options,
    );

  const head = await external(join(outside, 'clip.mp4'), '', { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(head.headers['content-length'], String(HUGE));
  assert.equal(head.headers['content-type'], 'video/mp4');
  const ranged = await external(join(outside, 'clip.mp4'), '', { headers: { Range: 'bytes=-4' } });
  assert.equal(ranged.status, 206);
  assert.equal(ranged.body.toString(), 'TAIL');
  const downloaded = await external(join(outside, 'clip.mp4'), '&download=1', {
    headers: { Range: 'bytes=0-3' },
  });
  assert.equal(downloaded.status, 206);
  assert.equal(downloaded.body.toString(), 'HEAD');
  assert.match(downloaded.headers['content-disposition'], /^attachment;/);
  // No enumeration, no secrets, no project path through the outside route.
  assert.equal((await external('clip.mp4')).status, 400);
  assert.equal((await external(join(outside, 'secret.pem'))).status, 403);
  assert.equal((await external(join(outside, 'missing.mp4'))).status, 404);
  assert.equal((await external(join(project, 'inside.mp4'))).status, 400);
});
