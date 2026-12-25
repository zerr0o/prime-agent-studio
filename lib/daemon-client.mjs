import { randomUUID } from 'node:crypto';
import { createConnection } from 'node:net';
import { StringDecoder } from 'node:string_decoder';

// Client of Prime Agent's documented daemon protocol v7: one JSON object per
// line over a Unix socket or a Windows named pipe. It has no engine import, so
// the Rust engine needs no JavaScript package.
// https://github.com/PrimeIntellect-ai/prime-agent/blob/v0.10.10/docs/frontend-contract.md
export const DAEMON_PROTOCOL = Object.freeze({ name: 'prime-agent.daemon', version: 7 });
const MAX_FRAME = 64 * 1024 * 1024;

export class DaemonClient {
  protocolClientId = `prime-studio:${randomUUID()}`;
  requestId = 0;
  hello = null;
  #socket = null;
  #pending = new Map();
  #messages = new Set();
  #closes = new Set();
  #helloWaiters = new Set();

  constructor(socketPath) {
    this.socketPath = socketPath;
  }

  supportsServerCapability(name) {
    return this.hello?.serverCapabilities?.includes(name) === true;
  }

  onMessage(listener) {
    this.#messages.add(listener);
    return () => this.#messages.delete(listener);
  }

  /** Called once, with the reason, when the daemon side ends the connection. */
  onClose(listener) {
    this.#closes.add(listener);
    return () => this.#closes.delete(listener);
  }

  connect(timeout = 3000) {
    if (this.#socket) throw new Error('The daemon client is already connected.');
    return new Promise((resolve, reject) => {
      const socket = (this.#socket = createConnection(this.socketPath));
      const timer = setTimeout(() => socket.destroy(new Error('The daemon did not accept the connection.')), timeout);
      let failure = null;
      let connected = false;
      socket.once('connect', () => {
        connected = true;
        clearTimeout(timer);
        resolve();
      });
      socket.on('error', (error) => (failure = error));
      socket.once('close', () => {
        clearTimeout(timer);
        const error = failure || new Error('The daemon closed the connection.');
        if (!connected) reject(error);
        this.#ended(error, connected);
      });
      this.#read(socket);
    });
  }

  waitForHello(timeout = 3000) {
    if (this.hello) return Promise.resolve(this.hello);
    if (!this.#socket) return Promise.reject(new Error('The daemon client is not connected.'));
    return new Promise((resolve, reject) => {
      const waiter = { resolve, reject };
      waiter.timer = setTimeout(() => {
        this.#helloWaiters.delete(waiter);
        reject(new Error('The daemon did not send its greeting.'));
      }, timeout);
      this.#helloWaiters.add(waiter);
    });
  }

  /** Resolves with the daemon response, success or not. timeout 0 waits for the connection's lifetime. */
  async request(command, timeout = 30000) {
    await this.waitForHello();
    if (!this.#socket) throw new Error('The daemon client is not connected.');
    const id = `studio_${++this.requestId}`;
    return new Promise((resolve, reject) => {
      const entry = { resolve, reject };
      if (timeout)
        entry.timer = setTimeout(() => {
          this.#pending.delete(id);
          reject(new Error(`The daemon did not answer "${command.type}" in time.`));
        }, timeout);
      this.#pending.set(id, entry);
      this.#socket.write(
        JSON.stringify({
          type: 'command',
          id,
          protocol: DAEMON_PROTOCOL,
          clientId: this.protocolClientId,
          command: { ...command, id },
        }) + '\n',
      );
    });
  }

  /** Same request, but a refusal becomes an error and only the data comes back. */
  async call(command, timeout) {
    const response = await this.request(command, timeout);
    if (response.success) return response.data;
    throw Object.assign(new Error(response.error || `The daemon refused "${command.type}".`), {
      code: response.errorInfo?.code,
    });
  }

  close() {
    this.#closes.clear();
    this.#socket?.destroy();
    this.#ended(new Error('The daemon client was closed.'), false);
  }

  #ended(error, notify) {
    this.#socket = null;
    for (const entry of [...this.#pending.values(), ...this.#helloWaiters]) {
      clearTimeout(entry.timer);
      entry.reject(error);
    }
    this.#pending.clear();
    this.#helloWaiters.clear();
    if (!notify) return;
    const listeners = [...this.#closes];
    this.#closes.clear();
    for (const listener of listeners) listener(error);
  }

  #read(socket) {
    const decoder = new StringDecoder('utf8');
    let parts = [];
    let size = 0;
    socket.on('data', (chunk) => {
      let text = decoder.write(chunk);
      for (let end; (end = text.indexOf('\n')) !== -1; text = text.slice(end + 1)) {
        parts.push(text.slice(0, end));
        const line = parts.join('');
        parts = [];
        size = 0;
        if (line.trim()) this.#receive(line);
      }
      if (!text) return;
      parts.push(text);
      if ((size += text.length) > MAX_FRAME) socket.destroy(new Error('A daemon message exceeds the read limit.'));
    });
  }

  #receive(line) {
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      return;
    }
    if (message?.type === 'daemon_hello') {
      this.hello = message;
      for (const waiter of this.#helloWaiters) {
        clearTimeout(waiter.timer);
        waiter.resolve(message);
      }
      this.#helloWaiters.clear();
    } else if (message?.type === 'response' && this.#pending.has(message.id)) {
      const entry = this.#pending.get(message.id);
      this.#pending.delete(message.id);
      clearTimeout(entry.timer);
      entry.resolve(message);
      return;
    }
    for (const listener of this.#messages) {
      try {
        listener(message);
      } catch {
        // One observer never interrupts the stream of the others.
      }
    }
  }
}
