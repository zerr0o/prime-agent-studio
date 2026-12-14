import { formatMessage as tr } from '../public/i18n-core.js';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { open, readdir, realpath, stat } from 'node:fs/promises';
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { HttpError, cwdKey } from './store.mjs';
import { fileURLToPath } from 'node:url';

const exec = promisify(execFile);
const PREVIEW_LIMIT = 512 * 1024;
const DOWNLOAD_LIMIT = 50 * 1024 * 1024;
const IMAGE_DATA_LIMIT = 8 * 1024 * 1024;
const hidden = new Set(['.git', 'node_modules', '.local', '.codex-remote-attachments', '__pycache__']);
// Direct content access stays blocked for version control internals, dependencies
// and caches. Other dot folders (like .local build output, .github or .vscode)
// resolve through the same within-root and protected data checks as any project
// path. They stay hidden from the file browser listing.
const blocked = new Set(['.git', 'node_modules', '.codex-remote-attachments', '__pycache__']);
// Outside-project reads only (see resolveExternalAbsolute): folders, names and
// extensions that hold keys, tokens or credentials. Never a preview target.
const secretFolders = new Set([
  '.ssh',
  '.config',
  '.password-store',
  '.gnupg',
  '.mozilla',
  '.npm',
  'com.primeagent.studio',
  '.aws',
  '.azure',
  '.gcloud',
  '.docker',
  '.kube',
  '.prime',
  '.codex',
  '.claude',
  '.agents',
]);
const secretFiles =
  /^(?:\.env(?:\..*)?|\.netrc|_netrc|\.npmrc|\.pypirc|\.pgpass|\.git-credentials|credentials(?:\..+)?|(?:auth|secrets?|tokens?|service[-_]?account)\.(?:json|ya?ml|toml)|id_[a-z0-9_]+|login data|cookies(?:\.sqlite)?|local state|key4\.db|logins\.json)$/i;
