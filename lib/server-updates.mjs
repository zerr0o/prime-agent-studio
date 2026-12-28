import { formatMessage as tr } from '../public/i18n-core.js';
import { access, readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { compareSemver } from './remote-updates.mjs';
import { HttpError } from './store.mjs';

const CHECKED_FOR = 5 * 60 * 1000;
const SILENT_FOR = 60 * 1000;
const WORKING = ['queued', 'downloading', 'waiting', 'installing'];
// The ones that docker/update.sh names. The others come from Docker or from the new version.
const REASONS = {
  disk: () => tr('updates.server_disk'),
  stopped: () => tr('updates.server_interrupted'),
};

/**
 * The updates of a Studio that runs in a container. It cannot replace itself, and its agents must never reach
 * Docker, which commands the whole server. The container "updater" of compose.yaml does it: docker/update.sh.
 * Studio only leaves an empty request in the folder that they share, and reads there what the updater says.
 */
export function createServerUpdates({
  installedVersion,
  // Of the application itself, for the news of a version.
  releases,
  image = process.env.PRIME_STUDIO_IMAGE || '',
  build = process.env.PRIME_STUDIO_BUILD || '',
  folder = process.env.PRIME_STUDIO_UPDATES || '',
  fetchImpl = fetch,
  now = Date.now,
}) {
  const [, name, tag] = /^ghcr\.io\/([\w./-]+):([\w.-]+)$/.exec(image) || [];
  const request = join(folder, 'request', 'now');
  let published = null,
    checkedAt = 0,
    failed = false,
    flight;

  async function ask(url, headers) {
    const response = await fetchImpl(url, { headers, signal: AbortSignal.timeout(15000) });
    if (!response.ok) throw new Error(`${url}: ${response.status}`);
    return response.json();
  }
  /** What Docker would download now, as .github/workflows/docker-image.yml describes it. */
  async function look() {
    const { token } = await ask(`https://ghcr.io/token?scope=repository:${name}:pull`);
    const { annotations } = await ask(`https://ghcr.io/v2/${name}/manifests/${tag}`, {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.oci.image.index.v1+json',
    });
    return {
      version: annotations['org.opencontainers.image.version'],
      build: annotations['prime-agent-studio.build'],
    };
  }
  async function check(force) {
    if (!force && now() - checkedAt < CHECKED_FOR) return;
    flight ||= look()
      .then(
        (found) => {
          published = found;
          failed = false;
        },
        () => {
          failed = true;
        },
      )
      .finally(() => {
        checkedAt = now();
        flight = undefined;
      });
    await flight;
  }

  const silence = (file) =>
    stat(join(folder, file)).then(
      ({ mtimeMs }) => now() - mtimeMs,
      () => Infinity,
    );
  async function updater() {
    if (!folder || (await silence('alive')) > SILENT_FOR) return { alive: false, status: null };
    if (await access(request).then(() => true, () => false)) return { alive: true, status: { step: 'queued' } };
    let status = await readFile(join(folder, 'status.json'), 'utf8')
      .then(JSON.parse)
      .catch(() => null);
    // It touches this file as long as it works: a restart of the server has cut it.
    if (WORKING.includes(status?.step) && (await silence('status.json')) > SILENT_FOR)
      status = { step: 'failed', detail: 'stopped' };
    return { alive: true, status };
  }

  async function metadata({ force = false } = {}) {
    const [release, { alive, status }] = await Promise.all([
      releases.metadata({ force }),
      updater(),
      name && check(force),
    ]);
    // Without an image, Studio was started from its source files.
    const latest = name ? published : release.published;
    return {
      ...release,
      published: latest && {
        version: latest.version,
        notes: release.published?.version === latest.version ? release.published.notes : '',
      },
      // The same version can come back in a newer image, for its system or its installation.
      newer: !!latest && (name ? latest.build !== build : compareSemver(latest.version, installedVersion) === 1),
      ...(name && {
        checkedAt: new Date(checkedAt).toISOString(),
        metaError: failed ? tr('server.mise_a_jour_indisponible_verifiez_votre_connexion') : '',
      }),
      desktop: { alive },
      request: status && { status: status.step, detail: REASONS[status.detail]?.() ?? String(status.detail || '') },
    };
  }

  async function requestUpdate(body) {
    if (body?.confirmed !== true) throw new HttpError(400, tr('server.demande_de_mise_a_jour_invalide'));
    const { newer, desktop, request: current } = await metadata();
    if (!desktop.alive) throw new HttpError(503, tr('updates.server_no_updater'));
    if (WORKING.includes(current?.status)) throw new HttpError(409, tr('server.demande_deja_en_cours'));
    if (!newer) throw new HttpError(409, tr('server.application_deja_a_jour'));
    await writeFile(request, '');
    return { queued: true };
  }

  return { metadata, requestUpdate };
}
