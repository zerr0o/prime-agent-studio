import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRustImages } from '../lib/rust-images.mjs';
import { getImageDimensions } from '../runtime/computer-use-image-safety.mjs';
import { png } from '../scripts/fixtures/png.mjs';

// Any Python with Pillow. The one of the engine, in the native tests.
const python = [process.env.PRIME_AGENT_KERNEL_PYTHON].find((path) => path && existsSync(path));
const picture = (width, height) => ({
  type: 'image',
  mimeType: 'image/png',
  data: png({ width, height }, Buffer.alloc(width * height, 90)).toString('base64'),
});
const small = picture(640, 480);
const large = picture(2560, 1440);
const entry = (id, parentId, ...content) =>
  JSON.stringify({ type: 'message', id, parentId, message: { role: 'user', content } });

async function conversation(t, lines) {
  const folder = await mkdtemp(join(tmpdir(), 'prime-studio-rust-images-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const file = join(folder, 'une.jsonl');
  await writeFile(file, lines.join('\n') + '\n');
  return { folder, file, text: await readFile(file, 'utf8') };
}
const many = (count, last = large) => [
  '{"type":"session","version":3,"id":"une"}',
  ...Array.from({ length: count }, (_, index) => entry(`e${index}`, null, { type: 'text', text: 'vois' }, small)),
  entry('fin', null, last, { type: 'text', text: 'accentué : é' }),
];

test('without Python, or when nothing is too large, images go as they are', async () => {
  const none = createRustImages({ python: async () => assert.fail('not needed') });
  const list = [small, picture(2000, 2000)];
  assert.equal(await none.fit(list), list);
  const broken = createRustImages({
    python: async () => {
      throw new Error('hors ligne');
    },
  });
  assert.deepEqual(await broken.fit([small, large]), [small, large]);
});

test('large images are reduced to 2000 pixels, the others are not touched', { skip: !python }, async () => {
  const { fit } = createRustImages({ python: async () => python });
  const [first, second, third] = await fit([small, large, picture(1000, 4000)]);
  assert.equal(first, small);
  assert.equal(second.type, 'image');
  const size = (image) => {
    const { width, height } = getImageDimensions(image);
    return [width, height];
  };
  assert.deepEqual(size(second), [2000, 1125]);
  assert.deepEqual(size(third), [500, 2000]);
});

test('an older conversation: only what Claude would refuse is reduced, the original stays', { skip: !python }, async (t) => {
  const { fitSession } = createRustImages({ python: async () => python });
  const risky = await conversation(t, many(20));
  assert.equal(await fitSession(risky.file, 'openai/gpt-6-sol'), false);
  assert.equal(await readFile(risky.file, 'utf8'), risky.text);

  assert.equal(await fitSession(risky.file, 'anthropic/claude-opus-5-6'), true);
  const [before, after] = [risky.text, await readFile(risky.file, 'utf8')].map((text) => text.split('\n'));
  assert.equal(after.length, before.length);
  assert.deepEqual(after.slice(0, -2), before.slice(0, -2));
  const { message } = JSON.parse(after.at(-2));
  assert.equal(getImageDimensions(message.content[0]).width, 2000);
  assert.equal(message.content[1].text, 'accentué : é');
  assert.equal(await readFile(`${risky.file}.images-originales`, 'utf8'), risky.text);
  assert.equal((await readdir(risky.folder)).length, 2);
  assert.equal(await fitSession(risky.file, 'anthropic/claude-opus-5-6'), false);

  // Few images, or none too large: accepted as they are.
  for (const lines of [many(5), many(40, small)]) {
    const fine = await conversation(t, lines);
    assert.equal(await fitSession(fine.file, 'anthropic/claude-opus-5-6'), false);
    assert.equal(await readFile(fine.file, 'utf8'), fine.text);
  }
  const huge = await conversation(t, many(0, picture(9000, 300)));
  assert.equal(await fitSession(huge.file, 'anthropic/claude-opus-5-6'), true);
});
