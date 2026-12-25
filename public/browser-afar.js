// A page of the browser shown on another device. This interface lends it a pane, like the ones of
// its panels but never shown here: the images and the sound of the page go straight to the device,
// and what is done there comes back to the page, under the same rules as the mouse of this PC.
import { free, onImages } from './browser-canvas.js';
import { nativeCore, nextSequence } from './browser-native.js';

// After a cut, before the page is given back to this PC.
const PATIENCE = 10000;
// A page at rest is sent again: its image gets sharp, then once in a while, or a device that
// missed the last one would keep an old page.
const [SHARPER, REPEATS, REST] = [200, 10, 1000];
const MOST = 60;
// What a text that moves needs, for each of its pixels.
const BITS = 0.04;
// In kilobits: on a near and healthy network, what its speed is never guessed below.
const FLOOR = 15000;
const NEAR = 0.03;
const PIXELS = 6e6;
const STEPS = { down: 0, move: 1, up: 2, cancel: 3 };
const sounds = new Map();
globalThis.chrome?.webview?.addEventListener?.('sharedbufferreceived', (event) => {
  const { studioSound, head, rate } = event.additionalData || {};
  if (!studioSound) return;
  free(sounds.get(studioSound));
  sounds.set(studioSound, { memory: event.getBuffer(), head, rate });
});
let paneNumber = 0;

/** Runs `look` every two milliseconds, seen or not. */
function clock(look) {
  const worker = new Worker('/public/browser-afar-clock.js');
  worker.onmessage = look;
  return () => worker.terminate();
}

/** The images of a page, given to `write` as they come. `sized` is told each new size. */
function pumpImages(getFeed, write, sized) {
  let [seen, last, again, size] = [0, 0, 0, ''];
  let from = null;
  return () => {
    const feed = getFeed();
    if (!feed) return;
    if (feed !== from) [from, seen] = [feed, 0];
    const [number, slot, codedWidth, codedHeight] = new Uint32Array(feed.memory, 0, 4);
    const now = performance.now();
    if (!number) return;
    if (number === seen) {
      if (now - last < (again < REPEATS ? SHARPER : REST)) return;
      again++;
    } else {
      if (now - last < 1000 / MOST - 4) return;
      again = 0;
    }
    [seen, last] = [number, now];
    if (size !== `${codedWidth} ${codedHeight}`) {
      size = `${codedWidth} ${codedHeight}`;
      sized(codedWidth, codedHeight);
    }
    const pixels = new Uint8Array(feed.memory, feed.head + slot * feed.room, codedWidth * codedHeight * 4);
    write(
      new VideoFrame(pixels, {
        format: 'BGRX',
        codedWidth,
        codedHeight,
        visibleRect: { x: 0, y: 0, width: codedWidth & ~1, height: codedHeight & ~1 },
        timestamp: Math.round(now * 1000),
      }),
    );
  };
}
/** The sound of a page, ten milliseconds at a time. */
function pumpSound(getSound, write) {
  let from = 0;
  let source = null;
  return () => {
    const sound = getSound();
    if (!sound) return;
    const { memory, head, rate } = sound;
    const written = new Uint32Array(memory, 0, 1)[0];
    // Another page, or too late: what was not read is already replaced. Once a day, the counter
    // starts again.
    if (source !== sound || written < from || written - from > rate / 2) [source, from] = [sound, written];
    const step = rate / 100;
    const all = new Float32Array(memory, head, rate * 2);
    for (; written - from >= step; from += step) {
      const data = new Float32Array(step * 2);
      for (let i = 0; i < data.length; i++) data[i] = all[(from * 2 + i) % all.length];
      const timestamp = Math.round((from / rate) * 1e6);
      write(new AudioData({ format: 'f32', sampleRate: rate, numberOfFrames: step, numberOfChannels: 2, timestamp, data }));
    }
  };
}

/** The speed of a network is only guessed from what is sent, and a page at rest sends nothing: on a
    near network, the guess is kept up, or its next movement would wait behind a low one. On a slow
    one, its images are made smaller rather than fewer. */
