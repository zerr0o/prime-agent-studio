// The browser of an installed Studio, used as a device does, from the machine of the server: scripts/test-server-install.sh.
//   node scripts/test-server-browser.mjs http://127.0.0.1:3088 http://localhost:8000 new
// The page is scripts/fixtures/server-page.html. Last word: "back" when it was already opened, or else "new".
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';

const [studio, site, known] = process.argv.slice(2);
const sessionId = `_free-${randomBytes(16).toString('hex')}`;
const wait = (ms) => new Promise((done) => setTimeout(done, ms));
async function api(route, body) {
  for (let tries = 0; ; tries++) {
    const response = await fetch(`${studio}/api/browser/${route}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, ...body }),
    });
    if (response.ok) return response.json();
    // The browser starts: a device tries again.
    if (response.status !== 503 || tries > 60) throw new Error(`${route}: ${response.status} ${await response.text()}`);
    await wait(500);
  }
}
async function title(wanted) {
  let state = {};
  for (let i = 0; i < 100 && state.title !== wanted; i++, await wait(100)) state = await api('tab-select', { ticket, id: page });
  assert.equal(state.title, wanted);
}

const habits = { languages: 'fr-FR,fr', zone: 'Europe/Paris' };
const { ticket } = await api('afar-open', { viewer: randomBytes(16).toString('hex'), w: 800, h: 600, dpr: 2, ...habits });
const stream = await fetch(`${studio}/api/browser/afar-stream?${new URLSearchParams({ sessionId, ticket })}`);
assert.equal(stream.status, 200);
// Each part: its kind, its length, then what is said (0) or an image (1).
const heard = [];
const images = [];
const reading = (async () => {
  let kept = Buffer.alloc(0);
  for await (const data of stream.body) {
    kept = Buffer.concat([kept, data]);
    for (let end; kept.length >= 5 && kept.length >= (end = 5 + kept.readUInt32BE(1)); kept = kept.subarray(end))
      if (kept[0]) images.push(kept.subarray(5, end));
      else heard.push(JSON.parse(kept.subarray(5, end)));
  }
})().catch(() => {});
const { activeTab: page } = await api('tab-new', { ticket, url: site });
await title(`Europe/Paris fr-FR ${known}`);
for (let i = 0; i < 50 && !images.length; i++) await wait(100);
assert.ok(images.length, 'an image of the page');
const [{ link }] = heard;
const keys = [...'Ada'].flatMap((key) => ['down', 'up'].map((d) => ({ d, key, code: `Key${key.toUpperCase()}`, vk: key.toUpperCase().charCodeAt(0), text: d === 'down' ? key : '' })));
await api('afar-input', { ticket, link, images: images.length, events: keys.map((event, index) => [index + 1, event]) });
await title('Ada');
// The page stays open, as when a user leaves.
await api('afar-close', { ticket });
await reading;
console.log(`shown, ${known}`);
process.exit(0);
