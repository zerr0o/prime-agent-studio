// Stands in for the Windows application and its interface: a drawn page, sent to a device with
// WebRTC, that answers to fingers and to text as the contract says. The rest is the real server.
import { randomBytes } from 'node:crypto';

const json = (res, status, body) => {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
};
const read = async (req) => {
  let text = '';
  for await (const chunk of req) text += chunk;
  return text ? JSON.parse(text) : {};
};

/** Runs in the page that sends. */
function sender() {
  const links = new Map();
  window.links = links;
  window.open_ = async (ticket, { w, h, dpr }, sound) => {
    const view = document.createElement('canvas');
    const pen = view.getContext('2d', { alpha: false });
    const it = { size: [w, h], dpr, scroll: 0, taps: [], fields: [], texts: { 1: '', 2: '', 3: '' }, caret: 0, field: null, list: 1, date: '2026-12-25', seen: [], done: 0, agent: false, open: true };
    const boxes = () => [
      { id: 1, type: 'text', rect: [20, 90, it.size[0] - 40, 40] },
      { id: 2, type: 'password', rect: [20, 145, it.size[0] - 40, 40] },
      { type: 'select', rect: [20, 200, 150, 40] },
      { type: 'date', rect: [190, 200, 150, 40] },
      { id: 3, type: 'text', multiline: true, rect: [20, it.size[1] - 80, it.size[0] - 40, 60] },
    ];
    const place = ({ rect: [x, y, bw, bh] }) => [x, y - it.scroll, bw, bh];
    function paint() {
      if (!it.open) return;
      const [pw, ph] = it.size;
      const [cw, ch] = [Math.round(pw * it.dpr) & ~1, Math.round(ph * it.dpr) & ~1];
      if (view.width !== cw || view.height !== ch) [view.width, view.height] = [cw, ch];
      pen.setTransform(it.dpr, 0, 0, it.dpr, 0, 0);
      pen.fillStyle = '#f6f3ec';
      pen.fillRect(0, 0, pw, ph);
      pen.font = '16px system-ui';
      for (let i = 0; i < 80; i++) {
        const y = 260 + i * 46 - it.scroll;
        if (y < -46 || y > ph) continue;
        pen.fillStyle = i % 2 ? '#e4ded0' : '#d5e3da';
        pen.fillRect(0, y, pw, 46);
        pen.fillStyle = '#22302b';
        pen.fillText(`Ligne ${i + 1} · la lampe éclaire une table`, 20, y + 29);
      }
      pen.fillStyle = '#1f4d3f';
      pen.fillRect(0, -it.scroll, pw, 76);
      pen.fillStyle = '#fff';
      pen.fillText(`Page de test · ${it.taps.length} touchers · ${pw}×${ph}`, 20, 45 - it.scroll);
      for (const box of boxes()) {
        const [x, y, bw, bh] = place(box);
        pen.fillStyle = '#fff';
        pen.fillRect(x, y, bw, bh);
        pen.strokeStyle = it.field && it.field === box.id ? '#c4512c' : '#8aa398';
        pen.lineWidth = 2;
        pen.strokeRect(x, y, bw, bh);
        pen.fillStyle = '#22302b';
        const text = box.type === 'select' ? `Choix ${it.list} ▾` : box.type === 'date' ? it.date : box.id === 2 ? '•'.repeat(it.texts[2].length) : it.texts[box.id];
        text.split('\n').forEach((line, i) => pen.fillText(line, x + 10, y + 26 + i * 20));
      }
      for (const { x, y } of it.taps.slice(-6)) {
        pen.fillStyle = '#d2552c88';
        pen.beginPath();
        pen.arc(x, y, 12, 0, 7);
        pen.fill();
      }
      requestAnimationFrame(paint);
    }
    paint();
    const pc = new RTCPeerConnection({ bundlePolicy: 'max-bundle' });
    const stream = view.captureStream(60);
    pc.addTrack(stream.getVideoTracks()[0], stream);
    if (sound) {
      const audio = new AudioContext();
      const out = audio.createMediaStreamDestination();
      const tone = audio.createOscillator();
      tone.connect(out);
      tone.start();
      pc.addTrack(out.stream.getAudioTracks()[0], stream);
    }
    const input = pc.createDataChannel('input', { ordered: false, maxRetransmits: 0 });
    const said = pc.createDataChannel('say');
    const say = (message) => said.readyState === 'open' && said.send(JSON.stringify(message));
    said.onopen = () => say({ size: it.size });
    const tell = () => {
      const box = boxes().find(({ id }) => id && id === it.field);
      const text = it.texts[it.field];
      say({ field: box ? { id: box.id, type: box.type, multiline: !!box.multiline, rect: place(box), before: box.id === 2 ? '•'.repeat(it.caret) : text.slice(0, it.caret).slice(-100) } : null });
    };
    let from = null;
    function touch({ k, x, y, f }) {
      if (k === 'down' && f === 0) from = { x, y, scroll: it.scroll, moved: false };
      if (!from || f) return;
      if (Math.hypot(x - from.x, y - from.y) > 12) from.moved = true;
      if (from.moved && k === 'move') it.scroll = Math.max(0, Math.min(3000, from.scroll + from.y - y));
      if (k === 'cancel') from = null;
      if (k !== 'up') return;
      if (!from.moved) {
        it.taps.push({ x, y });
        const box = boxes().find((one) => {
          const [bx, by, bw, bh] = place(one);
          return x >= bx && x <= bx + bw && y >= by && y <= by + bh;
        });
        it.field = box?.id || null;
        if (box?.type === 'select') say({ field: { type: 'select', rect: place(box), value: String(it.list - 1), options: [1, 2, 3].map((n) => ({ label: `Choix ${n}`, selected: n === it.list, disabled: false })) } });
        else if (box?.type === 'date') say({ field: { type: 'date', rect: place(box), value: it.date } });
        else {
          it.caret = box ? it.texts[box.id].length : 0;
          tell();
        }
      }
      from = null;
    }
    function write({ text, key, times = 1 }) {
      if (!it.field) return;
      const now = it.texts[it.field];
      const set = (before, after) => {
        it.texts[it.field] = before + after;
        it.caret = before.length;
      };
      const [before, after] = [now.slice(0, it.caret), now.slice(it.caret)];
      if (text) set(before + text, after);
      if (key === 'Enter') set(`${before}\n`, after);
      if (key === 'Backspace') set([...before].slice(0, -times).join(''), after);
      if (key === 'ArrowLeft') it.caret = Math.max(0, it.caret - times);
      if (key === 'ArrowRight') it.caret = Math.min(now.length, it.caret + times);
      tell();
    }
    input.onmessage = ({ data }) => {
      if (it.deaf) return;
      for (const [n, event] of JSON.parse(data)) {
        if (n !== it.done + 1) continue;
        it.done = n;
        it.seen.push(event);
        if (event.k) it.agent ? say({ refused: 'agent' }) : touch(event);
        else if ('value' in event) {
          if (event.value !== null) typeof event.value === 'number' ? (it.list = event.value + 1) : (it.date = event.value);
        } else if (event.w) {
          [it.size, it.dpr] = [[event.w, event.h], event.dpr];
          setTimeout(() => say({ size: it.size }), 50);
        } else write(event);
      }
      input.send(JSON.stringify({ done: it.done }));
    };
    await pc.setLocalDescription();
    if (pc.iceGatheringState !== 'complete')
      await new Promise((done) => (pc.onicegatheringstatechange = () => pc.iceGatheringState === 'complete' && done()));
    links.set(ticket, Object.assign(it, { pc, say, tell }));
    return pc.localDescription.sdp;
  };
  window.answer_ = (ticket, sdp) => links.get(ticket).pc.setRemoteDescription({ type: 'answer', sdp });
  window.close_ = (ticket, why) => {
    const it = links.get(ticket);
    if (!it) return;
    links.delete(ticket);
    if (why) it.say({ end: why });
    it.open = false;
    setTimeout(() => it.pc.close(), why ? 100 : 0);
  };
}

