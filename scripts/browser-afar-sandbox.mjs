// The browser of the PC shown on another device, without the Windows application: the real server,
// gateways and interface, made-up conversations, and pages of a Chromium in place of WebView2.
//
//   node scripts/browser-afar-sandbox.mjs      two addresses to open: full control, and reading only
//   AFAR_PORT                                  first of three ports, 3580 by default
import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createLanGateway, hashAccessCode } from '../lib/lan.mjs';
import { createCanvasSandbox } from './canvas-sandbox.mjs';
import { launchStudioBrowser } from './fixtures/browser.mjs';
import { createNativeApp } from './fixtures/native-app.mjs';

export const CODE = '12345678';
const style = `*{box-sizing:border-box}body{margin:0;font:17px/1.5 system-ui;background:#f4f1ea;color:#20302a}main{max-width:760px;margin:auto;padding:16px}
input,textarea,select,button{font:inherit;padding:8px;margin:4px 0}#ball{width:60px;height:60px;border-radius:50%;background:#c4512c}`;
const paragraphs = Array.from({ length: 60 }, (_, i) => `<h2>Paragraphe ${i + 1}</h2><p>La lampe éclaire une table entière sans éblouir. Son bras se règle d’une main.</p>`).join('');
const FILES = { '/rapport.txt': 'Un rapport de la page.', '/lent.bin': null };
const PAGES = {
  '/': `<title>Essai</title><h1>Champs</h1><input id="name" placeholder="Nom"> <input id="secret" type="password"> <input id="price" inputmode="decimal">
<p><textarea id="note" rows="3"></textarea></p><p id="rich" contenteditable style="border:1px solid;padding:8px">Texte riche</p>
<select id="size"><option>Petit</option><optgroup label="Autres"><option value="m">Moyen</option><option disabled>Grand</option></optgroup></select>
<input id="day" type="date" value="2026-12-25"> <input id="tint" type="color" value="#c4512c"> <button id="add" onclick="count.textContent=+count.textContent+1">Ajouter</button> <output id="count">0</output>
<p><a href="/anime">Une page qui bouge</a> <a href="/anime" target="_blank">Dans un nouvel onglet</a></p>${paragraphs}`,
  '/fichiers': `<title>Fichiers</title><h1>Fichiers</h1><p><button id="join" onclick="one.click()">Joindre un fichier</button> <button id="joins" onclick="more.click()">Joindre des photos</button></p>
<input id="one" type="file" hidden onchange="read(this)"><input id="more" type="file" multiple accept="image/*" hidden onchange="read(this)"><pre id="read"></pre>
<p><a id="report" href="/rapport.txt">Le rapport</a> <a id="blank" href="/rapport.txt" target="_blank">Le rapport, ailleurs</a> <a id="slow" href="/lent.bin">Un gros fichier</a></p>
<script>const read=async i=>{document.querySelector('#read').textContent=(await Promise.all([...i.files].map(async f=>f.name+' '+f.size+' '+(await f.text()).slice(0,20)))).join('\\n')}</script>`,
  '/anime': `<title>Ça bouge</title><h1>Ça bouge</h1><div id="ball"></div>${paragraphs}<script>(function f(t){ball.style.transform='translateX('+(150+150*Math.sin(t/500))+'px)';requestAnimationFrame(f)})(0)</script>`,
};

export async function createAfarSandbox({ port = 0, agents = 0, root, ...options } = {}) {
  const folder = root || (await mkdtemp(join(tmpdir(), 'prime-afar-')));
  const browser = await launchStudioBrowser(options);
  const downloads = join(folder, 'telechargements');
  await mkdir(downloads, { recursive: true });
  const app = createNativeApp(browser, downloads);
  const sandbox = await createCanvasSandbox({ root: folder, port, agents, connectNative: app.connectNative });
  const site = createServer((request, response) => {
    const { pathname } = new URL(request.url, 'http://x');
    if (pathname in FILES) {
      response.writeHead(200, { 'content-type': 'application/octet-stream', 'content-disposition': `attachment; filename="${pathname.slice(1)}"` });
      // The second one never ends.
      return FILES[pathname] ? response.end(FILES[pathname]) : response.write('x'.repeat(5000));
    }
    const body = PAGES[pathname];
    response.writeHead(body ? 200 : 404, { 'content-type': 'text/html;charset=utf-8' });
    response.end(`<!doctype html><html lang="fr"><meta name="viewport" content="width=device-width"><style>${style}</style><main>${body || 'Absente'}</main>`);
  });
  await new Promise((done) => site.listen(0, '127.0.0.1', done));
  const salt = randomBytes(16).toString('hex');
  const upstreamPort = Number(new URL(sandbox.url).port);
  const gateways = [];
  for (const readOnly of [false, true]) {
    const config = { readOnly, salt, codeHash: hashAccessCode(CODE, salt) };
    const gateway = createLanGateway({ host: '127.0.0.1', upstreamPort, config });
    await new Promise((done) => gateway.listen(port ? port + 1 + readOnly : 0, '127.0.0.1', done));
    gateways.push(gateway);
  }
  const pc = await (await browser.newContext({ viewport: { width: 1600, height: 1000 }, locale: 'fr-FR' })).newPage();
  await app.attach(pc);
  await pc.goto(sandbox.url);
  await pc.locator('.session-row').first().waitFor();
  const [device, reader] = gateways.map((gateway) => `http://127.0.0.1:${gateway.address().port}`);
  return {
    ...sandbox,
    browser,
    /** Studio in the window of the application. */
    pc,
    /** `setOpen(false)` closes the application; `page(sid)` is the page itself. */
    native: app,
    /** Where its pages download. */
    downloads,
    device,
    reader,
    /** The gateway of `device`, to take its access back. */
    gateway: gateways[0],
    site: `http://127.0.0.1:${site.address().port}`,
    async close() {
      await browser.close();
      for (const server of [...gateways, site]) { server.closeAllConnections(); server.close(); }
      await sandbox.close();
      if (!root) await rm(folder, { recursive: true, force: true, maxRetries: 5 }).catch(() => {});
    },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  for (const name of Object.keys(process.env)) if (/^PRIME_/i.test(name)) delete process.env[name];
  const sandbox = await createAfarSandbox({ port: Number(process.env.AFAR_PORT || 3580), root: resolve('.local/afar-sandbox') });
  console.log(`Full control   ${sandbox.device}   code ${CODE}\nReading only   ${sandbox.reader}   code ${CODE}\nThis PC        ${sandbox.url}\nPage to open   ${sandbox.site}`);
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => void sandbox.close().finally(() => process.exit(0)));
}