function keepPace(pc, video, drawn) {
  let [floor, step, nearest, healthy, changed] = [0, 1, Infinity, 30, 0];
  const timer = setInterval(async () => {
    let [trip, lost, room] = [0, 0, 0];
    const [width, height] = drawn();
    for (const r of (await pc.getStats()).values()) {
      if (r.type === 'candidate-pair' && r.nominated) trip = r.currentRoundTripTime;
      if (r.type === 'remote-inbound-rtp' && r.kind === 'video') lost = r.fractionLost;
      if (r.type === 'outbound-rtp' && r.kind === 'video') room = r.targetBitrate;
    }
    if (pc.connectionState !== 'connected' || !trip || !room || !width) return;
    nearest = Math.min(nearest, trip);
    healthy = lost > 0.03 || trip > nearest + 0.06 ? 0 : healthy + 1;
    const wanted = healthy && (floor || (nearest < NEAR && healthy > 30)) ? FLOOR : 0;
    if (wanted !== floor) {
      floor = wanted;
      // Told by the description of the device, which has nothing to know of it.
      const sdp = pc.currentRemoteDescription.sdp.replace(/;x-google-min-bitrate=\d+/g, '');
      await pc.setLocalDescription();
      await pc.setRemoteDescription({ type: 'answer', sdp: floor ? paced(sdp, `x-google-min-bitrate=${floor}`) : sdp });
    }
    const need = floor ? 1 : Math.sqrt((width * height * MOST * BITS) / room);
    const next = [1, 1.5, 2, 3].find((one) => one * 1.2 >= need) || 3;
    if (next === step || performance.now() - changed < (next > step ? 1500 : 6000)) return;
    [step, changed] = [next, performance.now()];
    const parameters = video.getParameters();
    parameters.encodings[0].scaleResolutionDownBy = evenly(width, height, step);
    await video.setParameters(parameters);
  }, 1000);
  return () => clearInterval(timer);
}
/** Close to `step`, what leaves both sides even: otherwise the graphics card is not used at all. */
export function evenly(width, height, step) {
  if (step === 1) return 1;
  const near = 2 * Math.round(height / step / 2);
  for (let away = 0; away < near; away += 2)
    for (const high of [near - away, near + away]) if (Math.round((width * high) / height) % 2 === 0) return height / high;
  return step;
}
// Both lines: the sound comes last, and would forget what is said on the one of the images.
const paced = (sdp, more) => sdp.replace(/(a=fmtp:\d+ .*(?:packetization-mode|useinbandfec).*)/g, `$1;${more}`);

/** One connection with the device. `heard` gets what is done there, `over` whether it is lost. */
async function connect({ getFeed, getSound, sized, heard, over }) {
  const pc = new RTCPeerConnection({ bundlePolicy: 'max-bundle' });
  const [image, sound] = ['video', 'audio'].map((kind) => new MediaStreamTrackGenerator({ kind }));
  image.contentHint = 'motion';
  sound.contentHint = 'music';
  const streams = [new MediaStream([image, sound])];
  const first = { priority: 'high', networkPriority: 'high' };
  const video = pc.addTransceiver(image, { direction: 'sendonly', streams, sendEncodings: [{ ...first, maxBitrate: 30e6, maxFramerate: MOST }] });
  pc.addTransceiver(sound, { direction: 'sendonly', streams, sendEncodings: [{ ...first, maxBitrate: 128e3 }] });
  // The graphics card makes H.264, and any device reads it.
  const { codecs } = RTCRtpSender.getCapabilities('video');
  const known = codecs.filter((c) => c.mimeType === 'video/H264');
  video.setCodecPreferences([...known, ...codecs.filter((c) => /rtx|red|fec/.test(c.mimeType)), ...codecs.filter((c) => /VP[89]/.test(c.mimeType))]);
  const parameters = video.sender.getParameters();
  parameters.degradationPreference = 'maintain-resolution';
  await video.sender.setParameters(parameters);

  // Never waits for what was lost: the device says it again until it is told it arrived.
  const input = pc.createDataChannel('input', { ordered: false, maxRetransmits: 0 });
  const say = pc.createDataChannel('say');
  let done = 0;
  input.onmessage = ({ data }) => {
    if (typeof data !== 'string' || data.length > 65536) return;
    const news = JSON.parse(data).filter(([n]) => n === done + 1 && ++done);
    if (input.readyState === 'open') input.send(JSON.stringify({ done }));
    if (news.length) heard(news.map(([, event]) => event));
  };
  const early = [];
  say.onopen = () => { for (const message of early.splice(0)) say.send(message); };
  let stops = [];
  let closed = false;
  let drawn = [0, 0];
  function close() {
    closed = true;
    for (const stop of stops.splice(0)) stop();
    image.stop();
    sound.stop();
    // What was just said leaves first.
    setTimeout(() => pc.close(), 300);
  }
  pc.onconnectionstatechange = () => {
    const connected = pc.connectionState === 'connected';
    over(!connected && pc.connectionState !== 'connecting');
    if (!connected || stops.length || closed) return;
    const [images, samples] = [image, sound].map((track) => track.writable.getWriter());
    const quiet = () => {};
    const lookAt = pumpImages(getFeed, (frame) => images.write(frame).catch(quiet), (width, height) => {
      drawn = [width & ~1, height & ~1];
      sized();
    });
    const listenTo = pumpSound(getSound, (data) => samples.write(data).catch(quiet));
    stops = [clock(() => (lookAt(), listenTo())), keepPace(pc, video.sender, () => drawn)];
  };
  await pc.setLocalDescription();
  // Described at once, with every address: nothing more to exchange.
  if (pc.iceGatheringState !== 'complete')
    await new Promise((ready) => {
      pc.addEventListener('icegatheringstatechange', () => pc.iceGatheringState === 'complete' && ready());
      setTimeout(ready, 3000);
    });
  return {
    offer: pc.localDescription.sdp,
    // The first images do not wait for the speed of the network to be known.
    accept: (sdp) => pc.setRemoteDescription({ type: 'answer', sdp: paced(sdp, 'x-google-start-bitrate=8000') }),
    say(message) {
      const text = JSON.stringify(message);
      if (say.readyState === 'open') say.send(text);
      else if (say.readyState === 'connecting') early.push(text);
    },
    close,
  };
}

