// A Studio on a server, with its browser: the real server, its gateway and its interface, and a real Chromium, started here
// instead of in its container.
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { Duplex } from 'node:stream';
import { flagsFor } from '../../docker/browser.mjs';
import { createChromium } from '../../lib/browser-chromium.mjs';
import { createLanGateway, hashAccessCode } from '../../lib/lan.mjs';
import { createCanvasSandbox } from '../canvas-sandbox.mjs';

export const CODE = '12345678';
const CHROMIUM = [
  process.env.PRIME_STUDIO_TEST_CHROMIUM,
  '/usr/bin/chromium',
  '/usr/bin/google-chrome',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
].find((path) => path && existsSync(path));

function here(folder) {
  const running = new Set();
  return {
    given: join(folder, 'given'),
    taken: join(folder, 'taken'),
    forget: (name) => void rm(join(folder, 'taken', name), { force: true }),
    async watch(changed) {
      await mkdir(join(folder, 'taken'), { recursive: true });
      changed(true);
    },
    open(profile, proxy, { languages, zone }) {
      const flags = flagsFor({ version: '150', folder: join(folder, profile), proxy, languages });
      const chromium = spawn(CHROMIUM, [...flags, ...(process.platform === 'linux' ? ['--no-sandbox'] : [])], {
        stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'],
        env: { ...process.env, TZ: zone },
        windowsHide: true,
      });
      const door = Duplex.from({ writable: chromium.stdio[3], readable: chromium.stdio[4] });
      running.add(chromium);
      door.on('error', () => {}).on('close', () => chromium.kill());
      chromium.on('exit', () => (running.delete(chromium), door.destroy()));
      return door;
    },
    close() {
      for (const chromium of running) chromium.kill();
    },
  };
}

/** `pages`: what a site of this machine answers, by address. */
export async function createServerBrowser({ root, pages, port = 0, ...options }) {
  const chromium = createChromium({
    link: here(join(root, 'chromium')),
    downloads: join(root, 'downloads'),
    memory: join(root, 'habits.json'),
    field: readFile(new URL('../../src-tauri/src/native_field.js', import.meta.url), 'utf8'),
    patience: 1500,
  });
  const { connectNative } = chromium;
  const epochs = new Map();
  let native;
  chromium.connectNative = (heard) => {
    native = connectNative(heard);
    const { call } = native;
    native.call = (op, tab, epoch, ...more) => {
      if (op === 'open') epochs.set(tab, epoch);
      return call(op, tab, epoch, ...more);
    };
    return native;
  };
  const sandbox = await createCanvasSandbox({ root, port, chromium, desktop: false, ...options });
  const site = createServer((request, response) => {
    const page = pages[new URL(request.url, 'http://x').pathname];
    if (typeof page === 'function') return page(request, response);
    response.writeHead(page ? 200 : 404, { 'content-type': 'text/html; charset=utf-8' });
    response.end(page || 'nothing');
  });
  await new Promise((done) => site.listen(0, '127.0.0.1', done));
  const salt = randomBytes(16).toString('hex');
  const config = { readOnly: false, salt, codeHash: hashAccessCode(CODE, salt) };
  const gateway = createLanGateway({ host: '127.0.0.1', upstreamPort: Number(new URL(sandbox.url).port), config });
  await new Promise((done) => gateway.listen(port ? port + 1 : 0, '127.0.0.1', done));
  return {
    ...sandbox,
    /** Asks the page itself, as nothing of Studio does. */
    async read(sid, expression) {
      const { activeTab } = sandbox.app.browserManager.state(sid);
      const { result } = await native.call('cdp', activeTab, epochs.get(activeTab), { method: 'Runtime.evaluate', params: { expression, returnByValue: true } });
      return result.value;
    },
    /** Where a device goes. */
    device: `http://127.0.0.1:${gateway.address().port}`,
    site: `http://127.0.0.1:${site.address().port}`,
    async close() {
      for (const server of [gateway, site]) {
        server.closeAllConnections();
        server.close();
      }
      await sandbox.close();
    },
  };
}
