import { randomUUID } from 'node:crypto';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** A conversation file, written and read the way the engine does. */
export class SessionFile {
  constructor(file) {
    this.file = file;
    this.entries = readFileSync(file, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line));
  }
  static create(cwd, folder) {
    const id = randomUUID();
    const file = join(folder, `${id}.jsonl`);
    const header = { type: 'session', version: 3, id, timestamp: new Date().toISOString(), cwd };
    writeFileSync(file, JSON.stringify(header) + '\n');
    return new SessionFile(file);
  }
  static open(file) {
    return new SessionFile(file);
  }
  getSessionFile() {
    return this.file;
  }
  getSessionId() {
    return this.entries[0].id;
  }
  getEntries() {
    return this.entries.slice(1);
  }
  appendMessage(message) {
    const last = this.entries.length > 1 ? this.entries.at(-1).id : null;
    const entry = {
      type: 'message',
      id: randomUUID().slice(0, 8),
      parentId: last,
      timestamp: new Date().toISOString(),
      message,
    };
    this.entries.push(entry);
    appendFileSync(this.file, JSON.stringify(entry) + '\n');
  }
  /** The active branch: from the last entry to the first. */
  buildSessionContext() {
    const byId = new Map(this.entries.slice(1).map((entry) => [entry.id, entry]));
    const messages = [];
    for (let entry = this.entries.at(-1); entry; entry = byId.get(entry.parentId))
      if (entry.type === 'message') messages.unshift(entry.message);
    return { messages };
  }
}
