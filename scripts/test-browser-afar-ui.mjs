// A page of the browser on another device, from the interface of the PC to a real connection. The
// device here is only the contract; its own interface has its tests. Windows is played by Chromium.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { hashAccessCode } from '../lib/lan.mjs';
import { CODE, createAfarSandbox } from './browser-afar-sandbox.mjs';

const sandbox = await createAfarSandbox();
const { pc, native, site } = sandbox;
const SID = 'demo-1-0';
let checks = 0;
const ok = (message) => console.log(`ok ${++checks} - ${message}`);
const until = async (what, look, ms = 15000) => {
  for (const end = Date.now() + ms; ; await new Promise((r) => setTimeout(r, 100))) {
    const value = await look();
    if (value) return value;
    if (Date.now() > end) throw new Error(`Never: ${what}`);
  }
};

/** The least a device does. */
function contract() {
  window.afar = {
    says: [],
    async open(sessionId, viewer, w, h) {
      this.pc?.close();
      Object.assign(this, { sessionId, says: [], left: [], count: 0, closed: false });
      const { ticket, offer } = await this.post('afar-open', { viewer, w, h, dpr: 1 });
      this.ticket = ticket;
      const link = (this.pc = new RTCPeerConnection());
      this.video ||= document.body.appendChild(Object.assign(document.createElement('video'), { muted: true }));
      link.ontrack = ({ streams }) => {
        this.video.srcObject = streams[0];
        this.video.play().catch(() => {});
      };
      link.ondatachannel = ({ channel }) => {
        channel.onclose = () => (this.closed = true);
        if (channel.label === 'say') return (channel.onmessage = ({ data }) => this.says.push(JSON.parse(data)));
        this.input = channel;
        channel.onmessage = ({ data }) => (this.left = this.left.filter(([n]) => n > JSON.parse(data).done));
      };
      await link.setRemoteDescription({ type: 'offer', sdp: offer });
      await link.setLocalDescription();
      while (link.iceGatheringState !== 'complete') await new Promise((r) => setTimeout(r, 20));
      await this.post('afar-answer', { ticket, answer: link.localDescription.sdp });
      this.turn ||= setInterval(() => this.left.length && this.input?.readyState === 'open' && this.input.send(JSON.stringify(this.left)), 25);
    },
    async post(route, body) {
      const headers = { 'content-type': 'application/json' };
      const response = await fetch(`/api/browser/${route}`, { method: 'POST', headers, body: JSON.stringify({ sessionId: this.sessionId, ...body }) });
      if (!response.ok) throw new Error(String(response.status));
      return response.json();
    },
    do(...events) {
      for (const event of events) this.left.push([++this.count, event]);
    },
    tap(x, y) {
      const t = performance.now();
      this.do({ f: 0, k: 'down', x, y, t }, { f: 0, k: 'up', x, y, t: t + 40 });
    },
    pixel(x, y) {
      const view = Object.assign(document.createElement('canvas'), { width: this.video.videoWidth, height: this.video.videoHeight }).getContext('2d');
      view.drawImage(this.video, 0, 0);
      return [...view.getImageData(x, y, 1, 1).data];
    },
  };
}
async function device() {
  const context = await sandbox.browser.newContext({ viewport: { width: 900, height: 1200 }, hasTouch: true });
  const page = await context.newPage();
  await page.goto(sandbox.device);
  await page.fill('#code', CODE);
  await page.click('button[type=submit]');
  await page.locator('.session-row').first().waitFor({ state: 'attached' });
  await page.evaluate(contract);
  // As the interface of a device does: it is told of the page by this stream.
  await page.evaluate(() => (window.stream = new EventSource('/api/browser/live-stream')));
  const viewer = randomBytes(16).toString('hex');
  return {
    page,
    viewer,
    open: (w = 800, h = 900) => page.evaluate(([sid, id, a, b]) => afar.open(sid, id, a, b), [SID, viewer, w, h]),
    run: (name, ...args) => page.evaluate(([name, args]) => afar[name](...args), [name, args]),
    get: (name) => page.evaluate((name) => afar[name], name),
    said: (key) => until(`said ${key}`, () => page.evaluate((key) => afar.says.findLast((said) => key in said), key)),
  };
}
const inside = (what, arg) => native.page(SID).evaluate(what, arg);
const place = (id) => inside((id) => { const r = document.getElementById(id).getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; }, id);

