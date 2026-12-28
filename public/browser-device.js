// The page of a browser of the computer, on a phone or a tablet. Its image and its sound come by a
// direct connection (WebRTC), fingers and text go back. For the panel, it stands in for the pane
// of the Windows application: same methods, and a ticket that is worth the same.
import { t as tr, bindText } from './i18n.js';
import { choose, createKeyboard, createQueue, followFingers } from './browser-device-input.js';

const SIZE = [200, 4000];
// As wide as a new browser on the canvas: narrower, a page only shows its largest parts.
const ROOMY = 560;
// The computer says its image again every second: past that, nothing arrives anymore.
const SILENT = 3500;
const CONNECTING = 12000;
const RETRY = [300, 1000, 2000, 4000];
const APP_RETRY = 5000;
const ATTEMPT = 600;
// The application of the computer is closed, or does not answer yet.
const ASLEEP = ['app', 'silent'];
// Out of sight, the page goes back to the computer.
const AWAY = 10000;
const HIDDEN = 20000;
// A field that is not asked for by a touch opens no keyboard.
const ASKED = 2500;

// A server is only reached through its address, and is also used from a computer. A PC never loads this.
const server = globalThis.document?.documentElement?.dataset?.server === 'browser' && import('./browser-server.js');
/** Another device than the computer that has the pages, and one that can show them. A web browser
    of that computer cannot: nothing would tell it from an agent. */
export const seesPages = () =>
  !!server || window.__PRIME_STUDIO_DESKTOP__ !== true && document.documentElement.dataset.remote === 'true' && typeof RTCPeerConnection === 'function';
/** The sound of a page stays on its server. */
export const soundless = !!server;
/** The sites that a server opens answer in the language of its user, and tell their time. */
export const habits = () => server && { languages: navigator.languages.join(), zone: Intl.DateTimeFormat().resolvedOptions().timeZone };
const fingers = () => matchMedia('(pointer: coarse)').matches;
let viewer;
const bounded = (size) => Math.round(Math.min(SIZE[1], Math.max(SIZE[0], size)));
const wait = (ms) => new Promise((done) => setTimeout(done, ms));

