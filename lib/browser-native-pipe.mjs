// No browser-facing endpoint creates or authenticates this transport.
import { createReadStream } from 'node:fs';
import { connect } from 'node:net';
import { formatMessage } from '../public/i18n-core.js';
import { nativeBrowserErrorKey } from '../public/browser-operation-error.js';
import { timingSafeEqual } from 'node:crypto';

const hex = s => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s);
const obj = x => x !== null && typeof x === 'object' && !Array.isArray(x);
const limit = 1024 * 1024;
const utf8 = new TextDecoder('utf-8', { fatal: true });
const error = () => new Error('Native browser disconnected. Retry the native pane; if pairing fails, restart Desktop after active runs finish.');

const rejected = code => Object.assign(new Error(formatMessage(nativeBrowserErrorKey(code),{},'en')), { nativeCode:code });

// Only the original fd3 bootstrap may be reused. A new pair never inherits commands or grants.
export function nativeBrowserPipe(onEvent, bootstrap = takeBootstrap(), dial = connect) {
  let boot, peer, stopped = false, retryTimer, backoff = 250, lastReason, silent = false;
  function log(scope, reason) {
    const message = `[native-browser] ${scope}: ${reason}`;
    if (scope === 'disconnected' || message !== lastReason) console.warn(message);
    lastReason = message;
  }
  function releaseCapture(p) {
    p.capture = false;
    for (const cmd of p.waiting) {
      p.waiting.delete(cmd); cmd.send();
      if (p.capture) break;
    }
  }
  function drop(p, reason) {
    if (!p || peer !== p) return;
    if (reason === 'eof') silent = false;
    peer = null; clearTimeout(p.timer); p.input?.destroy(); p.output?.destroy();
    p.finish(false);
    for (const cmd of [...p.pending.values(), ...p.waiting]) { cmd.cleanup(); cmd.reject(error()); }
    p.pending.clear(); p.waiting.clear(); p.late.clear();
    log('disconnected',reason);
    if (!stopped) {
      retryTimer = setTimeout(start, backoff); retryTimer.unref(); backoff = Math.min(4000, backoff * 2);
    }
    onEvent({ event: 'disconnected', reason });
  }
  function start() {
    if (stopped || !boot) return false;
    if (peer) return peer.ready;
    clearTimeout(retryTimer);
    const b = boot, p = peer = { pending:new Map(), waiting:new Set(), late:new Map(), id:0, capture:false, authenticated:false };
    p.ready = new Promise(resolve => { p.finish = resolve; });
    function frame(line) {
      const m = JSON.parse(utf8.decode(line));
      if (!obj(m)) throw error();
      if (!p.authenticated) {
        if (Object.keys(m).length !== 3 || m.v !== 1 || m.instance !== b.instance || !hex(m.shellNonce) || !timingSafeEqual(Buffer.from(m.shellNonce), Buffer.from(b.shellNonce))) throw error();
        p.authenticated = true; silent = false; clearTimeout(p.timer); backoff = 250; lastReason = null; p.finish(true); return;
      }
      if ('id' in m) {
        const cmd = p.pending.get(m.id), still = cmd?.capture ?? p.late.get(m.id);
        if (still === undefined || line.length >= (still ? 8 : 1) * limit || Object.keys(m).length !== 2 ||
            ('result' in m) === ('error' in m) || ('error' in m && (!obj(m.error) || Object.keys(m.error).length !== 1 || !nativeBrowserErrorKey(m.error.code)))) throw error();
        if (!cmd) { p.late.delete(m.id); return; } // Exactly one valid late reply, on this pair only.
        cmd.cleanup(); p.pending.delete(m.id);
        if ('error' in m) {
          if (m.error.code === 'timeout' || m.error.code === 'limit') log('command',m.error.code === 'timeout' ? 'command-timeout' : 'overload');
          cmd.reject(rejected(m.error.code));
        } else cmd.resolve(m.result);
        if (still) releaseCapture(p);
      } else {
        if (line.length >= limit || typeof m.event !== 'string' || m.event === 'disconnected' || typeof m.tab !== 'string' || !Number.isSafeInteger(m.epoch) || !obj(m.params)) throw error();
        onEvent(m);
      }
    }
    const path = name => `\\\\.\\pipe\\prime-native-${name}`;
    const fail = () => drop(p,'eof');
    try {
      p.timer = setTimeout(() => drop(p,'auth-timeout'), 30000); p.timer.unref();
      function socket(name) {
        const s = dial(path(name)); s.on('error', fail); s.on('close', fail); s.on('end', fail); return s;
      }
      p.output = socket(b.requests); p.input = socket(b.replies);
      p.output.on('data', () => drop(p,'protocol'));
      p.output.once('connect', () => { if (peer !== p) return; silent = true; p.output.write(JSON.stringify({ v:1, instance:b.instance, launchNonce:b.launchNonce }) + '\n'); });
      let chunks = [], size = 0;
      p.input.on('data', buf => {
        try {
          while (peer === p && buf.length) {
            const end = buf.indexOf(10), part = end < 0 ? buf : buf.subarray(0, end);
            chunks.push(part); size += part.length;
            if (size >= (!p.authenticated ? 512 : (p.capture || [...p.late.values()].includes(true) ? 8 : 1) * limit)) throw error();
            if (end < 0) return;
            frame(chunks.length === 1 ? chunks[0] : Buffer.concat(chunks, size)); chunks = []; size = 0; buf = buf.subarray(end + 1);
          }
        } catch { drop(p,p.authenticated ? 'protocol' : 'auth-failed'); }
      });
    } catch { fail(); }
    return p.ready;
  }
  const loaded = Promise.resolve(bootstrap).then(b => {
    if (stopped || !b) return;
    if (b.v !== 1 || ![b.instance, b.launchNonce, b.shellNonce, b.requests, b.replies].every(hex) || new Set([b.instance,b.launchNonce,b.shellNonce,b.requests,b.replies]).size !== 5) throw error();
    boot = b; start();
  }).catch(() => log('disconnected','auth-failed'));
  return {
    close() { stopped = true; boot = null; clearTimeout(retryTimer); drop(peer,'eof'); },
    reset() { drop(peer,'protocol'); },
    async retry() { await loaded; return start(); },
    get connected() { return !!peer?.authenticated; },
    /** The application is there, since it took the call, but does not answer. */
    get silent() { return silent; },
    call(op, tab, epoch, payload = {}, signal) {
      if (signal?.aborted) return Promise.reject(signal.reason);
      const p = peer;
      if (!p?.authenticated) return Promise.reject(error());
      const still = op === 'capture', deadline = Date.now() + 20000;
      // Freeze the request now; assign its increasing wire ID only at dispatch (control calls bypass captures).
      const body = JSON.stringify({ v:1, op, tab, epoch, payload }).slice(0,-1);
      const size = p.pending.size + p.waiting.size;
      if (size >= 32 || size + p.late.size >= 64 || Buffer.byteLength(body) > limit || p.output.writableLength > limit) {
        log('command','overload'); return Promise.reject(rejected(still ? 'capture_busy' : 'limit'));
      }
      return new Promise((resolve, reject) => {
        let id;
        const cleanup = () => { clearTimeout(timer); signal?.removeEventListener('abort',abort); };
        const abandon = reason => {
          cleanup(); reject(reason);
          if (!p.pending.delete(id)) { p.waiting.delete(cmd); return; }
          p.late.set(id,still);
          // Cancel before releasing the slot: the host reads both frames in order.
          try { p.output.write(JSON.stringify({ v:1, cancel:id }) + '\n'); } catch { drop(p,'eof'); }
          if (still) releaseCapture(p);
        };
        const abort = () => abandon(signal.reason);
        const timeout = () => { log('command','command-timeout'); abandon(rejected('timeout')); };
        const timer = setTimeout(timeout, Math.max(0,deadline - Date.now()));
        const cmd = { resolve, reject, capture:still, cleanup, send() {
          if (signal?.aborted) return abort();
          if (Date.now() >= deadline) return timeout();
          id = ++p.id;
          const line = `${body},"id":${id}}\n`;
          if (Buffer.byteLength(line) > limit || p.output.writableLength > limit) {
            log('command','overload'); abandon(rejected(still ? 'capture_busy' : 'limit')); return;
          }
          if (still) p.capture = true;
          p.pending.set(id,cmd);
          try { p.output.write(line); } catch { drop(p,'eof'); }
        } };
        signal?.addEventListener('abort',abort,{ once:true });
        if (still && p.capture) p.waiting.add(cmd); else cmd.send();
      });
    },
  };
}

function takeBootstrap() {
  if (process.env.PRIME_NATIVE_BOOTSTRAP_FD !== '3') return null;
  delete process.env.PRIME_NATIVE_BOOTSTRAP_FD;
  return (async () => {
    const input = createReadStream(null, { fd: 3, autoClose: true, highWaterMark: 1024 });
    const timer = setTimeout(() => input.destroy(error()), 5000); timer.unref();
    try {
      let text = '';
      for await (const chunk of input) { text += chunk.toString('ascii'); if (text.length > 1024) throw error(); }
      if (!text.endsWith('\n') || text.trimEnd().includes('\n')) throw error();
      const boot=JSON.parse(text); if (!hex(boot.instance) || boot.instance !== process.env.PRIME_AGENT_GUI_INSTANCE) throw error();
      return boot;
    } finally { clearTimeout(timer); input.destroy(); }
  })();
}
