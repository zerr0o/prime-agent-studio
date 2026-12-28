// The browser of Studio on a server: runs Chromium in a container of its own, without a network, away from the accounts and
// the projects. Studio drives it, and gives it what the pages ask for, through two folders that both containers share:
// lib/browser-chromium.mjs.
import { execFileSync, spawn } from 'node:child_process';
import { mkdir, rm } from 'node:fs/promises';
import { connect, createServer } from 'node:net';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const PROGRAM = '/usr/lib/chromium/chromium';
const PROFILES = '/home/node/profiles';
/** `version`: `156.0.8078.159`. `languages`: those of the user, as `fr-FR,fr,en`. */
export const flagsFor = ({ version, folder, proxy, languages }) => [
  '--headless=new',
  '--remote-debugging-pipe',
  '--no-startup-window',
  '--no-first-run',
  '--no-default-browser-check',
  '--password-store=basic',
  '--disable-gpu',
  '--disable-component-update',
  '--disable-background-networking',
  '--disable-features=Translate,MediaRouter',
  // The user is the one who browses, and a site has nothing to refuse them. Only passkeys are missing: the window that
  // asks for one would open where nobody sees it.
  '--disable-blink-features=AutomationControlled,WebAuth',
  // Its own name says "Headless", which some sites take for a robot.
  `--user-agent=Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${version.split('.')[0]}.0.0.0 Safari/537.36`,
  `--accept-lang=${languages}`,
  // Everything goes through Studio, also what is asked of the server itself: "localhost" is where the agents work.
  `--proxy-server=127.0.0.1:${proxy}`,
  '--proxy-bypass-list=<-loopback>',
  '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
  '--window-size=1280,800',
  // Without it, no image has more pixels than a screen of long ago. Each device then has its own: lib/browser-screen.mjs.
  '--force-device-scale-factor=2',
  `--user-data-dir=${folder}`,
  '--disk-cache-size=100000000',
];

const quiet = (socket) => socket.on('error', () => {});
const tie = (one, other) => {
  for (const [from, to] of [[one, other], [other, one]]) quiet(from).on('close', () => to.destroy()).pipe(to);
};
/** Its first line says what is wanted. What follows is not for here. */
function greet(studio, wanted) {
  let said = Buffer.alloc(0);
  quiet(studio).on('data', function first(data) {
    said = Buffer.concat([said, data]);
    const end = said.indexOf(10);
    if (end < 0) return said.length > 4096 && studio.destroy();
    studio.off('data', first).pause();
    if (said.length > end + 1) studio.unshift(said.subarray(end + 1));
    Promise.try(() => wanted(JSON.parse(said.subarray(0, end)))).catch(() => studio.destroy());
  });
}

async function main(folder) {
  const [given, taken] = [join(folder, 'in'), join(folder, 'out', 'files')];
  const socket = join(folder, 'out', 'host.sock');
  const version = /[\d.]+/.exec(execFileSync(PROGRAM, ['--version']))[0];
  // By profile, until its browser is over.
  const running = new Map();
  let owner = null;

  async function follow(studio, secret) {
    owner = secret;
    studio.on('close', () => (owner = null));
    await rm(taken, { recursive: true, force: true });
    await mkdir(taken);
    let said = '';
    studio.on('data', (data) => {
      const names = (said += data).split('\n');
      said = names.pop();
      // A file that Studio has copied, or that the user has refused.
      for (const name of names) if (/^[\w-]+$/.test(name)) rm(join(taken, name), { force: true }).catch(() => {});
    });
    studio.write('ready\n');
  }
  /** One browser for one profile, for as long as `studio` stays open. */
  async function launch(studio, { profile, proxy, languages, zone }) {
    const before = running.get(profile);
    const over = Promise.withResolvers();
    const mine = { over: over.promise, stop: () => studio.destroy() };
    running.set(profile, mine);
    await before?.over;
    const home = join(PROFILES, profile);
    // Left by a container that was stopped at once. No one else has this profile.
    for (const name of ['SingletonLock', 'SingletonSocket', 'SingletonCookie']) await rm(join(home, name), { force: true });
    // Without a network, this container finds the proxy of Studio in the shared folder.
    const relay = createServer((page) => tie(page, connect(join(given, `proxy-${proxy}.sock`))));
    await new Promise((ready, failed) => relay.once('error', failed).listen(proxy, '127.0.0.1', ready));
    // Its own sandbox needs rights that a container does not have. This container is one, and holds nothing else.
    const chromium = spawn(PROGRAM, ['--no-sandbox', ...flagsFor({ version, folder: home, proxy, languages })], {
      stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'],
      env: { ...process.env, TZ: zone },
    });
    const [orders, news] = [chromium.stdio[3], chromium.stdio[4]].map(quiet);
    studio.pipe(orders, { end: false });
    news.pipe(studio);
    mine.stop = () => {
      // Any other way loses the last cookies. The first zero ends what Studio may have left half said.
      studio.unpipe(orders);
      news.unpipe(studio).resume();
      orders.write('\0{"id":1,"method":"Browser.close"}\0');
      setTimeout(() => chromium.kill('SIGKILL'), 5000).unref();
    };
    for (const event of ['error', 'exit'])
      chromium.once(event, () => {
        relay.close();
        studio.destroy();
        if (running.get(profile) === mine) running.delete(profile);
        over.resolve();
      });
    if (studio.destroyed) mine.stop();
    else studio.once('close', mine.stop);
  }

  await rm(socket, { force: true });
  const server = createServer((studio) =>
    greet(studio, ({ secret, ...wanted }) => {
      // The first one to come is Studio, since no agent runs before it. It stays the only one until it stops.
      if (!owner && !wanted.profile) return follow(studio, secret);
      if (!wanted.profile || secret !== owner) throw new Error('Refused.');
      return launch(studio, wanted);
    }),
  ).listen(socket);
  process.once('SIGTERM', async () => {
    server.close();
    await Promise.all([...running.values()].map(({ stop, over }) => (stop(), over)));
    process.exit();
  });
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main(process.env.PRIME_STUDIO_BROWSER || '/run/browser');