/** `onUse`: on the canvas, its window starts or stops being the one in use. `fresh`: just added by hand. */
export function createDevicePane({ stage, frame, api, fresh, may, refused, refresh, onUse }) {
  viewer ||= [...crypto.getRandomValues(new Uint8Array(16))].map((n) => n.toString(16).padStart(2, '0')).join('');
  const life = new AbortController();
  const { signal } = life;
  const veil = document.createElement('p');
  veil.className = 'browser-device-veil';
  let sid = null;
  let ticket = '';
  // '' while the page is there, or else why it is not.
  let phase = 'touch';
  // The device that has the place, as far as the server said.
  let holder = null;
  let turn = 0;
  let failures = 0;
  let link = null;
  // What is shown: the video, or its last image.
  let video = null;
  let size = null;
  let asked = '';
  let shift = 0;
  let playing = false;
  let muted = false;
  let silenced = false;
  let lastImage = 0;
  let lastTap = null;
  let choice = null;
  // The field of the page that is being written in, when it is known.
  let written = null;
  let opaque = false;
  let sizing = 0;
  let again = 0;
  let leaving = 0;

  const own = () => stage.closest('.canvas-window');
  const used = () => !!own()?.classList.contains('is-used');
  const say = (...events) => link?.queue?.push(...events);
  /** The size of the page. On the canvas, that of its window, as on the computer: a larger window
      shows more of it. Elsewhere a phone, too narrow, shows it a little reduced. */
  function wanted() {
    const live = !document.fullscreenElement && stage.closest('.canvas-window-live');
    const more = Math.max(1, live?.offsetWidth ? live.parentNode.clientWidth / live.offsetWidth : ROOMY / (stage.offsetWidth || ROOMY));
    // Sharp as it is shown, and on the canvas, still when it is magnified twice.
    const sharp = (devicePixelRatio / more) * (live ? 2 : 1);
    return {
      w: bounded(stage.offsetWidth * more),
      h: bounded(stage.offsetHeight * more),
      dpr: Math.max(1, Math.min(4, devicePixelRatio, sharp)),
    };
  }
  // Pixels of this interface for one of the page.
  const scale = () => (size ? stage.offsetWidth / size[0] : 1);
  const keyboard = createKeyboard(frame, { send: say, signal, changed: () => (place(), refresh()) });

  /** Over the image: why it does not move, or stays black. */
  function dress() {
    const reason = { lost: 'browser.device.lost', connecting: 'browser.connecting', '': opaque && 'browser.device.opaque' }[phase];
    veil.hidden = !reason;
    if (reason) bindText(veil, () => tr(reason));
    frame.classList.toggle('is-lost', phase === 'lost');
  }
  function to(next) {
    if (phase === next) return;
    phase = next;
    dress();
    refresh();
  }
  const point = (clientX, clientY) => {
    const { left, top, width } = stage.getBoundingClientRect();
    const zoom = width / stage.offsetWidth;
    const round = (value) => Math.round(value * 100) / 100;
    return { x: round((clientX - left) / zoom / scale()), y: round(((clientY - top) / zoom + shift) / scale()) };
  };

  // ------------------------------------------------------------------ picture
  /** The page at its size, moved up when the keyboard would hide what is being written. */
  function place() {
    if (!size) return;
    const by = scale();
    // The whole screen does not shrink for the keyboard.
    const whole = document.fullscreenElement && visualViewport ? visualViewport.height - stage.getBoundingClientRect().top : Infinity;
    const [height, room] = [size[1] * by, Math.min(stage.offsetHeight, whole)];
    const near = lastTap && [lastTap.x - 20, lastTap.y - 15, 40, 30];
    const rect = keyboard.open && (written?.rect || near)?.map((n) => n * by);
    shift = 0;
    if (rect && height > room + 1) {
      // Of a field taller than what is left, the part that was touched.
      const tall = rect[3] > room - 40 && lastTap;
      const [top, bottom] = tall ? [lastTap.y * by - 30, lastTap.y * by + 30] : [rect[1], rect[1] + rect[3]];
      shift = Math.max(0, Math.min(height - room, bottom + 16 - room, Math.max(0, top - 16)));
    }
    if (video) video.style.cssText = `width:${size[0]}px;height:${size[1]}px;transform:translateY(${-shift}px) scale(${by})`;
    for (const [node, at] of [[keyboard.node, rect], [choice?.node, choice?.rect.map((n) => n * by)]]) {
      if (!node?.isConnected) continue;
      const [x, y, w, h] = at || [0, 0, 40, 30];
      node.style.cssText = `left:${Math.max(0, x)}px;top:${Math.max(0, Math.min(room - 30, y - shift))}px;width:${Math.max(40, w)}px;height:${Math.min(room, Math.max(30, h))}px`;
    }
  }
  function shown(node) {
    lastImage = performance.now();
    if (node !== video) {
      // The one before stays until this one has something to show.
      video?.remove();
      video = node;
      size ||= [node.videoWidth / devicePixelRatio, node.videoHeight / devicePixelRatio];
      place();
      failures = 0;
    }
    if (link?.video === node) to('');
    node.requestVideoFrameCallback(() => shown(node));
  }
  async function play(node) {
    node.muted = muted || silenced;
    try {
      await node.play();
    } catch {
      // No sound before the first touch: the image does not wait for it.
      if (node.muted) return;
      silenced = node.muted = true;
      say({ silent: true });
      refresh();
      void node.play().catch(() => {});
    }
  }
  function hear() {
    silenced = false;
    if (link) link.video.muted = muted;
    // Nothing is listened to on the computer for a device that is silent.
    say({ silent: muted });
    refresh();
  }

  // --------------------------------------------------------------- connection
  async function ask(action, body, more) {
    return api(`/api/browser/afar-${action}`, { method: 'POST', body: { sessionId: sid, ...body }, signal: AbortSignal.timeout(20000), ...more });
  }
  function giveBack(given, session) {
    if (!given) return;
    // Outlives this page, when it is being closed.
    const body = JSON.stringify({ sessionId: session, ticket: given });
    void fetch('/api/browser/afar-close', { method: 'POST', keepalive: true, headers: { 'Content-Type': 'application/json' }, body }).catch(() => {});
  }
  /** The last image, kept while there is no other: a video without its connection turns black. */
  function keep() {
    if (video !== link?.video || !video?.videoWidth) return;
    const still = document.createElement('canvas');
    [still.width, still.height] = [video.videoWidth, video.videoHeight];
    still.getContext('2d').drawImage(video, 0, 0);
    still.className = 'browser-device';
    video.replaceWith(still);
    video = still;
    place();
  }
  function cut() {
    turn++;
    clearTimeout(again);
    keep();
    link?.queue?.stop();
    link?.pc.close();
    link = null;
    if (keyboard.open) keyboard.hide();
    written = null;
    settle();
  }
  /** The place is given back; `next` is what the panel then says. */
  function leave() {
    cut();
    giveBack(ticket, sid);
    ticket = '';
  }
  function close(next) {
    leave();
    to(next);
  }
  function retry(delay) {
    clearTimeout(again);
    again = setTimeout(() => document.hidden || void open(), delay);
  }
  const elsewhere = () => !!holder && holder !== viewer && (close('taken'), true);
  function lost() {
    if (elsewhere()) return;
    cut();
    to(video ? 'lost' : 'connecting');
    if (failures >= RETRY.length && !video) return close('failed');
    retry(RETRY[Math.min(failures++, RETRY.length - 1)]);
  }
  async function open() {
    if (!sid) return;
    cut();
    const at = turn;
    const current = () => at === turn;
    const session = sid;
    if (!['lost', ...ASLEEP].includes(phase)) to('connecting');
    try {
      const { w, h, dpr } = wanted();
      asked = [w, h, dpr].join();
      const given = await ask('open', { viewer, w, h, dpr, ...habits(), ...(server && { touch: fingers() }) });
      holder = viewer;
      if (!current()) return giveBack(given.ticket, session);
      ticket = given.ticket;
      if (ASLEEP.includes(phase)) to('connecting');
      else refresh();
      await connect(given.offer, current);
    } catch (error) {
      if (!current()) return;
      if ([503, 504].includes(error.status)) {
        close(error.status === 503 ? 'app' : 'silent');
        return retry(APP_RETRY);
      }
      // Refused for good, or the network is not there.
      if (error.status && ![429, 500].includes(error.status)) return close(error.status === 409 ? 'ask' : 'failed');
      lost();
    }
  }
  async function connect(offer, current) {
    const pc = server ? new (await server).ServerPeer({ sessionId: sid, ticket, frame }) : new RTCPeerConnection({ bundlePolicy: 'max-bundle' });
    const node = pc.screen || document.createElement('video');
    node.className = 'browser-device';
    Object.assign(node, { playsInline: true, disablePictureInPicture: true, disableRemotePlayback: true });
    const stream = (node.srcObject = new MediaStream());
    link = { pc, video: node, queue: null };
    const mine = link;
    pc.ontrack = ({ track, receiver }) => {
      receiver.jitterBufferTarget = 0;
      stream.addTrack(track);
      void play(node);
    };
    pc.ondatachannel = ({ channel }) => {
      if (channel.label === 'input') {
        mine.queue = createQueue(channel);
        channel.onopen = () => mine === link && pane.muted && say({ silent: true });
        channel.onmessage = ({ data }) => mine.queue.done(JSON.parse(data).done);
      } else channel.onmessage = ({ data }) => mine === link && heard(JSON.parse(data));
    };
    pc.onconnectionstatechange = () => mine === link && pc.connectionState === 'failed' && lost();
    node.requestVideoFrameCallback(() => mine === link && frame.isConnected && (frame.prepend(node), shown(node)));
    lastImage = performance.now() + CONNECTING - SILENT;
    await pc.setRemoteDescription({ type: 'offer', sdp: offer });
    const answer = await pc.createAnswer();
    answer.sdp = answer.sdp.replace(/(a=fmtp:\d+ (?=[^\r\n]*useinbandfec))/g, '$1stereo=1;');
    await pc.setLocalDescription(answer);
    // Every address is known before anything is sent.
    for (let tries = 0; pc.iceGatheringState !== 'complete' && tries < 60; tries++) await wait(50);
    if (current()) await ask('answer', { ticket, answer: pc.localDescription.sdp });
  }
  function heard(message) {
    if (message.size) {
      size = message.size;
      place();
    }
    if ('field' in message) follow(message.field);
    if ('opaque' in message) {
      opaque = message.opaque;
      dress();
    }
    if (message.refused) refused(lastTap || { x: 0, y: 0 });
    if (message.end) {
      const { end } = message;
      ticket = '';
      close(end);
      if (end === 'app') retry(APP_RETRY);
    }
  }

  // ------------------------------------------------------------------ writing
  function settle() {
    choice?.node.remove();
    choice = null;
  }
  function follow(field) {
    settle();
    const recent = lastTap && performance.now() - lastTap.at < ASKED;
    const typed = recent && !lastTap.mouse;
    if (field && 'value' in field) {
      if (keyboard.open) keyboard.hide();
      if (!recent) return say({ value: null });
      const node = choose(frame, field, { signal, answer: (value) => ((choice = null), say({ value })) });
      choice = { node, rect: field.rect };
      return place();
    }
    const before = written;
    written = field;
    // Asked for by hand over a field that is not known here, the keyboard stays.
    if (!field) return before && keyboard.open && keyboard.hide();
    if (typed) {
      keyboard.show(field);
      lastTap.at = 0;
    } else if (keyboard.open) keyboard.update(field);
    place();
  }
  followFingers(frame, {
    point,
    signal,
    may: () => !phase && may(),
    refused: (at) => phase || refused(at),
    send: say,
    tapped({ x, y }) {
      if (silenced) hear();
      lastTap = { x, y, at: performance.now() };
      choice?.node.blur();
      // Closed by hand, the keyboard comes back for the same field, which the page does not say again.
      const [left, top, w, h] = written?.rect || [];
      if (x >= left && x <= left + w && y >= top && y <= top + h) keyboard.show(written);
    },
  });
  if (server)
    void server.then(({ followMouse }) =>
      followMouse(frame, {
        ...{ point, signal, send: say },
        may: () => !phase && may(),
        refused: (at) => phase || refused(at),
        aimed: (at) => (lastTap = { ...at, at: performance.now(), mouse: true }),
      }),
    );

  // -------------------------------------------------------------- size, sight
  function resized() {
    place();
    clearTimeout(sizing);
    sizing = setTimeout(() => {
      if (!ticket || !stage.offsetWidth) return;
      const { w, h, dpr } = wanted();
      const next = [w, h, dpr].join();
      if (next === asked) return;
      if (!link?.queue) return resized();
      // A keyboard takes room on the screen, not in the page. Turned, the device closes its own.
      if ((!server || fingers()) && document.activeElement?.matches('input, textarea, [contenteditable]')) {
        if (keyboard.open && asked.split(',')[0] !== String(w)) keyboard.hide();
        return;
      }
      asked = next;
      say({ w, h, dpr });
    }, 250);
  }
  const room = new ResizeObserver(resized);
  room.observe(stage);
  // Closed with the Back gesture, the keyboard says nothing: only the room it gives back does.
  let [across, down] = [visualViewport?.width, visualViewport?.height];
  visualViewport?.addEventListener(
    'resize',
    () => {
      const closed = visualViewport.width === across && visualViewport.height > down + 100;
      [across, down] = [visualViewport.width, visualViewport.height];
      if (closed && keyboard.open) keyboard.hide();
      place();
    },
    { signal },
  );
  // A keyboard gives the room back a little after it is closed.
  document.addEventListener('focusout', () => setTimeout(resized, 300), { signal });
  /** On the canvas, from the first touch on its window; in a panel, as soon as it is in sight. Not
      when Studio opens by itself: the computer may be in use. */
  function look() {
    if (!sid || phase !== 'touch') return;
    if (fresh || (own() ? used() : navigator.userActivation?.hasBeenActive !== false)) void open();
    else if (!own()) to('ask');
  }
  let inUse = false;
  const watcher = new MutationObserver(() => {
    if (used() === inUse) return;
    inUse = used();
    onUse();
    look();
  });
  const sight = new IntersectionObserver((seen) => {
    clearTimeout(leaving);
    if (seen.at(-1).isIntersecting) return look();
    // Shown again, it will be by hand.
    if (phase === 'ask') phase = 'touch';
    leaving = setTimeout(() => ticket && close('touch'), AWAY);
  });
  let background = 0;
  document.addEventListener(
    'visibilitychange',
    () => {
      clearTimeout(background);
      if (document.hidden) {
        // What is listened to goes on.
        const rest = () => (playing && !pane.muted ? (background = setTimeout(rest, HIDDEN)) : ticket && close('lost'));
        background = setTimeout(rest, HIDDEN);
      } else if (['lost', 'connecting', ...ASLEEP].includes(phase)) void open();
      else lastImage = performance.now();
    },
    { signal },
  );
  window.addEventListener('online', () => phase === 'lost' && void open(), { signal });
  const pulse = setInterval(() => {
    if (link && !document.hidden && performance.now() - lastImage > SILENT) lost();
  }, 500);

  const pane = {
    mount(id) {
      if (sid === id) return;
      leave();
      sid = id;
      phase = 'touch';
      dress();
      if (!id) return;
      watcher.disconnect();
      sight.disconnect();
      inUse = used();
      if (own()) {
        watcher.observe(own(), { attributes: true, attributeFilter: ['class'] });
        // Laid out for the screen, what it holds may keep its size when the window changes.
        room.observe(own());
      }
      sight.observe(stage);
    },
    retry() {
      failures = 0;
      if (!ASLEEP.includes(phase)) return void open();
      // The answer may come at once: the attempt has to be seen.
      to('connecting');
      retry(ATTEMPT);
    },
    state(next) {
      playing = !!next.playing;
    },
    unavailable(reason) {
      if (!ticket) return;
      if (['pairing', 'disconnected'].includes(reason)) {
        close('app');
        retry(APP_RETRY);
      }
    },
    /** The device that has the place, as the server says. */
    taken(by) {
      holder = by;
      if (phase === 'lost') elsewhere();
    },
    release(keep) {
      leave();
      sid = null;
      phase = 'touch';
      dress();
      if (!keep) {
        video?.remove();
        video = null;
      }
    },
    dispose() {
      pane.release();
      life.abort();
      watcher.disconnect();
      sight.disconnect();
      room.disconnect();
      clearInterval(pulse);
      for (const timer of [sizing, leaving, background]) clearTimeout(timer);
    },
    schedule: place,
    picker() {},
    send(events) {
      say(...events);
    },
    /** A touch made before the page was the user's. */
    tap({ x, y }) {
      const t = Math.round(performance.now());
      lastTap = { x, y, at: t };
      say({ f: 0, k: 'down', x, y, t }, { f: 0, k: 'up', x, y, t: t + 60 });
    },
    keyboard() {
      if (keyboard.open) keyboard.hide();
      else keyboard.show(written);
      place();
    },
    mute() {
      muted = !(muted || silenced);
      hear();
    },
    get typing() {
      return keyboard.open;
    },
    get muted() {
      return muted || silenced;
    },
    pending: false,
    get local() {
      return !!ticket;
    },
    get pickTicket() {
      return ticket || undefined;
    },
    /** Its last image is there, and the page is coming back. */
    get holding() {
      return phase === 'lost' && !!video;
    },
    get errorKey() {
      if (['', 'lost', 'connecting'].includes(phase)) return null;
      return { app: 'browser.appClosed', silent: 'browser.appSilent' }[phase] || `browser.device.${phase}`;
    },
    /** Waits for the user to ask. */
    get reason() {
      return ['', 'lost', 'connecting', 'touch'].includes(phase) ? null : phase;
    },
    get used() {
      return used();
    },
    get blocked() {
      return !!phase;
    },
  };
  veil.hidden = true;
  frame.append(veil);
  return pane;
}
