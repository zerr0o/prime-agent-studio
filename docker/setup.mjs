// Opens Studio to the devices of the user, from the terminal of the server. docker/install.sh ends with it.
//   docker compose exec studio node /app/docker/setup.mjs [fr] [code]
// "code" replaces the access code, which is only shown once.
import { randomInt } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import QRCode from 'qrcode';
import { knownMessage } from '../public/i18n-core.js';

const options = process.argv.slice(2);
const language = options.includes('fr') ? 'fr' : 'en';
const say = (fr, en) => console.log(language === 'fr' ? fr : en);
const show = async (url) => console.log(`\n  ${url}\n\n${await QRCode.toString(url, { type: 'terminal', small: true })}`);

async function api(path, body) {
  const response = await fetch(`http://127.0.0.1:${process.env.PORT || 3088}/api/remote-access${path}`, {
    method: body ? 'POST' : 'GET',
    headers: { 'Content-Type': 'application/json' },
    body: body && JSON.stringify(body),
  });
  const data = await response.json();
  if (!response.ok) throw Object.assign(new Error(data.error), data);
  return data;
}
const revision = async () => (await api('')).revision;
/** Another name in the network, as after a move to another server: what was open has to close first. */
async function close() {
  const { channels, ...access } = await api('/network');
  if (!channels[0].enabled || channels[0].status === 'active') return false;
  await api('/network', { channel: 'https', enabled: false, revision: access.revision });
  return true;
}

/** What only the user can do, on the site of Tailscale. */
async function explain({ message, setupUrl }) {
  if (!setupUrl) return console.log(knownMessage(message, language));
  if (setupUrl.includes('/admin/dns'))
    say(
      '\nSur cette page de Tailscale, activez MagicDNS et HTTPS Certificates :',
      '\nOn this Tailscale page, enable MagicDNS and HTTPS Certificates:',
    );
  else
    say(
      '\nAjoutez ce serveur à votre réseau privé Tailscale, gratuit pour un usage personnel.\nOuvrez ce lien sur votre téléphone ou votre PC, puis connectez-vous :',
      '\nAdd this server to your private Tailscale network, free for personal use.\nOpen this link on your phone or PC, then sign in:',
    );
  await show(setupUrl);
  say('J’attends…', 'Waiting…');
}

say('Connexion à Tailscale…', 'Connecting to Tailscale…');
let access, current, since, shown;
while (!access)
  try {
    access = await api('/network', { channel: 'https', enabled: true, revision: await revision() });
  } catch (error) {
    const what = error.setupUrl || error.message;
    if (what !== current) {
      current = what;
      since = Date.now();
    }
    // Tailscale takes a few seconds to start, and to follow each choice: only what lasts is worth a word.
    if (what !== shown && (error.setupUrl || Date.now() - since > 20000)) {
      if (!error.setupUrl && (await close())) continue;
      await explain(error);
      shown = what;
    }
    await sleep(2000);
  }

let code = access.generatedCode;
if (!code && options.includes('code')) {
  code = String(randomInt(10000000, 100000000));
  await api('/code', { code, confirmation: code, revision: await revision() });
}
say('\nStudio est prêt. Son adresse :', '\nStudio is ready. Its address:');
await show(access.channels[0].url);
if (code)
  say(
    `Code d’accès : ${code}\nNotez-le : il ne sera plus affiché.`,
    `Access code: ${code}\nWrite it down: it will not be shown again.`,
  );
else
  say(
    'Votre code d’accès ne change pas. Pour en avoir un autre :\n  cd /opt/prime-agent-studio && docker compose exec studio node /app/docker/setup.mjs fr code',
    'Your access code stays the same. To get another one:\n  cd /opt/prime-agent-studio && docker compose exec studio node /app/docker/setup.mjs code',
  );
say(
  '\nSur chaque appareil, installez Tailscale (https://tailscale.com/download) avec le même compte,\npuis ouvrez cette adresse. La première ouverture peut prendre une minute.',
  '\nOn each device, install Tailscale (https://tailscale.com/download) with the same account,\nthen open this address. The first time can take a minute.',
);