const secretExtensions = new Set([
  '.pem',
  '.key',
  '.pfx',
  '.p12',
  '.jks',
  '.keystore',
  '.ppk',
  '.kdbx',
  '.asc',
  '.gpg',
]);
const imageTypes = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
};
// Types the browser can display from a same-origin stream. Allowlist of
// passive formats only: no text/html, no image/svg+xml, no xml, nothing the
// page could run as code. Served with nosniff and an exact Content-Type, so a
// heavy video, sound or PDF never becomes active content.
const mediaTypes = {
  ...imageTypes,
  '.avif': 'image/avif',
  '.bmp': 'image/bmp',
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.webm': 'video/webm',
  '.ogv': 'video/ogg',
  '.mov': 'video/quicktime',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.wav': 'audio/wav',
  '.flac': 'audio/flac',
  '.ogg': 'audio/ogg',
  '.oga': 'audio/ogg',
  '.opus': 'audio/ogg',
  '.pdf': 'application/pdf',
};
export function mediaTypeFor(path) {
  const mime = mediaTypes[extname(path).toLowerCase()];
  if (!mime) return null;
  return { mime, kind: mime === 'application/pdf' ? 'pdf' : mime.split('/')[0] };
}
// Single byte range of a seekable response. Anything the client sends that is
// not one plain `bytes=a-b` range (other units, multiple ranges, absurd digit
// counts) is ignored and answered with the whole file, as HTTP allows. A real
// but unreachable range answers 416 instead of silently sending other bytes.
export function parseByteRange(header, size) {
  const match = /^bytes=(\d{0,15})-(\d{0,15})$/.exec(typeof header === 'string' ? header.trim() : '');
  if (!match || (!match[1] && !match[2])) return { full: true };
  if (!size) return { unsatisfiable: true };
  let start, end;
  if (match[1]) {
    start = Number(match[1]);
    end = match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
  } else {
    start = Math.max(0, size - Number(match[2]));
    end = size - 1;
  }
  if (start > end || start >= size) return { unsatisfiable: true };
  return { start, end, length: end - start + 1, partial: true };
}
const within = (root, path) => cwdKey(path) === cwdKey(root) || cwdKey(path).startsWith(cwdKey(root) + sep);
// Line and range suffixes of source references: `app.js:12`, `app.js:12:3`,
// `app.js:62-63`, `app.js#L4-L9`. Shared by the native folder reveal; the
// browser copy in public/file-links.js is checked equal by a unit test.
export const LINE_SUFFIX = /(?:#L?\d+(?:[-:]L?\d+)?|:\d+(?:[-:]\d+)?)$/;
const outside = () =>
  Object.assign(new HttpError(403, tr('server.ce_fichier_ne_se_trouve_pas_dans_le_projet')), {
    outside: true,
  });

export function projectPath(value = '') {
  if (typeof value !== 'string' || value.length > 4096 || /[\x00-\x1f:\\]/.test(value) || isAbsolute(value))
    throw new HttpError(400, tr('server.chemin_de_fichier_invalide'));
  const parts = value.split('/');
  if (
    parts.some(
      (part) => part === '..' || part === '.' || blocked.has(part.toLowerCase()) || /[. ]$/.test(part),
    )
  )
    throw new HttpError(403, tr('server.ce_chemin_n_est_pas_accessible_dans_les_fichiers_du_projet'));
  return parts.filter(Boolean).join('/');
}

export function createProjectFiles({ store, protectedRoots = [] }) {
  const protectedPaths = protectedRoots.map((path) => resolve(path));
  const protectedPath = (path) => protectedPaths.some((root) => within(root, path));
  async function target(cwd, input = '', { missing = false } = {}) {
    const project = await store.findProject(cwd);
    const root = await realpath(project.cwd).catch(() => {
      throw new HttpError(404, tr('server.dossier_du_projet_introuvable'));
    });
    const path = projectPath(input),
      absolute = join(root, path);
    let checked = absolute;
    while (true) {
      try {
        const actual = await realpath(checked);
        if (!within(root, actual)) throw new HttpError(403, tr('server.ce_lien_sort_du_projet'));
        projectPath(relative(root, actual).replaceAll('\\', '/'));
        if (protectedPath(actual))
          throw new HttpError(
            403,
            tr('server.ce_dossier_contient_les_donnees_privees_du_moteur_ou_du_studio'),
          );
        break;
      } catch (error) {
        if (error.status) throw error;
        if (!missing || error.code !== 'ENOENT' || checked === root)
          throw new HttpError(404, tr('server.fichier_introuvable'));
        checked = dirname(checked);
      }
    }
    return { root, path, absolute };
  }

  // Project file list used to find a file from its name or the end of its
  // path. Git lists tracked and untracked files while honoring .gitignore, so
  // build outputs (src-tauri/target, dist…) never hide the real match. Other
  // folders fall back to a bounded walk. Built per request, never cached
  // across requests: agents create files and mention them right away. A
  // batch check shares one list for all its references.
  async function fileIndex(root) {
    const files = (await gitFileList(root)) || (await walkFileList(root));
    const byName = new Map();
    for (const path of files.paths) {
      const key = process.platform === 'win32' ? basename(path).toLowerCase() : basename(path);
      if (!byName.has(key)) byName.set(key, []);
      byName.get(key).push(path);
    }
    return { byName, complete: files.complete };
  }
  async function gitFileList(root) {
    try {
      const { stdout } = await exec(
        'git',
        ['--no-optional-locks', '-C', root, 'ls-files', '-z', '--cached', '--others', '--exclude-standard'],
        {
          windowsHide: true,
          shell: false,
          timeout: 10000,
          maxBuffer: 64 * 1024 * 1024,
          env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
        },
      );
      const paths = [...new Set(stdout.split('\0').filter(Boolean))].filter((path) => {
        try {
          return projectPath(path) === path && !protectedPath(join(root, path));
        } catch {
          return false;
        }
      });
      return { paths, complete: true };
    } catch {
      return null;
    }
  }
  async function walkFileList(root) {
    const paths = [],
      folders = [''];
    let visited = 0;
    const deadline = Date.now() + 1800;
    for (let i = 0; i < folders.length; i++) {
      if (Date.now() > deadline || visited > 20000) return { paths, complete: false };
      const dir = folders[i];
      const entries = await readdir(join(root, dir), { withFileTypes: true }).catch(() => []);
      for (const entry of entries) {
        visited++;
        const candidate = [dir, entry.name].filter(Boolean).join('/');
        try {
          projectPath(candidate);
        } catch {
          continue;
        }
        if (protectedPath(join(root, candidate))) continue;
        if (entry.isDirectory()) folders.push(candidate);
        else if (entry.isFile()) paths.push(candidate);
      }
    }
    return { paths, complete: true };
  }

  async function git(root, args) {
    try {
      return (
        await exec('git', ['--no-optional-locks', '--literal-pathspecs', '-C', root, ...args], {
          windowsHide: true,
          shell: false,
          timeout: 10000,
          maxBuffer: 2 * 1024 * 1024,
          env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_PAGER: 'cat' },
        })
      ).stdout;
    } catch (error) {
      if (error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER')
        throw new HttpError(413, tr('server.le_resultat_git_est_trop_volumineux'));
      if (error.killed) throw new HttpError(504, tr('server.git_met_trop_de_temps_a_repondre_reessayez'));
      throw error;
    }
  }

  async function gitRoot(root) {
    try {
      return (await git(root, ['rev-parse', '--show-toplevel'])).trim();
    } catch (error) {
      if (error.status) throw error;
      if (error.code === 'ENOENT') return { reason: tr('server.git_n_est_pas_installe_sur_le_pc') };
      if (/not a git repository/i.test(error.stderr || ''))
        return { reason: tr('server.ce_projet_n_est_pas_un_depot_git') };
      throw new HttpError(409, tr('server.impossible_de_consulter_ce_depot_git'));
    }
  }

  async function readAtAbsolute(absolute, limit) {
    const handle = await open(absolute, 'r').catch(() => {
      throw new HttpError(404, tr('server.fichier_introuvable'));
    });
    try {
      const info = await handle.stat();
      if (!info.isFile()) throw new HttpError(400, tr('server.choisissez_un_fichier'));
      if (info.size > limit)
        throw new HttpError(
          413,
          tr('server.le_fichier_depasse_la_limite_de_mo', { value1: Math.round(limit / 1024 / 1024) }),
        );
      const data = Buffer.alloc(Math.min(info.size + 1, limit + 1));
      let length = 0;
      while (length < data.length) {
        const { bytesRead } = await handle.read(data, length, data.length - length, length);
        if (!bytesRead) break;
        length += bytesRead;
      }
      if (length > limit) throw new HttpError(413, tr('server.le_fichier_a_grandi_pendant_sa_lecture'));
      const after = await handle.stat();
      if (after.size !== info.size || after.mtimeMs !== info.mtimeMs || length !== info.size)
        throw new HttpError(409, tr('server.le_fichier_a_change_pendant_sa_lecture_reessayez'));
      return { data: data.subarray(0, length), size: info.size, modifiedAt: info.mtime.toISOString() };
    } finally {
      await handle.close();
    }
  }

  async function read(cwd, path, limit) {
    const found = await target(cwd, path);
    const file = await readAtAbsolute(found.absolute, limit);
    return { ...found, ...file };
  }

  // The range and length describe the same open handle used by the stream.
  // Only passive formats go inline. Everything else is an attachment.
  async function openStreamAtAbsolute(absolute, displayPath, { download = false } = {}) {
    const media = mediaTypeFor(displayPath);
    if (!download && !media)
      throw new HttpError(415, tr('server.apercu_indisponible_pour_ce_type_de_fichier'));
    const handle = await open(absolute, 'r').catch(() => {
      throw new HttpError(404, tr('server.fichier_introuvable'));
    });
    try {
      const info = await handle.stat();
      if (!info.isFile()) throw new HttpError(400, tr('server.choisissez_un_fichier'));
      return {
        handle,
        size: info.size,
        modifiedAt: info.mtime,
        name: basename(displayPath),
        download,
        mime: download ? 'application/octet-stream' : media.mime,
        kind: download ? 'download' : media.kind,
      };
    } catch (error) {
      await handle.close();
      throw error;
    }
  }

  // A cut multi-byte character at the preview boundary must not make a text
  // file look binary: drop at most the trailing incomplete character.
  function decodeHead(data, truncated) {
    const decoder = new TextDecoder('utf-8', { fatal: true });
    for (let drop = 0; drop <= (truncated ? 3 : 0) && drop <= data.length; drop++)
      try {
        return decoder.decode(data.subarray(0, data.length - drop));
      } catch {
        /* Retry without the character cut by the preview limit. */
      }
    return undefined;
  }

  // Bounded preview of one validated file: at most PREVIEW_LIMIT bytes are
  // read, whatever its size. Video, sound, PDF and large images are never
  // loaded in memory; the payload carries the seekable stream URL instead.
  async function previewAtAbsolute(absolute, displayPath, links) {
    const handle = await open(absolute, 'r').catch(() => {
      throw new HttpError(404, tr('server.fichier_introuvable'));
    });
    let info, head;
    try {
      info = await handle.stat();
      if (!info.isFile()) throw new HttpError(400, tr('server.choisissez_un_fichier'));
      const wanted = Math.min(info.size, PREVIEW_LIMIT);
      head = Buffer.alloc(wanted);
      let length = 0;
      while (length < wanted) {
        const { bytesRead } = await handle.read(head, length, wanted - length, length);
        if (!bytesRead) break;
        length += bytesRead;
      }
      head = head.subarray(0, length);
    } finally {
      await handle.close();
    }
    const base = {
      path: displayPath,
      size: info.size,
      modifiedAt: info.mtime.toISOString(),
      download: { name: basename(displayPath), url: links.download },
    };
    const media = mediaTypeFor(displayPath);
    if (media) {
      const payload = {
        ...base,
        type: { image: 'image', pdf: 'pdf' }[media.kind] || 'media',
        media: { kind: media.kind, mime: media.mime, url: links.media },
      };
      // Small images keep the inline data URL the viewer already displays.
      // Without it the payload stays playable through `media.url`; the message
      // only serves a viewer that cannot stream.
      if (media.kind !== 'image' || info.size > IMAGE_DATA_LIMIT)
        return { ...payload, message: tr('server.apercu_indisponible_pour_ce_type_de_fichier') };
      const file = await readAtAbsolute(absolute, IMAGE_DATA_LIMIT);
      return { ...payload, image: `data:${media.mime};base64,${file.data.toString('base64')}` };
    }
    const truncated = info.size > head.length;
    const text = decodeHead(head, truncated);
    if (text === undefined || text.includes('\0'))
      return {
        ...base,
        type: truncated ? 'large' : 'binary',
        message: truncated
          ? tr('server.fichier_trop_volumineux_pour_l_apercu_utilisez_ouvrir_pour_le_co')
          : tr('server.apercu_indisponible_pour_ce_type_de_fichier'),
      };
    return {
      ...base,
      type: 'text',
      text,
      ...(truncated ? { truncated: true, previewBytes: Buffer.byteLength(text) } : {}),
    };
  }

  // Preview payload links. Both routes re-check the reference on every
  // request: a URL is a plain reference, never a capability token.
  const projectLinks = (cwd, path) => {
    const query = new URLSearchParams({ cwd: cwd || '', path }).toString();
    return {
      media: `/api/project-files/media?${query}`,
      download: `/api/project-files/download?${query}`,
    };
  };
  const externalLinks = (cwd, absolute) => {
    const query = new URLSearchParams({ cwd: cwd || '', reference: absolute }).toString();
    return {
      media: `/api/file-previews/external/media?${query}`,
      download: `/api/file-previews/external/media?${query}&download=1`,
    };
  };

  const isDriveAbsolute = (value) => /^[a-zA-Z]:\//.test(value);
  const hasAlternateStream = (value) => {
    const withoutDrive = isDriveAbsolute(value) ? value.slice(3) : value;
    return withoutDrive.includes(':');
  };
  const invalidExternalReference = () =>
    new HttpError(400, tr('server.reference_de_fichier_invalide'));

  // Exact explicit outside file only: absolute local path, file:/// URL or
  // ../ relative reference. No basename search, no directory listing.
  async function resolveExternalAbsolute(cwd, reference, basePath = '') {
    if (
      typeof reference !== 'string' ||
      !reference.trim() ||
      reference.length > 4096 ||
      /[\x00-\x1f]/.test(reference)
    )
      throw invalidExternalReference();
    const { root } = await target(cwd);
    let input = reference.trim();
    let fromFileUrl = false;
    if (/^file:/i.test(input)) {
      let url;
      try {
        url = new URL(input);
      } catch {
        throw invalidExternalReference();
      }
      if (url.protocol.toLowerCase() !== 'file:') throw invalidExternalReference();
      if (url.hostname && url.hostname !== 'localhost') throw invalidExternalReference();
      try {
        input = fileURLToPath(url);
      } catch {
        throw invalidExternalReference();
      }
      fromFileUrl = true;
    } else {
      try {
        input = decodeURIComponent(input);
      } catch {
        // A literal percent sign can be part of a file name.
      }
    }
    input = input.replace(LINE_SUFFIX, '').replaceAll('\\', '/');
    if (/^\/[a-zA-Z]:\//.test(input)) input = input.slice(1);
    if (input.startsWith('//')) throw invalidExternalReference();
    if (/^[a-zA-Z][\w+.-]*:/.test(input) && !isDriveAbsolute(input)) throw invalidExternalReference();
    if (/^[a-zA-Z]:($|[^/])/.test(input)) throw invalidExternalReference();
    if (hasAlternateStream(input)) throw invalidExternalReference();
    let base = '';
    if (typeof basePath === 'string' && basePath) {
      const clean = projectPath(basePath);
      base = dirname(clean);
      if (base === '.') base = '';
    }
    let candidate;
    if (fromFileUrl || isDriveAbsolute(input)) {
      const isAbs = isDriveAbsolute(input) || input.startsWith('/') || isAbsolute(input);
      if (!isAbs) throw invalidExternalReference();
      candidate = resolve(input);
    } else if (process.platform !== 'win32' && input.startsWith('/')) {
      candidate = resolve(input);
    } else if (/(^|\/)\.\.(\/|$)/.test(input)) {
      candidate = resolve(root, base, input);
    } else {
      throw invalidExternalReference();
    }
    if (within(root, candidate)) throw invalidExternalReference();
    let actual;
    try {
      actual = await realpath(candidate);
    } catch {
      throw new HttpError(404, tr('server.fichier_introuvable'));
    }
    if (within(root, actual)) throw invalidExternalReference();
    if (protectedPath(actual))
      throw new HttpError(
        403,
        tr('server.ce_dossier_contient_les_donnees_privees_du_moteur_ou_du_studio'),
      );
    const parts = actual.split(/[\\/]/);
    if (parts.some((part) => blocked.has(part.toLowerCase()) || /[. ]$/.test(part)))
      throw new HttpError(
        403,
        tr('server.ce_chemin_n_est_pas_accessible_dans_les_fichiers_du_projet'),
      );
    // Outside the project, a conversation link points at a document, an image
    // or a media file. Key material and credential stores stay unreadable
    // through every outside route (preview, stream and download alike), even
    // for an authenticated remote client.
    if (
      parts.some((part) => secretFolders.has(part.toLowerCase())) ||
      secretFiles.test(parts.at(-1) || '') ||
      secretExtensions.has(extname(actual).toLowerCase())
    )
      throw new HttpError(
        403,
        tr('server.ce_dossier_contient_les_donnees_privees_du_moteur_ou_du_studio'),
      );
    if (!(await stat(actual).catch(() => null))?.isFile())
      throw new HttpError(400, tr('server.choisissez_un_fichier'));
    return { root, absolute: actual };
  }

  return {
    async image(cwd, reference, basePath = '') {
      const resolved = await this.resolveReference(cwd, reference, basePath);
      if (!resolved.path)
        throw new HttpError(
          409,
          tr('server.indiquez_le_chemin_du_document_dans_le_projet_pour_le_retrouver'),
        );
      const type = imageTypes[extname(resolved.path).toLowerCase()];
      if (!type) throw new HttpError(415, tr('images.unsupported'));
      const file = await read(cwd, resolved.path, IMAGE_DATA_LIMIT);
      return { data: file.data, type };
    },
    async localDirectory(cwd, path) {
      const found = await target(cwd, path);
      if (!(await stat(found.absolute)).isDirectory())
        throw new HttpError(400, tr('server.choisissez_un_dossier'));
      const actual = await realpath(found.absolute);
      if (!within(found.root, actual) || protectedPath(actual))
        throw new HttpError(403, tr('server.ce_fichier_ne_se_trouve_pas_dans_le_projet'));
      projectPath(relative(found.root, actual).replaceAll('\\', '/'));
      return actual;
    },
    async localFile(cwd, path) {
      const found = await target(cwd, path);
      if (!(await stat(found.absolute)).isFile())
        throw new HttpError(400, tr('server.choisissez_un_fichier'));
      const actual = await realpath(found.absolute);
      if (!within(found.root, actual) || protectedPath(actual))
        throw new HttpError(403, tr('server.ce_fichier_ne_se_trouve_pas_dans_le_projet'));
      projectPath(relative(found.root, actual).replaceAll('\\', '/'));
      return actual;
    },
    // `index` lets a batch share one project file list (see checkReferences).
    async resolveReference(cwd, reference, basePath = '', { index } = {}) {
      if (
        typeof reference !== 'string' ||
        !reference.trim() ||
        reference.length > 4096 ||
        /[\x00-\x1f]/.test(reference)
      )
        throw new HttpError(400, tr('server.reference_de_fichier_invalide'));
      const { root } = await target(cwd);
      let input = reference.trim();
      if (/^file:/i.test(input)) {
        const url = new URL(input);
        if (url.hostname && url.hostname !== 'localhost') throw outside();
        input = fileURLToPath(url);
      } else {
        try {
          input = decodeURIComponent(input);
        } catch {
          // Not URL-encoded: a literal percent sign can be part of a file name.
        }
      }
      input = input.replace(LINE_SUFFIX, '').replaceAll('\\', '/');
      if (process.platform === 'win32' && /^\/[a-z]:\//i.test(input)) input = input.slice(1);
      if (/^[a-z][\w+.-]*:/i.test(input) && !/^[a-z]:\//i.test(input))
        throw new HttpError(400, tr('server.reference_de_fichier_invalide'));
      // On Windows a single leading slash is never a real absolute path:
      // agents use it for the project root (`/public/app.js`).
      const rootRelative = process.platform === 'win32' && /^\/(?!\/)/.test(input);
      const base = basePath && !rootRelative ? dirname(projectPath(basePath)) : '';
      const absolute = resolve(root, base, rootRelative ? input.slice(1) : input);
      if (!within(root, absolute)) throw outside();
      const path = relative(root, absolute).replaceAll('\\', '/');
      try {
        await this.localFile(cwd, path);
        return { path };
      } catch (error) {
        if (error.status === 400) {
          // An existing directory resolves as a folder, never as a document.
          try {
            await this.localDirectory(cwd, path);
            return { path, directory: true };
          } catch {
            throw error;
          }
        }
        // Explicit absolute or parent-relative paths are never guessed.
        if (error.status !== 404 || isAbsolute(input) || /(^|\/)\.\.(\/|$)/.test(input)) throw error;
      }
      // A file name or the end of a path ("src/app.js" for "web/src/app.js")
      // is searched in the project file list; only real matches are returned.
      const wanted = input.replace(/^(?:\.\/)+/, '').replace(/\/+$/, '');
      const fold = (value) => (process.platform === 'win32' ? value.toLowerCase() : value);
      const suffix = fold('/' + wanted);
      const files = await (index ? index(root) : fileIndex(root));
      const matches = [];
      for (const candidate of files.byName.get(fold(basename(wanted))) || []) {
        if (!fold('/' + candidate).endsWith(suffix)) continue;
        try {
          await this.localFile(cwd, candidate);
        } catch {
          continue;
        }
        matches.push({ path: candidate });
        if (matches.length >= 20)
          throw new HttpError(
            409,
            tr('server.plusieurs_fichiers_portent_ce_nom_indiquez_leur_chemin_dans_le_pr'),
          );
      }
      if (!matches.length)
        throw files.complete
          ? new HttpError(404, tr('server.document_introuvable_dans_ce_projet'))
          : new HttpError(409, tr('server.indiquez_le_chemin_du_document_dans_le_projet_pour_le_retrouver'));
      return matches.length === 1 ? matches[0] : { matches };
    },
    // Batch status for the references of a rendered message: only real,
    // readable targets become links. Outside paths are never probed.
    async checkReferences(cwd, references, basePath = '') {
      if (!Array.isArray(references) || references.length > 50)
        throw new HttpError(400, tr('server.reference_de_fichier_invalide'));
      const results = [];
      let shared;
      const index = (root) => (shared ??= fileIndex(root));
      for (const reference of references) {
        let status;
        try {
          const found = await this.resolveReference(cwd, reference, basePath, { index });
          status = found.matches ? 'ambiguous' : found.directory ? 'directory' : 'file';
        } catch (error) {
          // An unexpected failure keeps the link (the viewer explains it), as
          // does a search that could not decide (too many matches, huge folder).
          if (!error.status) status = 'unknown';
          else if (error.outside) status = 'outside';
          else if (error.status === 403) status = 'blocked';
          else if (error.status === 400) status = 'invalid';
          else if (error.status === 409) status = 'ambiguous';
          else status = 'missing';
        }
        results.push({ reference, status });
      }
      return { results };
    },
    async list(cwd, path = '', offset = 0) {
      if (!Number.isSafeInteger(offset) || offset < 0) throw new HttpError(400, tr('server.page_invalide'));
      const found = await target(cwd, path);
      if (!(await stat(found.absolute)).isDirectory())
        throw new HttpError(400, tr('server.choisissez_un_dossier'));
      const entries = (await readdir(found.absolute, { withFileTypes: true }))
        .filter(
          (entry) =>
            !hidden.has(entry.name.toLowerCase()) &&
            !protectedPath(join(found.absolute, entry.name)) &&
            (entry.isDirectory() || entry.isFile()),
        )
        .sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name));
      return {
        path: found.path,
        total: entries.length,
        nextOffset: offset + 100 < entries.length ? offset + 100 : null,
        entries: entries.slice(offset, offset + 100).map((entry) => ({
          name: entry.name,
          path: [found.path, entry.name].filter(Boolean).join('/'),
          directory: entry.isDirectory(),
        })),
      };
    },
    async preview(cwd, path) {
      const found = await target(cwd, path);
      return previewAtAbsolute(found.absolute, found.path, projectLinks(cwd, found.path));
    },
    async externalPreview(cwd, reference, basePath = '', options = {}) {
      if (options?.allowOutsideProject !== true)
        throw new HttpError(403, tr('server.ce_lien_sort_du_projet'));
      const found = await resolveExternalAbsolute(cwd, reference, basePath);
      return {
        ...(await previewAtAbsolute(found.absolute, found.absolute, externalLinks(cwd, found.absolute))),
        path: found.absolute,
        absolutePath: found.absolute,
        external: true,
      };
    },
    // Seekable response of a project file: inline media or, with
    // `download: true`, the attachment fallback for any other format.
    async stream(cwd, path, options = {}) {
      const found = await target(cwd, path);
      return openStreamAtAbsolute(found.absolute, found.path, options);
    },
    // Same seekable response for an exact outside reference, under the same
    // outside-preview setting as externalPreview.
    async externalStream(cwd, reference, basePath = '', options = {}) {
      if (options?.allowOutsideProject !== true)
        throw new HttpError(403, tr('server.ce_lien_sort_du_projet'));
      const found = await resolveExternalAbsolute(cwd, reference, basePath);
      return openStreamAtAbsolute(found.absolute, found.absolute, options);
    },
    // Real absolute path of an exact outside file, for a local native open.
    // Same setting and same checks as externalPreview (realpath, outside the
    // project, protected roots, blocked and credential paths, regular file).
    async externalFile(cwd, reference, basePath = '', options = {}) {
      if (options?.allowOutsideProject !== true)
        throw new HttpError(403, tr('server.ce_lien_sort_du_projet'));
      return (await resolveExternalAbsolute(cwd, reference, basePath)).absolute;
    },
    // In-process bytes of a project file, capped at DOWNLOAD_LIMIT. HTTP
    // downloads use the uncapped `stream` path instead.
    async download(cwd, path) {
      const file = await read(cwd, path, DOWNLOAD_LIMIT);
      return { data: file.data, name: basename(file.path) };
    },
    async changes(cwd) {
      const { root } = await target(cwd);
      const repository = await gitRoot(root);
      if (typeof repository !== 'string') return { git: false, ...repository, entries: [] };
      const prefix = relative(repository, root).replaceAll('\\', '/');
      const toProject = (path) =>
        prefix ? (path.startsWith(prefix + '/') ? path.slice(prefix.length + 1) : null) : path;
      const raw = (
        await git(root, ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--', '.'])
      ).split('\0');
      const entries = [];
      for (let i = 0; i < raw.length; i++) {
        if (!raw[i]) continue;
        const status = raw[i].slice(0, 2),
          path = toProject(raw[i].slice(3));
        const previousPath = /[RC]/.test(status) ? toProject(raw[++i] || '') : undefined;
        if (path === null) continue;
        if (protectedPath(join(root, path))) continue;
        try {
          projectPath(path);
          if (previousPath) projectPath(previousPath);
        } catch {
          continue;
        }
        entries.push({
          path,
          status,
          previousPath,
          staged: ![' ', '?'].includes(status[0]),
          untracked: status === '??',
          deleted: status.includes('D'),
        });
      }
      let branch = (await git(root, ['rev-parse', '--abbrev-ref', 'HEAD']).catch(() => '')).trim();
      if (!branch || branch === 'HEAD')
        branch = (
          await git(root, ['symbolic-ref', '--short', 'HEAD']).catch(() => tr('server.head_detachee'))
        ).trim();
      return {
        git: true,
        branch,
        entries: entries.slice(0, 1000),
        total: entries.length,
        truncated: entries.length > 1000,
      };
    },
    async diff(cwd, path) {
      const { root } = await target(cwd, path, { missing: true });
      const changes = await this.changes(cwd);
      const change = changes.entries.find((entry) => entry.path === path);
      if (!change)
        throw new HttpError(404, tr('server.cette_modification_n_est_plus_presente_actualisez_la_liste'));
      const hasHead = await git(root, ['rev-parse', '--verify', 'HEAD']).then(
        () => true,
        () => false,
      );
      if (change.untracked || !hasHead) {
        if (change.deleted)
          return { path, text: '', message: tr('server.fichier_supprime_dans_un_depot_sans_commit') };
        const preview = await this.preview(cwd, path);
        // A bounded preview of a huge new file would make a misleading patch.
        if (preview.type !== 'text' || preview.truncated)
          return {
            path,
            text: '',
            message: tr('server.le_contenu_de_ce_fichier_ne_peut_pas_etre_affiche_en_diff'),
          };
        const lines = preview.text.split('\n');
        if (lines.at(-1) === '') lines.pop();
        return {
          path,
          text: `--- /dev/null\n+++ b/${path}\n@@ -0,0 +1,${lines.length} @@\n${lines.map((line) => '+' + line).join('\n')}`,
          newFile: true,
        };
      }
      if (change.previousPath) await target(cwd, change.previousPath, { missing: true });
      const text = await git(root, [
        'diff',
        '--no-ext-diff',
        '--no-textconv',
        '--no-color',
        '--no-renames',
        '--unified=3',
        'HEAD',
        '--',
        path,
        ...(change.previousPath ? [change.previousPath] : []),
      ]);
      return {
        path,
        text,
        message: text
          ? undefined
          : tr('server.le_contenu_final_est_identique_a_head_des_changements_peuvent_en'),
      };
    },
  };
}