/** `sandbox`: a Studio whose native pipe is `pipe`; `browser`: where the page is drawn and sent. */
export async function createAfarSender({ app, pipe, browser, sound = false }) {
  const page = await (await browser.newContext()).newPage();
  await page.goto('about:blank');
  await page.evaluate(sender);
  const places = new Map();
  const asked = [];
  const control = { running: true };
  const drop = async (sid, why) => {
    const place = places.get(sid);
    if (!place) return;
    places.delete(sid);
    await page.evaluate(([ticket, reason]) => window.close_(ticket, reason), [place.ticket, why]);
  };
  const routes = {
    async open({ sessionId, viewer, w, h, dpr }) {
      if (!control.running) return [503, { error: 'L’application du PC est fermée.' }];
      if (!/^[a-f0-9]{32}$/.test(viewer) || ![w, h].every((n) => Number.isInteger(n) && n >= 200 && n <= 4000)) return [400, { error: 'invalid' }];
      await drop(sessionId, places.get(sessionId)?.viewer === viewer ? '' : 'taken');
      const ticket = pipe.offerMount(sessionId);
      await app.browserManager.mount(sessionId, ticket);
      const offer = await page.evaluate(([t, size, heard]) => window.open_(t, size, heard), [ticket, { w, h, dpr }, sound]);
      places.set(sessionId, { ticket, viewer });
      return [200, { ticket, offer }];
    },
    async answer({ sessionId, ticket, answer }) {
      if (places.get(sessionId)?.ticket !== ticket) return [409, { error: 'expired' }];
      await page.evaluate(([t, sdp]) => window.answer_(t, sdp), [ticket, answer]);
      return [200, {}];
    },
    async close({ sessionId, ticket }) {
      if (places.get(sessionId)?.ticket === ticket) await drop(sessionId, '');
      return [200, {}];
    },
  };
  const [real] = app.server.listeners('request');
  app.server.removeAllListeners('request');
  app.server.on('request', async (req, res) => {
    const action = /^\/api\/browser\/afar-(open|answer|close)$/.exec(req.url)?.[1];
    if (!action || req.method !== 'POST') return real.call(app.server, req, res);
    const body = await read(req);
    asked.push([action, body]);
    json(res, ...(await routes[action](body).catch((error) => [500, { error: String(error) }])));
  });
  const ticketOf = (sid) => places.get(sid)?.ticket;
  return {
    page,
    asked,
    control,
    drop,
    ticketOf,
    /** Reads or changes the page a device sees: `run` gets it, and runs in the page that sends. */
    on: (sid, run, arg) =>
      page.evaluate(([ticket, code, value]) => new Function('it', 'arg', `return (${code})(it, arg)`)(window.links.get(ticket), value), [ticketOf(sid), String(run), arg]),
    viewer: () => randomBytes(16).toString('hex'),
  };
}