try {
  const tablet = await device();
  // A conversation whose browser was never shown on this PC.
  await tablet.open();
  await tablet.run('post', 'navigate', { url: `${site}/` });
  assert.deepEqual((await tablet.said('size')).size, [800, 900]);
  assert.deepEqual(await inside(() => [innerWidth, innerHeight]), [800, 900]);
  await until('the page on the device', async () => JSON.stringify(await tablet.run('pixel', 3, 3)) !== '[0,0,0,255]' && (await tablet.run('pixel', 3, 3))[0] > 230);
  ok('a page never shown on this PC is drawn on the device, at its size');

  const [x, y] = await place('name');
  await tablet.run('tap', x, y);
  assert.deepEqual(await tablet.said('refused'), { refused: 'agent' });
  assert.equal(await inside(() => document.activeElement.id), '');
  await tablet.run('post', 'control', { control: 'user' });
  await tablet.run('tap', x, y);
  assert.equal((await until('the field', async () => (await tablet.said('field')).field)).type, 'text');
  await tablet.run('do', { text: 'Noël à' }, { key: 'Backspace', times: 2 }, { text: ' !' });
  await until('the text', () => inside(() => document.getElementById('name').value === 'Noël !'));
  ok('its gestures are refused while the agent has the page, then given like those of this PC');

  await tablet.run('tap', ...(await place('secret')));
  await until('the password field', async () => (await tablet.said('field')).field?.type === 'password');
  await tablet.run('do', { text: 'motdepasse' });
  await until('its length', async () => (await tablet.said('field')).field?.before === '•'.repeat(10));
  assert.ok(!JSON.stringify(await tablet.get('says')).includes('motdepasse'));
  ok('a password never comes back');

  // The page cheats: the questions asked for the device do not go through what it changed.
  await inside(() => {
    Document.prototype.elementFromPoint = () => document.getElementById('secret');
    Element.prototype.closest = () => null;
    HTMLSelectElement.prototype.dispatchEvent = () => { throw new Error('cheat'); };
  });
  await tablet.run('tap', ...(await place('size')));
  const { field } = await until('the list', async () => { const said = await tablet.said('field'); return said.field?.type === 'select' && said; });
  assert.deepEqual(field.options.map((o) => [o.label, o.disabled, o.group]), [['Petit', false, undefined], ['Moyen', false, 'Autres'], ['Grand', true, 'Autres']]);
  await tablet.run('do', { value: 1 });
  await until('the choice', () => inside(() => document.getElementById('size').value === 'm'));
  ok('a list is chosen on the device, whatever the page does');

  // The panel of this PC, opened meanwhile, says where the page is and takes it back on request.
  await pc.locator(`.session-row[data-session-id="${SID}"] .session-select`).click();
  await pc.locator('[data-dock-tab="browser"] .dock-tab-label').first().click();
  const lent = pc.locator('.browser-panel').getByText('Affiché sur un autre appareil');
  await lent.waitFor();
  await pc.locator('.browser-panel [data-action="showHere"]').click();
  assert.deepEqual(await tablet.said('end'), { end: 'pc' });
  await lent.waitFor({ state: 'hidden' });
  await until('the size of this PC', () => inside(() => innerWidth !== 800));
  await until('the connection closed', () => tablet.get('closed'));
  ok('this PC takes its page back, at its own size');

  await tablet.open();
  await lent.waitFor();
  const phone = await device();
  await phone.open(400, 700);
  assert.deepEqual(await tablet.said('end'), { end: 'taken' });
  await until('the size of the phone', () => inside(() => innerWidth === 400));
  assert.equal(await tablet.page.evaluate(() => afar.post('afar-close', { ticket: afar.ticket }).catch((e) => e.message)), '409');
  await phone.run('post', 'afar-close', { ticket: await phone.get('ticket') });
  await lent.waitFor({ state: 'hidden' });
  ok('one device at a time, and the page comes back to this PC after the last one');

  // The tablet begins, slower to get ready than the phone that takes its place.
  await pc.evaluate(() => {
    const { prototype } = RTCPeerConnection, real = prototype.setLocalDescription;
    prototype.setLocalDescription = async function (...args) {
      prototype.setLocalDescription = real;
      await real.apply(this, args);
      await new Promise((done) => setTimeout(done, 1500));
    };
  });
  const late = tablet.open().then(() => 'open', (error) => error.message);
  await tablet.page.waitForTimeout(300);
  await phone.open(400, 700);
  assert.match(await late, /409/);
  await phone.said('size');
  const salt = randomBytes(16).toString('hex');
  sandbox.gateway.setAccessCode({ salt, codeHash: hashAccessCode('00000000', salt) });
  await until('the images to stop with the access', () => phone.get('closed'), 8000);
  await until('the size of this PC again', () => inside(() => innerWidth !== 400));
  ok('a new access code also ends the images, which do not go through the gateway, even after two devices at once');
} finally {
  await sandbox.close();
}
console.log(`${checks} checks passed.`);
process.exit(0);