/** `changed`: the panels of this PC look again at what they may show. */
export function createAfar({ api, feed, changed }) {
  const views = new Map();

  function createView(sid, viewer) {
    const paneId = `afar-${++paneNumber}`;
    const core = nativeCore(window);
    let ticket = '';
    let [binding, epoch, control] = [null, 0, 'agent'];
    let size = { w: 0, h: 0, dpr: 1 };
    let images = null;
    let stopImages = null;
    let [playing, silent, heard] = [false, false, false];
    let link = null;
    let patience = 0;
    let closed = false;
    const pane = (command, more) => core.invoke(command, { binding, epoch, paneId, ticket, ...more });

    // At the size of the device and, as far as reasonable, with its pixels.
    async function place() {
      if (!binding) return;
      const { w, h, dpr } = size;
      const draw = Math.max(1, Math.min(2, dpr / devicePixelRatio, Math.sqrt(PIXELS / (w * h)) / devicePixelRatio));
      const canvas = { zoom: 1, draw, parked: true, afar: true };
      await pane('native_pane_layout', { seq: nextSequence(), rect: [0, 0, w, h], visible: true, canvas, pickGeneration: null });
      await hear();
    }
    /** Windows listens to a page that plays, for a device that is not silent, and only then. */
    async function hear() {
      const wanted = playing && !silent;
      if (!binding || heard === wanted) return;
      heard = wanted;
      if (!wanted) hush();
      await pane('native_pane_sound', { heard }).catch(() => (heard = false));
    }
    function hush() {
      free(sounds.get(binding));
      sounds.delete(binding);
    }
    function letGo() {
      stopImages?.();
      free(images);
      hush();
      stopImages = images = binding = null;
      heard = false;
    }
    const watcher = {
      ticket: () => ticket,
      lost() {},
      state(state) {
        // Its pane was taken, here or by the application: nothing more is sent.
        if (state.afar !== viewer) return void (closed || close());
        ({ control, playing } = state);
        if (state.binding === binding && state.epoch === epoch) return void hear();
        letGo();
        if (!state.binding) return;
        [binding, epoch] = [state.binding, state.epoch];
        stopImages = onImages(binding, (next) => {
          free(images);
          images = next;
        });
        void place().catch(() => {});
        look();
      },
    };

    // What is done on the device, in order. Texts and places wait for one another, as they come.
    const queue = [];
    let working = false;
    // A finger on a list, a date or a color: the page only gets it if it moves on. A tap would
    // open them on the screen of this PC, so the device is told, and shows its own.
    let held = null;
    async function touch({ f, k, x, y, t }) {
      const finger = { id: f, step: STEPS[k] ?? STEPS.cancel, at: [x, y], time: t };
      if (k === 'down') {
        const { field } = (await pane('native_pane_field', { at: [x, y], choice: null })) || {};
        if (field) return void (held = { finger, field });
      } else if (held?.finger.id === f) {
        const { finger: first, field } = held;
        const moved = Math.hypot(x - first.at[0], y - first.at[1]) > 10;
        if (k === 'move' && !moved) return;
        held = null;
        if (k === 'up') link?.say({ field });
        if (k !== 'move') return;
        await pane('native_pane_touch', { fingers: [first, finger] });
        return;
      }
      const fingers = [finger];
      while (queue[0]?.k === 'move' && !held) {
        const next = queue.shift();
        fingers.push({ id: next.f, step: STEPS.move, at: [next.x, next.y], time: next.t });
      }
      await pane('native_pane_touch', { fingers });
    }
    async function work(events) {
      queue.push(...events);
      // Far more than a person can do: it is not one.
      if (queue.length > 5000) return void close();
      if (working) return;
      working = true;
      while (queue.length && !closed) {
        const event = queue.shift();
        if (event.k) {
          if (control === 'user') await touch(event).catch(() => {});
          else if (event.k === 'down') link?.say({ refused: 'agent' });
          if (event.k === 'up') look(60);
        } else if (event.w) {
          size = { w: Math.round(event.w), h: Math.round(event.h), dpr: event.dpr };
          await place().catch(() => {});
        } else if ('silent' in event) {
          silent = event.silent === true;
          await hear();
        } else if (event.text || event.key) {
          if (control !== 'user') link?.say({ refused: 'agent' });
          else await pane('native_pane_type', { text: event.text, key: event.key, times: event.times }).catch(() => {});
          look(60);
        } else if (event.value !== undefined && event.value !== null) {
          await pane('native_pane_field', { at: null, choice: String(event.value) }).catch(() => {});
          look(60);
        }
      }
      working = false;
    }
    // Where the keyboard is in the page, looked at after each action and now and then.
    let looking = 0;
    let known = {};
    function look(soon = 0) {
      clearTimeout(looking);
      if (closed) return;
      looking = setTimeout(async () => {
        const at = binding && link && (await pane('native_pane_field', { at: null, choice: null }).catch(() => null));
        for (const key of at ? ['field', 'opaque'] : []) {
          const [text, before] = [JSON.stringify(at[key]), known[key]];
          if (text === before) continue;
          known = { ...known, [key]: text };
          link?.say({ [key]: at[key] });
        }
        look(soon && soon < 300 ? 300 : 1000);
      }, soon);
    }

    /** Lost for too long, or never found: this PC has its page back. */
    function wait(lost) {
      clearTimeout(patience);
      if (lost) patience = setTimeout(close, PATIENCE);
    }
    function close(reason) {
      if (closed) return;
      closed = true;
      clearTimeout(patience);
      clearTimeout(looking);
      if (reason) link?.say({ end: reason });
      link?.close();
      feed.unwatch(sid, watcher);
      letGo();
      views.delete(sid);
      if (ticket) void core.invoke('native_pane_mount', { sessionId: '', paneId, ticket }).catch(() => {});
      changed();
    }
    return {
      viewer,
      get ticket() {
        return ticket;
      },
      close,
      async open(wanted) {
        size = wanted;
        wait(true);
        if (!ticket) {
          ticket = await core.invoke('native_pane_mount', { sessionId: sid, paneId });
          await api('/api/browser/mount', { method: 'POST', body: { sessionId: sid, ticket, viewer } });
          feed.watch(sid, watcher);
        } else await place();
        link?.close();
        [known, silent] = [{}, false];
        void hear();
        const mine = await connect({
          getFeed: () => images,
          getSound: () => sounds.get(binding),
          sized: () => mine.say({ size: [size.w, size.h] }),
          heard: (events) => mine === link && void work(events),
          over: (lost) => mine === link && wait(lost),
        });
        // Another opening may have come meanwhile, or another device.
        link?.close();
        link = mine;
        if (closed) link.close();
        look();
        return { ticket, offer: link.offer };
      },
      accept: (answer) => link.accept(answer),
    };
  }

  async function ask({ action, sid, viewer, ticket, answer, ...size }) {
    let view = views.get(sid);
    if (action === 'open') {
      if (view && view.viewer !== viewer) view.close('taken');
      if (!views.has(sid)) {
        views.set(sid, createView(sid, viewer));
        // The panel of this PC lets go of the page first.
        changed();
      }
      view = views.get(sid);
      const mine = () => views.get(sid) === view;
      const given = await view.open(size).catch((error) => {
        if (!mine()) return;
        view.close();
        throw error;
      });
      // Told as open, a view already over would hide the one that has the place from the server,
      // which could then no longer end it.
      return mine() ? given : { stale: true };
    }
    if (!view || view.ticket !== ticket) return { stale: true };
    if (action === 'answer') await view.accept(answer);
    if (action === 'close') view.close();
    return {};
  }
  window.addEventListener('studio:browser-afar', async ({ detail: { id, ask: question } }) => {
    const result = await ask(question).catch((error) => void console.warn('[browser-afar]', error));
    await nativeCore(window)
      .invoke('native_browser_answer', { id, result })
      .catch(() => {});
  });
  window.addEventListener('pagehide', () => { for (const view of [...views.values()]) view.close('app'); });
  return {
    shows: (sid) => views.has(sid),
    /** Shown here again, because someone asks for it on this PC. */
    takeBack: (sid) => views.get(sid)?.close('pc'),
  };
}
