import { spawn } from 'node:child_process';
import { createReadStream, createWriteStream } from 'node:fs';
import { copyFile, rename, rm, stat } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { getImageDimensions } from '../runtime/computer-use-image-safety.mjs';

// The Rust engine sends every image as it is. Some providers refuse the large ones, Claude above
// 2000 pixels once a conversation has more than 20 of them: the conversation is then stuck.
// Studio reduces them first, with the Pillow of the engine's Python.
const SIDE = 2000;
const DATA = 4.5 * 1024 * 1024;
const REFUSED_SIDE = 8000;
const MANY = 20;
const TIMEOUT = 60 * 1000;

const PYTHON = `
import base64, io, json, sys
from PIL import Image, ImageOps

def reduce(item):
    image = ImageOps.exif_transpose(Image.open(io.BytesIO(base64.b64decode(item["data"]))))
    clear = image.mode in ("RGBA", "LA", "PA") or "transparency" in image.info
    image = image.convert("RGBA" if clear else "RGB")
    side = ${SIDE}
    while True:
        small = image.copy()
        small.thumbnail((side, side), Image.Resampling.LANCZOS)
        best = None
        for kind, options in (("PNG", {"optimize": True}), ("JPEG", {"quality": 88, "optimize": True})):
            if kind == "JPEG" and clear:
                page = Image.new("RGB", small.size, "white")
                page.paste(small, mask=small.getchannel("A"))
                small = page
            out = io.BytesIO()
            small.save(out, kind, **options)
            text = base64.b64encode(out.getvalue()).decode("ascii")
            # Text stays sharper in PNG: JPEG only when it saves a lot.
            if best is None or len(text) * 2 < len(best[1]):
                best = (f"image/{kind.lower()}", text)
        if len(best[1]) <= ${DATA} or side < 500:
            return {"mimeType": best[0], "data": best[1]}
        side = side * 3 // 4

json.dump([reduce(item) for item in json.load(sys.stdin)], sys.stdout)
`;

const sideOf = (image) => {
  const size = getImageDimensions(image);
  return size ? Math.max(size.width, size.height) : 0;
};
const tooLarge = (image) => sideOf(image) > SIDE || image.data.length > DATA;

/** `python()`: the path of a Python that has Pillow. */
export function createRustImages({ python }) {
  // Conversations already looked at since Studio started.
  const seen = new Set();

  async function reduce(images) {
    const child = spawn(await python(), ['-I', '-c', PYTHON], {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'ignore'],
      timeout: TIMEOUT,
    });
    child.stdin.on('error', () => {});
    child.stdin.end(JSON.stringify(images.map(({ data }) => ({ data }))));
    let text = '';
    for await (const chunk of child.stdout.setEncoding('utf8')) text += chunk;
    const reduced = JSON.parse(text);
    return images.map((image, index) => ({ ...image, ...reduced[index] }));
  }

  /** The images of a message. One that cannot be reduced goes as it is. */
  async function fit(images) {
    const large = images.filter(tooLarge);
    if (!large.length) return images;
    const reduced = await reduce(large).catch(() => large);
    return images.map((image) => reduced[large.indexOf(image)] || image);
  }

  /** The image blocks of an entry, wherever they are in it. */
  function blocksOf(entry) {
    const content = entry?.message?.content ?? entry?.content;
    return Array.isArray(content)
      ? content.filter((part) => part?.type === 'image' && typeof part.data === 'string')
      : [];
  }
  const entries = (file) => createInterface({ input: createReadStream(file, 'utf8'), crlfDelay: Infinity });

  /**
   * A conversation from an engine that reduced the images of each request by itself. Its file
   * keeps the originals: those that Claude would refuse are reduced in it, once. The original
   * file stays next to it, under another name.
   */
  async function fitSession(file, model = '') {
    if (seen.has(file) || !/claude/i.test(model)) return false;
    let count = 0;
    let largest = 0;
    for await (const line of entries(file)) {
      if (!line.includes('"type":"image"')) continue;
      for (const image of blocksOf(JSON.parse(line))) {
        count++;
        largest = Math.max(largest, sideOf(image));
      }
    }
    seen.add(file);
    if (largest <= REFUSED_SIDE && !(count > MANY && largest > SIDE)) return false;

    const { size, mtimeMs } = await stat(file);
    const temporary = `${file}.${randomUUID()}.tmp`;
    try {
      const output = createWriteStream(temporary, { mode: 0o600 });
      for await (const line of entries(file)) {
        let text = line;
        if (line.includes('"type":"image"')) {
          const entry = JSON.parse(line);
          const large = blocksOf(entry).filter(tooLarge);
          if (large.length) {
            (await reduce(large)).forEach((image, index) => Object.assign(large[index], image));
            text = JSON.stringify(entry);
          }
        }
        if (!output.write(text + '\n')) await once(output, 'drain');
      }
      output.end();
      await once(output, 'close');
      const now = await stat(file);
      if (now.size !== size || now.mtimeMs !== mtimeMs) return false; // In use elsewhere.
      await copyFile(file, `${file}.images-originales`);
      await rename(temporary, file);
      return true;
    } finally {
      await rm(temporary, { force: true });
    }
  }

  return { fit, fitSession };
}
