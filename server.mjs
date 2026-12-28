import { formatMessage as tr, requestLanguage } from './public/i18n-core.js';
import { wakeUpNotice } from './public/agent-messages.js';
import { createVoice } from './lib/voice.mjs';
import { createVotes } from './lib/votes.mjs';
import { createCanvasStore } from './lib/canvas-store.mjs';
import { createMetrics, metricsProjectId } from './lib/metrics.mjs';
import { createServer } from 'node:http';
import { isModelAvailabilityError } from './lib/model-availability.mjs';
import { readFile, stat, mkdir } from 'node:fs/promises';
import { lstatSync, readFileSync } from 'node:fs';
import { dirname, join, resolve, extname, sep } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { isDirectInvocation } from './scripts/launcher-common.mjs';
import { createHash, randomUUID } from 'node:crypto';
import { createStore, HttpError, validateDirectory, cwdKey, validId } from './lib/store.mjs';
import { parseHistoryLimit, pageHistoryMessages } from './lib/history-page.mjs';
import { findMediaImage, mediaHistoryMessages } from './lib/media-history.mjs';
import { createWorktrees } from './lib/worktrees.mjs';
import { createWorktreeRoutes } from './lib/worktree-routes.mjs';
import { createAgentRuntime } from './lib/agent.mjs';
import { createRemoteNetwork } from './lib/remote-network.mjs';
import { createRemoteAccess } from './lib/remote-access.mjs';
import { createPublicApiAccess } from './lib/public-api-access.mjs';
import { generateOpenApi } from './lib/public-api-contract.mjs';
import { createPublicApi, isPublicApiPath, isPublicApiAdminPath, publicApiError } from './lib/public-api.mjs';
import { createRemoteUpdates } from './lib/remote-updates.mjs';
import { createServerUpdates } from './lib/server-updates.mjs';
import { tailscaleSetupUrl, tailscaleSignInUrl } from './lib/tailscale-https.mjs';
import { createModelConfigStore } from './lib/model-config.mjs';
import { createPersonalInstructions } from './lib/personal-instructions.mjs';
import { createModelDefaultsStore } from './lib/model-defaults.mjs';
import { createEngineSettingsStore } from './lib/engine-settings.mjs';
import { createSubagentDefaultsStore } from './lib/subagent-defaults.mjs';
import { validPolicy } from './runtime/subagent-policy.mjs';
import { validSkills } from './public/skill-selection.js';
import { directoryForReference, openDirectory } from './lib/open-directory.mjs';
import { openTerminal } from './lib/open-terminal.mjs';
import { createDirectoryPicker } from './lib/pick-directory.mjs';
import { createMcpService } from './lib/mcp-service.mjs';
import { createProviderService } from './lib/provider-service.mjs';
import { announcedGoal } from './lib/goal.mjs';
import {
  createCommandService,
  parseCommand,
  parseInlineSkills,
  parseMultiSkillCommand,
  validateCommand,
} from './lib/commands.mjs';
import { expandInlineSkillMessage, expandMultiSkillMessage } from './lib/skill-expansion.mjs';
import { createLiveMessages, routeLiveMessages } from './lib/live-messages.mjs';
import { createLiveSessionClient } from './lib/live-session-client.mjs';
import { createConversationSettings, thinkingLevels } from './lib/conversation-settings.mjs';
import { createDesktopNotifications } from './lib/desktop-notifications.mjs';
import { createWakeUps } from './lib/wake-ups.mjs';
import { createPushService } from './lib/push.mjs';
import { validateImages, imageBodyLimit } from './lib/images.mjs';
import { createFileStore, validateFiles, appendFileMessage, splitFileMessage } from './lib/files.mjs';
import { createProjectFiles, mediaTypeFor, parseByteRange } from './lib/project-files.mjs';
import { createFilePreviewSettings } from './lib/file-preview-settings.mjs';
import { openFile as openLocalFile, fileLaunchMode } from './lib/open-file.mjs';
import { createRunEvents } from './lib/run-events.mjs';
import { runFile as runLocalFile } from './lib/run-file.mjs';
import { createSessionInspector } from './lib/session-inspector.mjs';
import { sanitizeInspectorForReadOnly } from './lib/lan.mjs';
import { createKnowledge } from './lib/knowledge.mjs';
import { createRoadmapService } from './lib/roadmap.mjs';
import { getStudioMachineId } from './lib/studio-identity.mjs';
import { createRoadmapBridge, createRoadmapCallerResolver } from './lib/roadmap-bridge.mjs';
import { createRoadmapRoutes } from './lib/roadmap-routes.mjs';
import { createRoadmapSessionResolver } from './lib/roadmap-session.mjs';
import { createComputerUseManager, modelSupportsImages } from './lib/computer-use.mjs';
import { createSessionGate } from './lib/session-creation.mjs';
import { createStudioBrowser } from './lib/browser-studio.mjs';
import { chromiumBeside, createChromium } from './lib/browser-chromium.mjs';
import { createFreePages } from './lib/browser-free.mjs';
import { createComputerUseBridge } from './lib/computer-use-bridge.mjs';
import { createProjectArchives } from './lib/project-archives.mjs';
import { createConversationSync } from './lib/conversation-sync.mjs';
import { alignGit } from './lib/git-align.mjs';
import { createProjectGit } from './lib/project-git.mjs';
import { createProjectGitSuggest, SUGGEST_TIMEOUT_MS } from './lib/project-git-suggest.mjs';
import { readSpawnEdges } from './lib/spawn-ledger.mjs';
import { promisify } from 'node:util';
import { pipeline } from 'node:stream/promises';
import { gzip } from 'node:zlib';
import { forgetGitHead } from './lib/git-head.mjs';

const ROOT = dirname(fileURLToPath(import.meta.url));
const OPENAPI_DOCUMENT = JSON.stringify(generateOpenApi(), null, 2) + '\n';
const VERSION = JSON.parse(await readFile(new URL('./package.json', import.meta.url), 'utf8')).version;
// Without a desktop, as on a server, nothing can show a file or a folder.
const HAS_DESKTOP =
  ['win32', 'darwin'].includes(process.platform) || !!(process.env.DISPLAY || process.env.WAYLAND_DISPLAY);
// Retired external providers (removed subscription engines, e.g. the Gemini
// subscription). Old JSONL transcripts stay readable via store.history, but
// starting a native run on a retired model id (gemini/...: never the native
// google/... ids) or resuming a session whose header names a retired provider
// is rejected with no fallback and no writes.
const RETIRED_PROVIDER_IDS = new Set(['gemini']);
function isRetiredProviderModel(id) {
  if (typeof id !== 'string' || !id) return false;
  return RETIRED_PROVIDER_IDS.has(id.split('/', 1)[0].toLowerCase());
}
function retiredProviderError() {
  const error = new HttpError(410, 'Retired provider: start a new session with a native model.');
  error.code = 'retired_provider';
  return error;
}
// highlight.js extra languages: explicit allowlist only, never an arbitrary
// path. Mirrors HIGHLIGHT_EXTRA_LANGUAGES in public/code-highlight.js.
const HLJS_EXTRA_FILES = {
  powershell: 'powershell.min.js',
  dos: 'dos.min.js',
  dockerfile: 'dockerfile.min.js',
  cmake: 'cmake.min.js',
  nginx: 'nginx.min.js',
  properties: 'properties.min.js',
};
function hljsExtraFile(path) {
  const name = path.slice('/vendor/hljs-'.length, -'.js'.length);
  if (!Object.hasOwn(HLJS_EXTRA_FILES, name)) throw new HttpError(404, tr('server.fichier_introuvable'));
  return join(ROOT, 'node_modules', '@highlightjs', 'cdn-assets', 'es', 'languages', HLJS_EXTRA_FILES[name]);
}
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.webmanifest': 'application/manifest+json',
};
const publicRun = ({
  id,
  sessionId,
  cwd,
  status,
  startedAt,
  endedAt,
  error,
  model,
  thinking,
  allowQuestions,
  sharedMemories,
  interactions,
  prompt,
  worktreeId,
  projectCwd,
  computerUse,
  browser,
  quota,
  budget,
  goal,
  commands,
}) => {
  const { text, attachments } = splitFileMessage(prompt);
  return {
    id,
    sessionId,
    cwd,
    status,
    startedAt,
    endedAt,
    error,
    model,
    thinking,
    allowQuestions: !!allowQuestions,
    sharedMemories: sharedMemories === true,
    interactions: interactions || [],
    prompt: text,
    attachments,
    ...(typeof worktreeId === 'string' && worktreeId ? { worktreeId } : {}),
    ...(typeof projectCwd === 'string' && projectCwd ? { projectCwd } : {}),
    ...(computerUse === undefined ? {} : { computerUse: !!computerUse }),
    ...(browser ? { browser: true } : {}),
    ...(quota ? { quota } : {}),
    ...(budget ? { budget } : {}),
    ...(goal ? { goal } : {}),
    commands: commands || [],
  };
};

async function readBody(req) {
  if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || ''))
    throw new HttpError(415, tr('server.un_corps_json_est_requis'));
  let length = 0;
  const chunks = [];
  for await (const chunk of req) {
    length += chunk.length;
    if (length > imageBodyLimit(req.url.split('?')[0]))
      throw new HttpError(413, tr('server.la_demande_depasse_la_taille_autorisee'));
    chunks.push(chunk);
  }
  try {
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!body || Array.isArray(body) || typeof body !== 'object') throw new Error();
    if (length > 512 * 1024 && !body.images?.length && !body.files?.length)
      throw new HttpError(413, tr('server.la_demande_depasse_512_ko'));
    return body;
  } catch (error) {
    if (error.status) throw error;
    throw new HttpError(400, tr('server.la_demande_json_est_invalide'));
  }
}
function json(res, status, value) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(value));
}
function sendImage(res, method, image) {
  res.writeHead(200, {
    'Content-Type': image.type,
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'no-store',
    'Content-Length': image.data.length,
  });
  return res.end(method === 'HEAD' ? undefined : image.data);
}
const attachmentName = (name) =>
  `filename="file"; filename*=UTF-8''${encodeURIComponent(name.toWellFormed()).replace(/['()*]/g, (value) => '%' + value.charCodeAt(0).toString(16))}`;
// Seekable response for file preview and download: HEAD, one byte range and a
// byte-exact 206 without ever loading the file in memory, so a video, a sound
// or a PDF of any size plays and seeks. The bytes come from the file handle
// that passed the project checks. Inline responses carry an allowlisted
// passive Content-Type with nosniff (never HTML or SVG), so same-origin media
// cannot run code; framing is opened to this origin only, for the PDF viewer.
async function sendFileStream(req, res, method, file) {
  try {
    const modified = file.modifiedAt?.getTime?.();
    const lastModified = Number.isFinite(modified) ? file.modifiedAt.toUTCString() : null;
    // No entity tag is served, so a conditional range can only match this
    // exact date. Any other If-Range (stale date, ETag) gets the whole file
    // instead of bytes taken from a file that changed meanwhile.
    const stale = req.headers['if-range'] && req.headers['if-range'] !== lastModified;
    const range = stale ? { full: true } : parseByteRange(req.headers.range, file.size);
    const headers = {
      'Content-Type': file.mime,
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'no-store',
      ...(lastModified ? { 'Last-Modified': lastModified } : {}),
      'X-Content-Type-Options': 'nosniff',
      'Content-Disposition': `${file.download ? 'attachment' : 'inline'}; ${attachmentName(file.name)}`,
      ...(file.download
        ? {}
        : { 'X-Frame-Options': 'SAMEORIGIN', 'Content-Security-Policy': "frame-ancestors 'self'" }),
    };
    if (range.unsatisfiable) {
      res.writeHead(416, { ...headers, 'Content-Range': `bytes */${file.size}`, 'Content-Length': 0 });
      return res.end();
    }
    const start = range.partial ? range.start : 0;
    const end = range.partial ? range.end : Math.max(file.size - 1, 0);
    const length = range.partial ? range.length : file.size;
    res.writeHead(range.partial ? 206 : 200, {
      ...headers,
      'Content-Length': length,
      ...(range.partial ? { 'Content-Range': `bytes ${start}-${end}/${file.size}` } : {}),
    });
    if (method === 'HEAD' || !length) return res.end();
    await pipeline(file.handle.createReadStream({ start, end, autoClose: false }), res);
  } finally {
    await file.handle.close().catch(() => {});
  }
}
// /api/history only: async gzip of large JSON payloads when the client accepts
// it. Small payloads, errors, auth/host rejections and every other route keep
// the plain json() path byte-identical: no ETag, no cache, no content change.
const HISTORY_GZIP_MIN_BYTES = 2048;
// What a page draws at once. Of a run that weighs more, it only needs the end: the saved conversation
// has the rest.
const REPLAY_PIECE = 256 * 1024;
const gzipAsync = promisify(gzip);
function acceptsGzip(value) {
  if (typeof value !== 'string' || !value) return false;
  let star = 0;
  for (const part of value.split(',')) {
    const [name, ...params] = part.split(';').map((item) => item.trim().toLowerCase());
    let quality = 1;
    for (const param of params)
      if (param.startsWith('q=')) {
        const parsed = Number(param.slice(2));
        quality = Number.isFinite(parsed) ? parsed : 0;
      }
    if (name === 'gzip') return quality > 0;
    if (name === '*') star = quality;
  }
  return star > 0;
}
async function historyJson(req, res, status, value) {
  const raw = JSON.stringify(value);
  const headers = {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    Vary: 'Accept-Encoding',
  };
  // Compress BEFORE writeHead: a gzip failure still reaches the server catch
  // with clean headers instead of a committed partial response.
  if (
    status === 200 &&
    Buffer.byteLength(raw) >= HISTORY_GZIP_MIN_BYTES &&
    acceptsGzip(req.headers['accept-encoding'])
  ) {
    const body = await gzipAsync(raw);
    if (res.destroyed) return;
    res.writeHead(status, { ...headers, 'Content-Encoding': 'gzip' });
    res.end(body);
    return;
  }
  if (res.destroyed) return;
  res.writeHead(status, headers);
  res.end(raw);
}
const peerOf = (req) => req.socket.remoteAddress?.replace(/^::ffff:/, '');
/** In a container, the address by which the machine that runs it comes in. */
function containerHost() {
  try {
    const routes = readFileSync('/proc/net/route', 'utf8').split('\n').map((line) => line.split('\t'));
    return Buffer.from(routes.find(([, to]) => to === '00000000')[2], 'hex').reverse().join('.');
  } catch {
    return null;
  }
}
const packedFiles = new Map();
/** A file of the interface, which weighs 3 MB in all: compressed, and not sent again to a device that has it. */
async function sendInterfaceFile(req, res, method, file, edit = (body) => body) {
  const type =
    MIME[extname(file)] ||
    (extname(file) === '.mjs' ? 'text/javascript; charset=utf-8' : 'application/octet-stream');
  let body = edit(await readFile(file));
  // Of its content, so that an update is seen whatever the date and the size of the file.
  const tag = `W/"${createHash('sha256').update(body).digest('base64url')}"`;
  const headers = { 'Content-Type': type, 'Cache-Control': 'no-cache', ETag: tag, Vary: 'Accept-Encoding' };
  if (req.headers['if-none-match'] === tag) {
    res.writeHead(304, headers);
    return res.end();
  }
  if (/^text\//.test(type) && acceptsGzip(req.headers['accept-encoding'])) {
    const known = packedFiles.get(file);
    const packed = known?.tag === tag ? known : { tag, body: await gzipAsync(body) };
    packedFiles.set(file, packed);
    body = packed.body;
    headers['Content-Encoding'] = 'gzip';
  }
  res.writeHead(200, { ...headers, 'Content-Length': body.length });
  res.end(method === 'HEAD' ? undefined : body);
}

export function createApp(options = {}) {
  const agentHome =
    options.agentHome || process.env.PRIME_AGENT_CODING_AGENT_DIR || join(homedir(), '.prime', 'agent');
  const sessionDir = options.sessionDir || process.env.PRIME_AGENT_SESSION_DIR || join(agentHome, 'sessions');
  const dataDir = options.dataDir || process.env.PRIME_AGENT_GUI_DATA_DIR || join(ROOT, '.local');
  const initialCwd = options.initialCwd || process.env.PRIME_AGENT_GUI_INITIAL_CWD || ROOT;
  const desktop = options.desktop ?? HAS_DESKTOP;
  // The Studio of a server has its own icons: the same phone can hold it beside the one of a PC.
  const icons = desktop ? join(ROOT, 'assets') : join(ROOT, 'docker', 'icons');
  // In its container, all addresses: compose.yaml publishes the port for the machine itself only.
  const address =
    options.address || (process.platform !== 'win32' && process.env.PRIME_STUDIO_LISTEN) || '127.0.0.1';
  const voice = createVoice({ dataDir, agentHome, ...options.voice });
  const store =
    options.store ||
    createStore({
      sessionDir,
      dataDir,
      onSessionArchived: sid =>
        Promise.all([
          browser.manager.close(sid),
          runtime.freeSessions?.((held) => held.sessionId === sid),
          wakeUps.pause(({ sessionId }) => sessionId === sid),
        ]),
      initialCwd,
    });
  const votes = createVotes(dataDir);
  const canvasStore = createCanvasStore(dataDir);
  // Unreadable, the layout never keeps the Studio from opening.
  const canvasHead = () => canvasStore.head().catch(() => null);
  const metrics = createMetrics({
    votes,
    dataDir,
    sessionDir,
    artifactDir: join(agentHome, 'session-artifacts'),
    resolveProject: (cwd) => store.knowledgeProject(cwd),
  });
  const worktrees =
    options.worktrees ||
    createWorktrees({
      dataDir,
      isBusy: (paths) =>
        [...runs.values()].some(
          (run) =>
            (run.status === 'running' || run.status === 'stopping') &&
            (Array.isArray(paths) ? paths : []).some((candidate) => {
              try {
                return cwdKey(run.cwd) === cwdKey(candidate);
              } catch {
                return false;
              }
            }),
        ),
    });
  const fileStore = createFileStore(join(dataDir, 'attachments'));
  const remoteAccess = createRemoteAccess({ dataDir });
  const publicApiAccess = options.publicApiAccess || createPublicApiAccess({ dataDir });
  let remoteUpdates = createRemoteUpdates({
    dataDir,
    installedVersion: VERSION,
    getActiveRuns: () => activeRuns().length,
  });
  if (!desktop)
    remoteUpdates = createServerUpdates({
      installedVersion: VERSION,
      releases: remoteUpdates,
      ...options.serverUpdates,
    });
  const remoteNetwork = createRemoteNetwork({
    access: remoteAccess,
    publicApiAccess,
    upstreamPort: () => server.address()?.port,
    ...options.networkOptions,
  });
  const subagentDefaults = createSubagentDefaultsStore({ dataDir });
  const runs = new Map(),
    sessionLocks = new Set();
  const eventProjections = new WeakMap();
  const streamWire = (res, item, wire) =>
    eventProjections.has(res)
      ? `id: ${item.seq}\ndata: ${JSON.stringify(eventProjections.get(res)(item))}\n\n`
      : wire;
  const desktopNotifications = createDesktopNotifications();
  const pushService = options.pushService || createPushService({ dataDir });
  const studioPreferences = async () => {
    try {
      const prefs = await store.getStudioPreferences?.();
      if (prefs && typeof prefs === 'object') return prefs;
    } catch {}
    return {
      allowQuestionsByDefault: true,
      askBeforeNewDomain: false,
      agentSessionCreation: 'allow',
      computerBackend: 'native',
      computerModel: '',
      computerThinking: '',
      revision: 0,
    };
  };
  const roadmap =
    options.roadmap ||
    createRoadmapService({
      resolveProject: (cwd) => store.knowledgeProject(cwd),
      getMachineId: () => getStudioMachineId(dataDir),
      onChange: () => syncSoon(2000),
    });
  const sessionGate = createSessionGate({ store, runs, pushEvent });
  const readEdges = options.readInspectorEdges || (() => readSpawnEdges(agentHome, sessionDir));
  const roadmapBridge =
    options.roadmapBridge ||
    createRoadmapBridge({
      authorizeSession: sessionGate.authorize,
      service: roadmap,
      resolveCaller: createRoadmapCallerResolver({
        getRuns: () => [...runs.values()],
        store,
        agentHome,
        sessionDir,
        readEdges,
      }),
      isOwnerActive: (id) => runs.get(id)?.status === 'running',
    });
  const roadmapSession = createRoadmapSessionResolver({
    store,
    agentHome,
    sessionDir,
    readEdges,
  });
  // Computer Use: opt-in real desktop lease, one shared controller. Never
  // cancels agent runs: disable/stop only clear desktop input. Tests inject
  // options.computer, options.computerBridge or options.computerDriver.
  const computer =
    options.computer ||
    createComputerUseManager({
      ...(options.computerDriver ? { createDriver: options.computerDriver, isSupported: true } : {}),
    });
  const computerIdentity = createRoadmapCallerResolver({
    getRuns: () => [...runs.values()],
    store,
    agentHome,
    sessionDir,
    readEdges,
    includeModel: true,
  });
  // On a server, for want of the Windows application.
  const chromium =
    options.chromium ||
    (!desktop && process.env.PRIME_STUDIO_BROWSER
      ? createChromium({
          link: chromiumBeside(process.env.PRIME_STUDIO_BROWSER),
          downloads: join(homedir(), 'Downloads'),
          memory: join(dataDir, 'browser-habits.json'),
          field: readFile(join(ROOT, 'src-tauri', 'src', 'native_field.js'), 'utf8'),
        })
      : undefined);
  const browser = createStudioBrowser({ store, runs, pushEvent, chromium, askBeforeNewDomain: async () => (await store.getStudioPreferences?.())?.askBeforeNewDomain === true, connectNative: options.connectNative, freePages: createFreePages(join(dataDir, 'independent-browsers.json')), uploadsFolder: join(dataDir, 'browser-uploads'), openDirectory: options.openDirectory || openDirectory, protectedPorts: () => [server.address()?.port, ...remoteNetwork.listenerPorts(), 9222, 9223].filter(Boolean) });
  const computerBridge =
    options.computerBridge ||
    createComputerUseBridge({
      manager: computer,
      browserTool: browser.tool,
      resolveCaller: async (identity) => {
        const caller = await computerIdentity(identity);
        return {
          ...caller,
          imageCapable: caller.agentId ? modelSupportsImages(caller.model, await models()) : false,
        };
      },
      isOwnerActive: (id) => runs.get(id)?.status === 'running',
    });
  const withComputerFlag = (run) => {
    let computerUse = false;
    try {
      computerUse = computer.status({ runId: run.id, sessionId: run.sessionId }).enabled === true;
    } catch {
      computerUse = false;
    }
    return { ...publicRun(run), computerUse };
  };
  // .pastudio portable archives (v1; LAN gateway allows full control, blocks consultation).
  // getCatalog injects the destination catalog for effective-model finalization
  // (source historical if configured+usable, else destination default if
  // configured+usable). No credentials are read here; models() already returns
  // the sanitized catalog + configuredProviders + default.
  const projectArchives =
    options.projectArchives ||
    createProjectArchives({ store, roadmap, sessionDir, dataDir, agentHome, getCatalog: () => models() });
  // R2 conversation sync (LAN gateway allows full control, blocks consultation).
  const conversationSync =
    options.conversationSync ||
    createConversationSync({
      dataDir,
      sessionDir,
      store,
      isSessionActive: (id) => activeRuns().some((run) => run.sessionId === id),
    });
  async function scheduledSync() {
    try {
      const current = await conversationSync.status();
      if (!closing && current.configured && !current.running) await conversationSync.run();
    } catch {}
  }
  const readSyncTimers = new Map();
  // Roadmap edits are sent shortly after they happen, and an open Roadmap
  // pulls other PCs' changes at most once a minute, instead of every 5 minutes.
  let syncSoonTimer = null,
    lastSyncSoon = 0;
  function syncSoon(delay, minInterval = 0) {
    if (closing || syncSoonTimer || Date.now() - lastSyncSoon < minInterval) return;
    syncSoonTimer = setTimeout(() => {
      syncSoonTimer = null;
      lastSyncSoon = Date.now();
      void scheduledSync();
    }, delay);
    syncSoonTimer.unref();
  }
  const syncStartup = setTimeout(scheduledSync, 15000);
  const syncTimer = setInterval(scheduledSync, 5 * 60000);
  syncStartup.unref();
  syncTimer.unref();
  // Also a turn of its own: the settings of the conversation apply, and the user can stop it.
  const wakeUps = createWakeUps({
    dataDir,
    manage: (request) => runtime.manageWakeUp(request),
    busy: (id) => cleaning() || sessionLocks.has(id) || conversationSettings.busy(id),
    async wake(sessionId) {
      const saved = await store.history(sessionId).catch((error) => {
        if (error.status !== 404) throw error;
      });
      const browserLanguage = [...runs.values()].findLast((run) => run.sessionId === sessionId)?.browserLanguage;
      if (saved)
        await startRun({ cwd: saved.cwd, sessionId, message: '' }, { browserLanguage, wakeUp: true });
      return !!saved;
    },
    onFailure: ({ sessionId, cwd }) => announceEnd({ id: randomUUID(), sessionId, cwd, status: 'failed' }),
  });
  async function readRawArchive(req) {
    const type = String(req.headers['content-type'] || '');
    if (!/^application\/octet-stream(?:\s*;|$)/i.test(type))
      throw new HttpError(415, tr('server.un_corps_json_est_requis'));
    const declared = Number(req.headers['content-length']);
    if (Number.isFinite(declared) && declared > 128 * 1024 * 1024)
      throw new HttpError(413, tr('server.la_demande_depasse_la_taille_autorisee'));
    const chunks = [];
    let length = 0;
    for await (const chunk of req) {
      length += chunk.length;
      if (length > 128 * 1024 * 1024 + 1)
        throw new HttpError(413, tr('server.la_demande_depasse_la_taille_autorisee'));
      chunks.push(chunk);
    }
    if (!length) throw new HttpError(400, tr('server.la_demande_json_est_invalide'));
    return Buffer.concat(chunks);
  }
  const runtime =
    options.runtime ||
    createAgentRuntime({
      agentHome,
      sessionDir,
      cliPath: process.env.PRIME_AGENT_CLI,
      kernelRoot: process.env.PRIME_AGENT_GUI_KERNEL_ROOT,
      subagentPolicyFile: subagentDefaults.file,
      metricsDir: metrics.rawDir,
      knowledge: { dataDir },
      roadmap: { config: roadmapBridge.config },
      // The agents of the Rust engine reach the browser without the bridge of the extensions.
      browserTool: (action, sessionId, params, signal) => {
        const run = [...runs.values()].find((run) => run.sessionId === sessionId && run.status === 'running');
        return browser.tool(action, { ownerId: run?.id, rootSessionId: sessionId }, params, signal);
      },
      showPage: chromium && browser.show,
      computerTool: desktop && ((...args) => computerBridge.call(...args)),
      openConversation,
      onSessionWoken: (session) => void followSession(session),
      onWakeUps: wakeUps.note,
      computer: { config: computerBridge.config },
    });
  const modelConfig = options.modelConfig || createModelConfigStore({ agentHome });
  const personalInstructions = createPersonalInstructions({ agentHome });
  const modelDefaults = options.modelDefaults || createModelDefaultsStore({ agentHome });
  const engineSettings = options.engineSettings || createEngineSettingsStore({ agentHome, dataDir });
  // The desktop holds a delete-on-close file from admission through uv exit.
  // Check synchronously at the point of admission, not before async validation.
  const desktopRoot = options.desktopRoot ?? process.env.PRIME_STUDIO_DESKTOP_DATA_ROOT;
  const cleaning = () => !!desktopRoot && !!lstatSync(join(desktopRoot, 'engine/storage.lock'), { throwIfNoEntry: false });
  const mcp =
    options.mcp || createMcpService({ agentHome, cleaning, enginePython: runtime.enginePython });
  const directoryPicker = options.directoryPicker || createDirectoryPicker();
  const providers =
    options.providers ||
    createProviderService({
      agentHome,
      isBusy: () => activeRuns().length > 0,
      onChanged: () => invalidateModels(),
    });
  const projectFiles = createProjectFiles({ store, protectedRoots: [agentHome, sessionDir, dataDir] });
  const filePreviewSettings = options.filePreviewSettings || createFilePreviewSettings({ dataDir });
  const isTaskFilesCwd = (value) => {
    try {
      if (typeof value !== 'string' || !value || !worktrees?.managedRoot) return false;
      const r = cwdKey(worktrees.managedRoot);
      const c = cwdKey(resolve(String(value)));
      return c === r || c.startsWith(r + sep);
    } catch {
      return false;
    }
  };
  const missingWorktree = (message) =>
    Object.assign(new HttpError(404, message), { code: 'worktree_missing' });
  async function resolveWorktreeFileRoot(cwd) {
    if (typeof cwd !== 'string' || !cwd) {
      const err = new HttpError(400, 'Worktree path must be an absolute path.');
      err.code = 'worktree_invalid';
      throw err;
    }
    const found =
      typeof worktrees.findByPath === 'function'
        ? await worktrees.findByPath({ path: cwd }).catch(() => null)
        : null;
    if (!found) {
      throw missingWorktree('Task worktree not found.');
    }
    const detail = await worktrees.inspect({ id: found.id }).catch(() => null);
    if (!detail || detail.orphaned || !detail.worktree || !detail.task) {
      throw missingWorktree('Task worktree is orphaned.');
    }
    try {
      if (cwdKey(detail.worktree.path) !== cwdKey(cwd)) {
        throw missingWorktree('Task worktree path mismatch.');
      }
    } catch (error) {
      if (error?.status) throw error;
      throw missingWorktree('Task worktree path mismatch.');
    }
    await store.findProject(detail.worktree.projectCwd);
    return detail.worktree.path;
  }
  const worktreeFileStore = {
    findProject: async (cwd) => {
      if (isTaskFilesCwd(cwd)) {
        const taskPath = await resolveWorktreeFileRoot(cwd);
        return { cwd: taskPath };
      }
      return store.findProject(cwd);
    },
  };
  const taskProjectFiles = createProjectFiles({
    store: worktreeFileStore,
    protectedRoots: [agentHome, sessionDir],
  });
  const filesFor = (cwd) => (isTaskFilesCwd(cwd) ? taskProjectFiles : projectFiles);
  const projectGit =
    options.projectGit ||
    createProjectGit({
      store,
      filesFor,
      dataDir,
      // Files context can point at a verified managed task worktree: route
      // every Git API through the same verified root, never ad-hoc paths.
      resolveProject: async (cwd) => worktreeFileStore.findProject(cwd),
      protectedRoots: [agentHome, sessionDir, dataDir],
    });
  async function runSuggestModel({ system, user }) {
    // Suggestions use the default model, like a new conversation.
    const model = (await modelDefaults.get().catch(() => null))?.mainModel?.trim();
    if (!model || !runtime.complete) throw new HttpError(409, tr('git.suggest_no_model'));
    const text = await runtime
      .complete({ system, user, model, timeout: SUGGEST_TIMEOUT_MS })
      .catch(({ message }) => console.error(`[git-suggest] ${message}`));
    if (!text) throw new HttpError(502, tr('git.suggest_failed'));
    return text;
  }
  const projectGitSuggest =
    options.projectGitSuggest ||
    createProjectGitSuggest({
      store,
      filesFor,
      // Same verified root as the other Git APIs (registered or task).
      resolveProject: async (cwd) => worktreeFileStore.findProject(cwd),
    });
  const knowledge = options.knowledge || createKnowledge({ store, dataDir, agentHome, sessionDir });
  const liveClient = (endpoint) => (endpoint ? createLiveSessionClient({ ...endpoint }) : null);
  const inspector = createSessionInspector({
    store,
    agentHome,
    sessionDir,
    getRun: (id) => [...runs.values()].findLast((run) => run.sessionId === id),
    getClient: () => {
      if (options.inspectorClient) return options.inspectorClient;
      const endpoint = runtime.getLiveEndpoint?.();
      return liveClient(endpoint);
    },
    readEdges,
  });
  const commands = options.commands || createCommandService({ readNative: runtime.listCommands });
  const getClient = () => {
    if (options.liveClient) return options.liveClient;
    const endpoint = runtime.getLiveEndpoint?.();
    return liveClient(endpoint);
  };
  const conversationSettings = createConversationSettings({
    store,
    getRuns: () => [...runs.values()],
    getModels: () => models(),
    getClient,
  });
  const liveMessages = createLiveMessages({
    fileStore,
    getCatalog: (context) => commands.list(context),
    validateMessage: async (message, context) => {
      if (parseCommand(message) || parseInlineSkills(message).length > 0)
        validateCommand(message, await commands.list(context), {
          attachments: context.attachments,
        });
    },
    getRuns: () => [...runs.values()],
    getClient,
  });
  const roadmapRoutes = createRoadmapRoutes({
    service: roadmap,
    bridge: roadmapBridge,
    store,
    startRun,
    liveMessages,
    getRuns: () => [...runs.values()],
  });
  let closing = false;
  let statusCache,
    modelCache,
    modelRefreshing = false,
    modelPending = false,
    statusPending = false,
    statusAt = 0,
    modelsAt = 0;
  // Short-lived overview single-flight: concurrent bootstrap/overview hits
  // share one in-flight scan instead of multiplying them. Cleared on
  // settle, so later reads still see fresh data (store.mjs untouched).
  let overviewFlight = null;
  async function overviewSingleFlight() {
    if (!overviewFlight)
      overviewFlight = store.overview().finally(() => {
        overviewFlight = null;
      });
    return overviewFlight;
  }
  // Trace only slow/stalled runtime discovery. No user data or error payloads.
  // A small throttle prevents retrying clients from filling server.log.
  const discoveryLogged = new Map();
  async function traceDiscovery(stage, work) {
    const started = Date.now();
    const log = (outcome) => {
      const key = `${stage}:${outcome}`;
      if (Date.now() - (discoveryLogged.get(key) || 0) < 30000) return;
      discoveryLogged.set(key, Date.now());
      console.log(
        `[startup] ${new Date().toISOString()} stage=${stage} outcome=${outcome} durationMs=${Date.now() - started}`,
      );
    };
    const watchdog = setTimeout(() => log('waiting'), 8000);
    watchdog.unref?.();
    try {
      const value = await work();
      if (Date.now() - started >= 1000) log('ok');
      return value;
    } catch (error) {
      log('error');
      throw error;
    } finally {
      clearTimeout(watchdog);
    }
  }
  async function status() {
    if (!statusCache || (!statusPending && Date.now() - statusAt > 60000)) {
      statusPending = true;
      statusCache = traceDiscovery('status', () => runtime.getStatus()).finally(() => {
        statusPending = false;
      });
      statusAt = Date.now();
    }
    return statusCache;
  }
  async function models({ refresh = false } = {}) {
    if (
      refresh ||
      !modelCache ||
      (!modelPending && Date.now() - modelsAt > (modelRefreshing ? 1000 : 5000))
    ) {
      modelPending = true;
      const request = traceDiscovery('models', () => runtime.getModels({ refresh }));
      modelCache = request;
      modelsAt = Date.now();
      request.then(
        (catalog) => {
          if (modelCache === request) {
            modelPending = false;
            modelRefreshing = !!catalog.refreshing;
          }
        },
        () => {
          if (modelCache === request) invalidateModels();
        },
      );
    }
    return modelCache;
  }
  function invalidateModels() {
    modelPending = false;
    modelCache = undefined;
    modelsAt = 0;
  }
  async function configuredModels(operation) {
    const configuration = await operation;
    invalidateModels();
    return { ...configuration, catalog: await models() };
  }
  async function setDefaultModel(body) {
    if (body && Object.keys(body).join() === 'thinking') {
      const catalog = await models(),
        levels = catalog.models?.find((model) => model.id === catalog.default?.model)?.thinkingLevels;
      if (body.thinking && levels && !levels.includes(body.thinking))
        throw new HttpError(400, tr('server.ce_niveau_de_reflexion_n_est_pas_compatible_avec_le_modele_chois'));
      return configuredModels(modelDefaults.setThinking(body.thinking));
    }
    if (
      !body ||
      Object.keys(body).some((key) => key !== 'model') ||
      typeof body.model !== 'string' ||
      body.model.length > 500
    )
      throw new HttpError(400, tr('server.selection_de_modele_invalide'));
    let selection = null;
    if (body.model) {
      const catalog = await models(),
        selected = catalog.models?.find((model) => model.id === body.model),
        prefix = selected ? `${selected.provider}/` : '';
      if (!selected || !selected.id.startsWith(prefix) || selected.id.length === prefix.length)
        throw new HttpError(400, tr('server.ce_modele_n_est_pas_disponible_dans_prime_agent'));
      if (selected.availability === 'unavailable') throw new HttpError(409, tr('model.unavailableSelection'));
      selection = { provider: selected.provider, id: selected.id.slice(prefix.length) };
    }
    return configuredModels(modelDefaults.set(selection));
  }
  // Global Computer Use preferences: native-only engine, one global setting.
  // Only 'native' is accepted; any other backend fails with 400 and never
  // enables desktop control. Persisted 'cua' values load as native.
  // The stored model must exist, be available and read images when metadata says so.
  async function setStudioPreferencesGuarded(body) {
    if (!body || typeof body !== 'object' || Array.isArray(body))
      throw new HttpError(400, tr('server.demande_invalide'));
    if ('computerBackend' in body) {
      const wanted = body.computerBackend;
      if (wanted !== 'native') throw new HttpError(400, tr('server.demande_invalide'));
      const current = await studioPreferences().catch(() => null);
      if (!current || current.computerBackend !== wanted) {
        const state = computer.status();
        if (state.enabled || state.owner)
          throw new HttpError(409, 'Turn off desktop permissions to change the engine.');
        if (state.cleanupPending === true || state.cleanupFailed === true)
          throw new HttpError(
            409,
            'Desktop cleanup is pending. Use Stop to retry before changing the engine.',
          );
      }
    }
    // The decision model (computerModel) must read screenshots when it
    // drives the desktop. Unknown models fail with 400, unavailable models
    // with 409, text-only models with 400. Empty stays valid (same as
    // conversation).
    async function validateComputerModelSetting(wanted) {
      if (typeof wanted !== 'string' || wanted.length > 500)
        throw new HttpError(400, tr('server.modele_invalide'));
      const trimmed = wanted.trim();
      if (!trimmed) return;
      let catalog = null;
      try {
        catalog = await models();
      } catch {
        catalog = null;
      }
      if (catalog?.models?.length) {
        const selected = catalog.models.find((model) => model?.id === trimmed);
        if (!selected) throw new HttpError(400, tr('server.ce_modele_n_est_pas_disponible_dans_prime_agent'));
        if (selected.availability === 'unavailable')
          throw new HttpError(409, tr('model.unavailableSelection'));
        if (!modelSupportsImages(trimmed, catalog))
          throw new HttpError(
            400,
            'This model does not support images. Choose an image capable model for Computer Use.',
          );
      }
    }
    if ('computerModel' in body) await validateComputerModelSetting(body.computerModel);
    // The decision thinking level validates exactly like run thinking:
    // empty inherits the conversation level, otherwise one of the known
    // levels.
    if ('computerThinking' in body) {
      const level = body.computerThinking;
      if (typeof level !== 'string' || (level !== '' && !thinkingLevels.has(level)))
        throw new HttpError(400, tr('server.niveau_de_reflexion_invalide'));
    }
    // Catalog/backend preflight can yield while another conversation grants
    // permission. Do not persist a global engine that contradicts those grants.
    if ('computerBackend' in body) {
      const current = await studioPreferences();
      const state = computer.status();
      if (
        body.computerBackend !== current.computerBackend &&
        (state.enabled || state.owner || state.cleanupPending || state.cleanupFailed)
      )
        throw new HttpError(409, 'Turn off desktop permissions to change the engine.');
    }
    if (Object.hasOwn(body, 'presets')) {
      const { revision, presets, ...extra } = body;
      if (!Number.isSafeInteger(revision) || Object.keys(extra).length)
        throw new HttpError(400, tr('server.demande_invalide'));
      return store.setStudioPreferences({ presets }, revision);
    }
    const saved = await store.setStudioPreferences(body);
    if (saved.agentSessionCreation !== 'ask') sessionGate.revoke();
    if (Object.hasOwn(body, 'askBeforeNewDomain')) await browser.manager.setAskBeforeNewDomain(saved.askBeforeNewDomain);
    return saved;
  }
  function activeRuns() {
    return [...runs.values()]
      .filter((r) => r.status === 'running' || r.status === 'stopping')
      .map(withComputerFlag);
  }
  /** On this PC, and on the phones that asked for it. */
  function announceEnd(run) {
    desktopNotifications.publish('turnComplete', run, undefined, run.outcome);
    void pushService
      .notify('turnComplete', { sessionId: run.sessionId, runId: run.id, outcome: run.outcome })
      .catch(() => {});
  }
  function pushEvent(run, event) {
    if (event.kind === 'subagent_idle') {
      void computerBridge.releaseAgent(run.id, event.agentId).catch(() => {});
      return;
    }
    // Runs no longer carry budget or quota state: removed settings are never
    // re-attached here. Stored histories may still contain such data and keep
    // rendering through the generic message path.
    if (event.kind === 'interaction') {
      run.interactions ||= [];
      const index = run.interactions.findIndex((item) => item.id === event.request.id);
      if (index < 0) run.interactions.push(event.request);
      else run.interactions[index] = event.request;
      if (index < 0 && event.request.status === 'pending') {
        desktopNotifications.publish('question', run, event.request.id);
        void pushService.notify('question', { sessionId: run.sessionId, runId: run.id }).catch(() => {});
      }
    }
    if (event.kind === 'session' && event.sessionId) {
      run.sessionId = event.sessionId;
      sessionLocks.add(event.sessionId);
      try {
        computer.noteRunSession(run.id, event.sessionId);
      } catch {
        /* Computer lease binding never fails event streaming. */
      }
      roadmapRoutes.onSession(run);
      if (run._pendingWorktree?.worktreeId) {
        const pending = run._pendingWorktree;
        delete run._pendingWorktree;
        void store
          .bindSessionWorktree({
            id: event.sessionId,
            worktreeId: pending.worktreeId,
            projectCwd: pending.projectCwd,
          })
          .catch(() => {});
      }
      if (run.allowQuestions !== undefined || run.sharedMemories !== undefined)
        void store
          .setConversationSettings(event.sessionId, {
            ...(run.allowQuestions !== undefined ? { allowQuestions: run.allowQuestions } : {}),
            ...(run.browser ? { browser: true } : {}),
            ...(run.sharedMemories !== undefined ? { sharedMemories: run.sharedMemories } : {}),
            ...(run.skills !== undefined ? { skills: run.skills } : {}),
          })
          .catch(console.error);
    }
    if (event.kind === 'commands') run.commands = event.commands;
    if (event.kind === 'message' && wakeUpNotice(event.message)) run.woken = true;
    if (event.kind === 'goal') {
      run.goal = event.goal;
      // What a finished run means for its goal, never for one it left alone.
      run.outcome = event.goal?.idle ? 'goalIdle' : { complete: 'goalComplete', error: 'goalError' }[event.goal?.status];
    }
    if (event.kind === 'done') {
      if (run.finished) return;
      sessionGate.revoke(run);
      browser.revoke(run);
      run.finished = true;
      roadmapBridge.revokeOwner(run.id);
      void computerBridge.revokeOwner(run.id);
      run.status = event.status || ((event.code ?? 0) === 0 ? 'completed' : 'failed');
      run.error = event.error || null;
      if (run.status === 'failed' && isModelAvailabilityError(run.error))
        void models({ refresh: true }).catch(() => {});
      run.endedAt = new Date().toISOString();
      // The engine stopped them with the conversation.
      run.commands = [];
      // An agent handles by itself the refusal of a conversation it wanted to open.
      const heard = wakeUps.ended(run) && (run.sessionId || !run.openedByAgent);
      if (['completed', 'failed'].includes(run.status) && heard) announceEnd(run);
      if (
        run.sessionId &&
        ![...runs.values()].some(
          (other) =>
            other !== run &&
            other.sessionId === run.sessionId &&
            !other.finished &&
            ['running', 'stopping'].includes(other.status),
        )
      )
        sessionLocks.delete(run.sessionId);
      // Send the finished turn right away instead of waiting for the next cycle.
      if (run.sessionId && !closing)
        setTimeout(() => void conversationSync.checkSession(run.sessionId).catch(() => {}), 1500).unref();
    }
    if (
      (event.kind === 'message' &&
        (event.message?.role === 'assistant' || event.message?.customType === 'compaction')) ||
      event.kind === 'done' ||
      (['runtime', 'status'].includes(event.kind) && ['compacting', 'turn_end'].includes(event.status))
    )
      inspector.invalidate(run.sessionId);
    publicApi.noteEvent(run, event);
    metrics.noteEvent(run, event);
    const { item, wire } = run.events.add(event);
    for (const client of run.clients) {
      if (client.writableLength > 16 * 1024 * 1024) {
        client.destroy();
        run.clients.delete(client);
      } else client.write(streamWire(client, item, wire));
    }
    if (run.finished) {
      for (const client of run.clients) client.end();
      run.clients.clear();
    }
  }
  function computerRouting(preferences, run = {}) {
    return {
      computerModel: preferences?.computerModel || run.model || '',
      computerThinking: preferences?.computerThinking || run.thinking || '',
    };
  }

  async function setComputerUse(
    body,
    { authorize, expectedRevision, allowTakeover = true, admission = computer.status().controlRevision } = {},
  ) {
    let resolvedRun = null;
    let resolvedModel = null;
    const permissionAdmission = computer.revision;
    const rejectStaleGrant = () => {
      const state = computer.status();
      if (state.controlRevision !== admission || computer.revision !== permissionAdmission)
        throw Object.assign(
          new HttpError(
            409,
            state.owner
              ? 'Computer Use changed. Read its state before retrying.'
              : 'Computer Use was stopped while enabling. The desktop stays off; enable again if still needed.',
          ),
          {
            code: 'computer_use_conflict',
            currentRevision: computer.revision,
          },
        );
    };
    const guard = {
      expectedRevision,
      allowTakeover,
      authorize: async () => {
        await authorize?.();
        if (body.enabled) rejectStaleGrant();
        if (
          allowTakeover === false &&
          resolvedRun &&
          (runs.get(resolvedRun.id) !== resolvedRun ||
            resolvedRun.finished ||
            resolvedRun.status !== 'running' ||
            resolvedRun.model !== resolvedModel)
        )
          throw new HttpError(409, 'The requested run is no longer active.');
      },
    };
    if (typeof body.enabled !== 'boolean') throw new HttpError(400, 'Computer Use needs an enabled flag.');
    if (body.enabled) {
      if (allowTakeover === false) {
        const state = computer.status();
        if (!state.supported || state.cleanupPending || state.cleanupFailed)
          throw new HttpError(409, 'Computer Use is unavailable or waiting for desktop cleanup.');
      }
      // Native-only backend (Preferences > Tools, one global setting).
      // An explicit body.backend stays accepted for API compatibility only
      // when it is 'native'. Any other value fails with 400 and never
      // silently dispatches the native engine.
      const preferences = await studioPreferences();
      if (body.backend !== undefined && body.backend !== 'native')
        throw new HttpError(400, 'Unknown Computer Use backend. Send native.');
      const backend = 'native';
      const sessionId = typeof body.sessionId === 'string' && body.sessionId ? body.sessionId : null;
      const runId = typeof body.runId === 'string' && body.runId ? body.runId : null;
      if (!sessionId && !runId)
        throw new HttpError(400, 'Select a session or use the current run to enable Computer Use.');
      let cwd;
      if (runId) {
        const target = runs.get(runId);
        resolvedRun = target;
        if (!target || target.finished || target.status !== 'running')
          throw new HttpError(404, 'The requested run is no longer active.');
        if (sessionId && target.sessionId && target.sessionId !== sessionId)
          throw new HttpError(409, 'The run does not belong to the requested session.');
        cwd = target.cwd;
        resolvedModel = target.model;
        // A run without a native session yet binds by run only; the real
        // session arrives through the session event. A body sessionId is
        // never trusted over it.
        rejectStaleGrant();
        const ownerSession = target.sessionId || null;
        if (ownerSession)
          return computer.enable(
            {
              sessionId: ownerSession,
              runId,
              cwd,
              ...(backend ? { backend } : {}),
              ...computerRouting(preferences, target),
            },
            guard,
          );
        rejectStaleGrant();
        return computer.enable(
          {
            runId,
            cwd,
            ...(backend ? { backend } : {}),
            ...computerRouting(preferences, target),
          },
          guard,
        );
      }
      const existing = await store.history(sessionId).catch(() => null);
      if (!existing?.cwd) throw new HttpError(404, 'The requested session does not exist.');
      cwd = typeof body.cwd === 'string' && body.cwd ? body.cwd : existing.cwd;
      const active = [...runs.values()].find(
        (candidate) => candidate.sessionId === sessionId && candidate.status === 'running',
      );
      if (active) {
        resolvedRun = active;
        resolvedModel = active.model;
        rejectStaleGrant();
        return computer.enable(
          {
            sessionId,
            runId: active.id,
            cwd,
            ...(backend ? { backend } : {}),
            ...computerRouting(preferences, active),
          },
          guard,
        );
      }
      rejectStaleGrant();
      return computer.enable(
        { sessionId, cwd, ...computerRouting(preferences, existing), ...(backend ? { backend } : {}) },
        guard,
      );
    }
    return computer.disable(
      {
        ...(typeof body.sessionId === 'string' && body.sessionId ? { sessionId: body.sessionId } : {}),
        ...(typeof body.runId === 'string' && body.runId ? { runId: body.runId } : {}),
      },
      guard,
    );
  }

  /** One run in memory; its events reach every page that follows it. */
  function registerRun(fields) {
    const run = {
      id: randomUUID(),
      status: 'running',
      startedAt: new Date().toISOString(),
      browserLanguage: 'fr',
      interactions: [],
      events: createRunEvents(),
      clients: new Set(),
      finished: false,
      ...fields,
    };
    runs.set(run.id, run);
    inspector.startSampling(() => runs.values());
    metrics.noteEvent(run, { kind: 'start' });
    return run;
  }
  function discardRun(run) {
    metrics.noteEvent(run, { kind: 'done', status: 'failed', code: -1 });
    roadmapBridge.revokeOwner(run.id);
    void computerBridge.revokeOwner(run.id);
    runs.delete(run.id);
  }
  function awaitRun(run) {
    if (run.status === 'stopping') void run.handle.cancel();
    Promise.resolve(run.handle.done).then(
      (result) => {
        if (!run.finished)
          pushEvent(run, {
            kind: 'done',
            sessionId: run.sessionId,
            status: result?.status || 'completed',
            code: result?.code || 0,
            error: result?.error,
          });
      },
      (error) =>
        pushEvent(run, {
          kind: 'done',
          sessionId: run.sessionId,
          status: 'failed',
          code: -1,
          error: error.message,
        }),
    );
  }

  // rlm.create_session of the Rust engine: a conversation like the user's own, live in its
  // project and with Studio's tools, instead of a session that only the engine knows.
  async function openConversation({ sessionId, prompt, name, model, thinking, cwd }, signal) {
    const excerpt = prompt.length > 2000 ? prompt.slice(0, 2000) + '…' : prompt;
    if (!(await sessionGate.authorize({ sessionId, name: name?.slice(0, 200), prompt: excerpt }, signal)))
      throw new Error('The user did not allow this new conversation.');
    const parent = [...runs.values()].find((run) => run.sessionId === sessionId && !run.finished);
    if (!parent) throw new Error('This conversation has just ended in Prime Agent Studio.');
    if (model) {
      const known = (await models()).models.map((item) => item.id);
      const matches = known.includes(model) ? [model] : known.filter((id) => id.endsWith(`/${model}`));
      if (matches.length !== 1)
        throw new Error(`Unknown model "${model}". Use a selector returned by rlm.find_models.`);
      [model] = matches;
    }
    const { id } = await startRun(
      {
        cwd: resolve(parent.cwd, cwd || '.'),
        message: prompt,
        model: model || parent.model || undefined,
        thinking: thinking || parent.thinking || undefined,
      },
      {
        browserLanguage: parent.browserLanguage,
        native: { name, parentSession: (await store.history(sessionId)).file },
      },
    );
    return runs.get(id).handle.opened;
  }

  // The message of another agent woke this conversation inside the Rust engine: it becomes a
  // run like any other, that the user sees and can stop.
  async function followSession({ sessionId, cwd, model, thinking, activeSessionId }) {
    const runsOfSession = [...runs.values()].filter((run) => run.sessionId === sessionId);
    await Promise.all(runsOfSession.map((run) => run.handle?.done));
    const saved = await store.history(sessionId).catch(() => null);
    const settings = saved?.generationSettings;
    const preferences = await studioPreferences();
    // The user wrote in the meantime: that run takes the session over.
    if (closing || cleaning() || sessionLocks.has(sessionId)) return;
    sessionLocks.add(sessionId);
    const run = registerRun({
      sessionId,
      cwd,
      model: model || null,
      thinking: thinking || null,
      allowQuestions: settings?.allowQuestions ?? preferences.allowQuestionsByDefault,
      sharedMemories: settings?.sharedMemories === true,
      ...(settings?.skills !== undefined ? { skills: settings.skills } : {}),
      browser: settings?.browser === true,
      browserLanguage: runsOfSession.at(-1)?.browserLanguage || 'fr',
      prompt: '',
      goal: announcedGoal('', saved?.goal),
      ...store.getSessionWorktree?.(sessionId),
    });
    try {
      run.handle = runtime.follow({
        ...run,
        get browser() {
          return run.browser;
        },
        activeSessionId,
        onEvent(event) {
          if (event.startedAt) run.startedAt = event.startedAt;
          pushEvent(run, event);
        },
      });
      awaitRun(run);
      // A session just opened without asking Studio: the user's setting still applies.
      const opened = !settings && Date.now() - Date.parse(saved?.createdAt) < 60000;
      if (opened && preferences.agentSessionCreation !== 'allow') void stopRun(run);
    } catch {
      // The engine is closing.
      discardRun(run);
      sessionLocks.delete(sessionId);
    }
  }

  async function startRun(body, { authorize, apiRequestId, browserLanguage, native, wakeUp } = {}) {
    await authorize?.();
    // Admission revision for the Computer Use opt-in: slow validation
    // follows, and a stop landing meanwhile must win. A stale grant is
    // dropped while the requested run still starts; unrelated runs are
    // never touched.
    const computerAdmission = computer.status().controlRevision;
    const computerPermissionAdmission = computer.revision;
    if (closing) throw new HttpError(503, tr('server.le_serveur_est_en_cours_d_arret'));
    await roadmapBridge.ready;
    if (activeRuns().length >= 8)
      throw new HttpError(429, tr('server.huit_sessions_tournent_deja_arretez_en_une_avant_de_continuer'));
    const cwd = await validateDirectory(body.cwd);
    let worktreeAuth = null;
    if (worktrees?.managedRoot) {
      const root = worktrees.managedRoot;
      let inside = false;
      try {
        const r = cwdKey(root);
        const c = cwdKey(cwd);
        inside = c === r || c.startsWith(r + sep);
      } catch {}
      if (inside) {
        const found =
          typeof worktrees.findByPath === 'function'
            ? await worktrees.findByPath({ path: cwd }).catch(() => null)
            : null;
        if (!found) {
          throw missingWorktree(
            'Task worktree was removed or is unknown, cannot start an agent there.',
          );
        }
        const detail = await worktrees.inspect({ id: found.id }).catch(() => null);
        if (!detail || detail.orphaned || !detail.worktree || !detail.task) {
          throw missingWorktree('Task worktree is orphaned, cannot start an agent there.');
        }
        try {
          if (cwdKey(detail.worktree.path) !== cwdKey(cwd)) {
            throw missingWorktree('Task worktree path mismatch, cannot start an agent there.');
          }
        } catch (error) {
          if (error?.status) throw error;
          throw missingWorktree('Task worktree path mismatch, cannot start an agent there.');
        }
        const project = await store.findProject(detail.worktree.projectCwd);
        worktreeAuth = { entry: detail.worktree, projectCwd: project.cwd };
      }
    }
    const images = validateImages(body.images);
    const files = validateFiles(body.files);
    if (images.length + files.length > 8)
      throw new HttpError(400, tr('server.ajoutez_au_maximum_8_pieces_jointes'));
    if (typeof body.message !== 'string' || (!body.message.trim() && !images.length && !files.length && !wakeUp))
      throw new HttpError(400, tr('server.ecrivez_un_message_avant_de_l_envoyer'));
    if (body.message.length > 200000)
      throw new HttpError(400, tr('server.le_message_depasse_200_000_caracteres'));
    const multi = parseMultiSkillCommand(body.message);
    if (multi || parseInlineSkills(body.message).length > 0) {
      const catalog = await commands.list({ cwd });
      validateCommand(body.message, catalog, {
        attachments: images.length + files.length > 0,
      });
      body.message = multi
        ? await expandMultiSkillMessage(body.message, catalog)
        : (await expandInlineSkillMessage(body.message, catalog)) || body.message;
      if (body.message.length > 200000)
        throw new HttpError(400, tr('server.le_message_depasse_200_000_caracteres'));
    } else if (parseCommand(body.message))
      validateCommand(body.message, await commands.list({ cwd }), {
        attachments: images.length + files.length > 0,
      });
    if (images.length) {
      const catalog = await models();
      const selected = catalog.models?.find((model) => model.id === (body.model || catalog.default?.model));
      // Studio never consults the removed imageModel setting: image turns on a
      // text-only model are always refused, whatever settings.json holds.
      if (selected?.input && !selected.input.includes('image'))
        throw new HttpError(400, tr('ui.ce_modele_ne_prend_pas_en_charge_les_images_choisissez_un_modele'));
    }
    if (
      body.model !== undefined &&
      (typeof body.model !== 'string' || body.model.length > 300 || /[\r\n\0]/.test(body.model))
    )
      throw new HttpError(400, tr('server.modele_invalide'));
    // Retired external-only model ids (gemini/...): reject before any gate,
    // fallback or write. Native google/... ids are unaffected.
    if (isRetiredProviderModel(body.model)) throw retiredProviderError();
    if (body.thinking != null && body.thinking !== '' && !thinkingLevels.has(body.thinking))
      throw new HttpError(400, tr('server.niveau_de_reflexion_invalide'));
    if (body.sessionId != null && body.sessionId !== '' && !validId(body.sessionId))
      throw new HttpError(400, tr('server.identifiant_de_session_invalide'));
    // Resume must see a just-finished binding write; otherwise a slow
    // initial set(true) could be missed and a later opt-out lost.
    await store.flushConversationSettings?.().catch(() => {});
    let existing;
    if (body.sessionId) {
      existing = await store.history(body.sessionId);
      if (!existing.cwd || cwdKey(cwd) !== cwdKey(existing.cwd))
        throw new HttpError(409, tr('server.cette_session_appartient_a_un_autre_dossier'));
      // Retired external transcripts stay readable, but a native resume of a
      // retired session (stored model or JSONL header) is rejected before any
      // binding, gate or write — even when no gemini model is sent.
      if (isRetiredProviderModel(existing.model) || RETIRED_PROVIDER_IDS.has(existing.sourceProvider))
        throw retiredProviderError();
    }
    if (worktreeAuth && existing?.id) {
      await store.bindSessionWorktree({
        id: existing.id,
        worktreeId: worktreeAuth.entry.id,
        projectCwd: worktreeAuth.projectCwd,
      });
    }
    const catalog = await models();
    const settings = existing?.generationSettings;
    // .pastudio gate first (before selectedModel): imported sessions use the
    // auto-assigned destination effective model so the run never executes the
    // old unavailable archived model when a usable fallback exists. Pending
    // storage integrity is never bypassed (fail-closed on unknown). An explicit
    // usable pick still validates and persists; only when no usable model
    // exists is an explicit choice required. The explicit choice is persisted
    // BEFORE spawn so a spawn failure cannot lose it; the flag is consumed only
    // AFTER runtime.start resolves (see below).
    let pastudioGated = false;
    let pastudioResolved = null;
    if (existing?.id) {
      await projectArchives.recoverPending().catch(() => {});
      const check = await projectArchives.checkPastudioModelGate(existing.id, body.model, catalog);
      pastudioGated = check.gated;
      pastudioResolved = typeof check.model === 'string' ? check.model : null;
    }
    // Echo-safe: the client always echoes a model (selector restore), so for
    // imported sessions a stale echo equal to verbatim history must not win
    // over a usable resolved fallback. Gate already resolves echo==historical
    // to stored/default when usable; prefer resolved first for imported.
    // True explicit usable picks equal resolved, so no valid choice is
    // overwritten; true explicit unavailable (not echo) already 409s in gate.
    // Desktop permission never changes the conversation model or reasoning.
    // The configured model is reserved for a native child on actual desktop use.
    const globals = await studioPreferences().catch(() => null);
    const selectedModel =
      (pastudioResolved ?? body.model ?? settings?.model ?? existing?.model) || catalog.default?.model;
    // Belt and braces: a retired id from settings or imports must never fall
    // back to the native default on the same session.
    if (isRetiredProviderModel(selectedModel)) throw retiredProviderError();
    const selectedThinking =
      (body.thinking ?? settings?.thinking ?? existing?.thinking) || catalog.default?.thinking;
    if (body.allowQuestions !== undefined && typeof body.allowQuestions !== 'boolean')
      throw new HttpError(400, tr('server.demande_invalide'));
    if (body.sharedMemories !== undefined && typeof body.sharedMemories !== 'boolean')
      throw new HttpError(400, tr('server.demande_invalide'));
    // Chosen for a new conversation, then fixed: a change would rewrite its cached prompt.
    if (body.skills !== undefined && (existing || !validSkills(body.skills)))
      throw new HttpError(400, tr('server.demande_invalide'));
    const skills = body.skills ?? (existing ? settings?.skills : globals?.defaultSkills);
    if (body.browser !== undefined && typeof body.browser !== 'boolean') throw new HttpError(400, 'Invalid browser flag.');
    if (body.computerUse !== undefined && typeof body.computerUse !== 'boolean')
      throw new HttpError(400, 'Invalid computerUse flag. Send true to enable desktop control for this run.');
    // Native-only engine: an explicit computerUseBackend is only legitimate
    // alongside computerUse: true and only when it is 'native'. Any other
    // value fails with 400 and never enables desktop control.
    if (body.computerUseBackend !== undefined) {
      if (body.computerUseBackend !== 'native')
        throw new HttpError(400, 'Invalid computerUseBackend. Send native with computerUse: true.');
      if (body.computerUse !== true) throw new HttpError(400, 'computerUseBackend needs computerUse: true.');
    }
    const allowQuestions =
      body.allowQuestions ?? settings?.allowQuestions ?? (await studioPreferences()).allowQuestionsByDefault;
    // Per-conversation opt-in for user-approved shared memories. Missing in
    // new or legacy conversations means false; no Studio-wide default.
    // Strict boolean: stored legacy non-booleans read as false.
    const sharedMemories = body.sharedMemories ?? settings?.sharedMemories === true;
    if (catalog.models?.find((model) => model.id === selectedModel)?.availability === 'unavailable')
      throw new HttpError(409, tr('model.unavailableSelection'));
    // Check after awaited validation so simultaneous HTTP requests cannot race the lock.
    if (activeRuns().length >= 8)
      throw new HttpError(429, tr('server.huit_sessions_tournent_deja_arretez_en_une_avant_de_continuer'));
    if (existing && (sessionLocks.has(existing.id) || conversationSettings.busy(existing.id)))
      throw new HttpError(409, tr('server.cette_session_travaille_deja'));
    if (cleaning()) throw new HttpError(409, tr('storage.busy'));
    if (existing) sessionLocks.add(existing.id);
    // Explicit resume override persists authoritatively even if native reuses
    // the session without emitting a session event. Serialized in the store
    // so a later binding write cannot silently revert an opt-out.
    if (existing?.id && !authorize && body.browser !== undefined) await store.setConversationSettings(existing.id, { browser: body.browser });
    if (existing?.id && body.sharedMemories !== undefined) {
      await store.setConversationSettings(existing.id, { sharedMemories });
    }
    const run = registerRun({
      sessionId: existing?.id || null,
      cwd,
      model: selectedModel || null,
      thinking: selectedThinking || null,
      allowQuestions,
      sharedMemories,
      ...(skills !== undefined ? { skills } : {}),
      browser: !authorize && (body.browser ?? settings?.browser === true),
      browserLanguage: browserLanguage || 'fr',
      prompt: body.message.trim() || (wakeUp ? '' : tr('ui.analyse_les_pieces_jointes')),
      goal: announcedGoal(body.message, existing?.goal),
      ...(worktreeAuth
        ? {
            worktreeId: worktreeAuth.entry.id,
            projectCwd: worktreeAuth.projectCwd,
            _pendingWorktree: { worktreeId: worktreeAuth.entry.id, projectCwd: worktreeAuth.projectCwd },
          }
        : {}),
      ...(apiRequestId ? { apiRequestId } : {}),
      ...(native ? { openedByAgent: true } : {}),
    });
    try {
      if (body.computerUse === true || (existing?.id && computer.status({ sessionId: existing.id }).enabled))
        await computerBridge.ready;
      // Public requests recheck their scopes before any desktop lease mutation.
      await authorize?.();
      // Check after the final preflight await, immediately before admission.
      if (
        computer.status().controlRevision === computerAdmission &&
        computer.revision === computerPermissionAdmission &&
        (body.computerUse === true || (existing?.id && computer.status({ sessionId: existing.id }).enabled))
      ) {
        await computer.noteRunStarted({
          sessionId: existing?.id || null,
          runId: run.id,
          cwd,
          computerUse: body.computerUse === true,
          ...(body.computerUse === true ? { backend: 'native' } : {}),
          ...computerRouting(globals, run),
        });
      }
      run.prompt = appendFileMessage(run.prompt, await fileStore.save(files));
      if (pastudioGated && existing?.id && typeof body.model === 'string' && body.model)
        await store.setConversationSettings(existing.id, { model: body.model });
      await authorize?.();
      run.handle = await runtime.start({
        cwd,
        get browser() {
          return run.browser;
        },
        // The model that drives the desktop, once the user has turned Computer Use on.
        get computer() {
          return computer.permissionFor({ ownerId: run.id, rootSessionId: run.sessionId });
        },
        browserLanguage: run.browserLanguage,
        message: run.prompt,
        ...(images.length ? { images } : {}),
        sessionId: existing?.id,
        sessionFile: existing?.file,
        goal: existing?.goal,
        model: selectedModel || undefined,
        thinking: selectedThinking || undefined,
        allowQuestions,
        sharedMemories,
        skills,
        ...native,
        ...(wakeUp ? { wakeUp } : {}),
        onEvent: (event) => pushEvent(run, event),
      });
      if (existing?.id) await store.consumePastudioModelGate?.(existing.id).catch(() => {});
      awaitRun(run);
    } catch (error) {
      discardRun(run);
      if (existing) sessionLocks.delete(existing.id);
      const failure = new HttpError(error.status || 503, error.message);
      if (typeof error.code === 'string') failure.code = error.code;
      throw failure;
    }
    return withComputerFlag(run);
  }
  const worktreeRoutes = createWorktreeRoutes({
    store,
    worktrees,
    activeRuns,
    sessionBusy: (id) => sessionLocks.has(id) || conversationSettings.busy(id),
    freeFolder: (path) =>
      runtime.freeSessions?.(({ cwd }) => (cwdKey(cwd) + sep).startsWith(cwdKey(path) + sep)),
    startRun,
  });
  async function stopRun(run) {
    if (!run.finished) {
      sessionGate.revoke(run);
      browser.revoke(run);
      run.status = 'stopping';
      roadmapBridge.revokeOwner(run.id);
      await computerBridge.revokeOwner(run.id);
      await run.handle?.cancel();
      // An agent that wakes by itself would soon be back.
      if (!run.prompt || run.woken) await wakeUps.pause(({ sessionId }) => sessionId === run.sessionId);
    }
    return { stopped: true, ...withComputerFlag(run) };
  }
  async function respondRun(run, body) {
    if (body?.id?.startsWith?.('session-create-')) return sessionGate.respond(run, body);
    if (body?.id?.startsWith?.('browser-')) return browser.respond(run, body);
    if (run.finished || run.status !== 'running' || !run.handle?.respond)
      throw new HttpError(409, tr('questions.closed'));
    try {
      return await run.handle.respond(body.id, body.response);
    } catch (error) {
      throw new HttpError(409, error.message);
    }
  }
  function openStream(res) {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write(': connected\n\n');
    const heartbeat = setInterval(() => res.write(': heartbeat\n\n'), 15000);
    heartbeat.unref();
    res.on('close', () => clearInterval(heartbeat));
  }
  /** What a client missed, then the rest as it comes. A page asks for the first part in one piece, to
   * draw it once: the `recent` end of it when it is long. Or for the `whole` of it, in several pieces: a
   * connection that breaks goes on after the last one received. */
  function follow(run, client, after, { projectEvent, replay } = {}) {
    if (!Number.isSafeInteger(after) || after < 0) after = 0;
    const { truncated, from, entries } = run.events.since(after, replay === 'recent' ? REPLAY_PIECE : Infinity);
    if (replay) {
      const pieces = [[]];
      let room = REPLAY_PIECE;
      for (const { item, bytes } of entries) {
        if (replay === 'whole' && bytes > room && pieces.at(-1).length) {
          pieces.push([]);
          room = REPLAY_PIECE;
        }
        room -= bytes;
        pieces.at(-1).push(item);
      }
      for (const [index, events] of pieces.entries()) {
        const head = index ? { truncated: false } : { truncated, from, sessionId: run.sessionId };
        client.write(`id: ${events.at(-1)?.seq ?? after}\ndata: ${JSON.stringify({ kind: 'replay', ...head, events })}\n\n`);
      }
    } else {
      if (truncated) {
        const marker = { kind: 'replay_truncated', sessionId: run.sessionId, from };
        client.write(`data: ${JSON.stringify(projectEvent ? projectEvent(marker) : marker)}\n\n`);
      }
      for (const { item, wire } of entries) client.write(streamWire(client, item, wire));
    }
    if (run.finished) client.end();
    else run.clients.add(client);
  }
  function subscribe(req, res, run, url, projectEvent) {
    if (projectEvent) eventProjections.set(res, projectEvent);
    openStream(res);
    res.on('close', () => run.clients.delete(res));
    const after = Number(req.headers['last-event-id'] || url.searchParams.get('after') || 0);
    follow(run, res, after, { projectEvent, replay: projectEvent ? null : url.searchParams.get('replay') });
  }
  // Several runs on one connection, of the six a page has: `runs` lists `id:after:replay`,
  // and each event is named after its run.
  function subscribeAll(res, url) {
    openStream(res);
    for (const wanted of (url.searchParams.get('runs') || '').split(',').slice(0, 64)) {
      const [id, after, replay] = wanted.split(':');
      const run = runs.get(id);
      if (!run) {
        if (/^[a-f0-9-]{1,64}$/.test(id)) res.write(`event: ${id}\ndata: {"kind":"unknown_run"}\n\n`);
        continue;
      }
      const client = {
        write: (wire) => res.write(`event: ${id}\n${wire}`),
        end() {},
        destroy: () => res.destroy(),
        get writableLength() {
          return res.writableLength;
        },
      };
      follow(run, client, Number(after || 0), { replay });
      res.on('close', () => run.clients.delete(client));
    }
  }
  const cleanup = setInterval(() => {
    for (const [id, run] of runs)
      if (run.finished && Date.now() - Date.parse(run.endedAt) > 3600000) runs.delete(id);
  }, 60000);
  cleanup.unref();
  const publicApi = createPublicApi({
    access: publicApiAccess,
    store,
    metrics,
    dataDir,
    agentHome,
    version: VERSION,
    models,
    runs,
    startRun,
    stopRun,
    respond: respondRun,
    subscribe,
    roadmapRoutes,
    liveMessages,
    computer,
    setComputerUse,
    sync: conversationSync,
    readBody,
    onRoadmapRead: () => syncSoon(0, 60000),
    getEndpoints: async () => {
      const network = await remoteNetwork.get();
      const port = server.address()?.port;
      return [
        ...(port ? [{ kind: 'local', url: `http://127.0.0.1:${port}` }] : []),
        ...network.channels
          .filter((channel) => channel.url && ['tailscale', 'https'].includes(channel.kind))
          .map(({ kind, url }) => ({ kind, url })),
      ];
    },
  });
  const server = createServer(async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
    );
    try {
      // Nothing here asks who is there: in a container, only the machine itself comes in, never its neighbors.
      if (address !== '127.0.0.1' && !['127.0.0.1', containerHost()].includes(peerOf(req)))
        throw new HttpError(403, tr('server.acces_limite_au_reseau_prive_configure'));
      const host = req.headers.host || '';
      if (!/^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(host))
        throw new HttpError(403, tr('server.hote_non_autorise'));
      if (req.headers.origin && req.headers.origin !== `http://${host}`)
        throw new HttpError(403, tr('server.origine_non_autorisee'));
      if (req.headers['sec-fetch-site'] === 'cross-site')
        throw new HttpError(403, tr('server.requete_externe_non_autorisee'));
      const url = new URL(req.url, `http://${host}`),
        path = url.pathname,
        method = req.method;
      if (
        req.headers.authorization &&
        /^\s*Bearer(?:\s|$)/i.test(req.headers.authorization) &&
        !isPublicApiPath(path)
      ) {
        const error = Object.assign(new HttpError(401, 'API tokens are accepted only on /api/v1.'), {
          code: 'api_token_not_accepted',
        });
        return publicApiError(res, error);
      }
      if (isPublicApiPath(path)) return await publicApi.handle(req, res, url);
      if (isPublicApiAdminPath(path)) return await publicApi.handleAdmin(req, res, url);
      if (method === 'GET' && path === '/api/voice') return json(res, 200, await voice.status());
      if (path === '/api/voice/settings') {
        if (method === 'GET') return json(res, 200, await voice.settings());
        if (method === 'PATCH') return json(res, 200, await voice.updateSettings(await readBody(req)));
      }
      if (path === '/api/voice/transcribe') return await voice.transcribe(req, res);
      if (method === 'GET' && path === '/api/health')
        return json(res, 200, {
          service: 'prime-agent-gui',
          version: VERSION,
          pid: process.pid,
          status: 'ok',
          nativeBrowserOnly: true,
          instanceId: process.env.PRIME_AGENT_GUI_INSTANCE || null,
        });
      if (method === 'GET' && path === '/api/bootstrap') {
        // Bounded per-stage startup timing. Slow-only lines, no
        // paths/prompts/tokens (data privacy: stage names, durations and
        // outcome only). Hung stages surface via a one-shot watchdog or on
        // client abort, not only when the hang finally resolves.
        const bootMode = url.searchParams.get('light') === '1' ? 'light' : 'full';
        const bootStarted = Date.now();
        const bootStages = {};
        let bootFinished = false;
        const bootLine = (outcome) =>
          `[startup] ${new Date().toISOString()} bootstrap mode=${bootMode} outcome=${outcome} total=${Date.now() - bootStarted}ms ` +
          Object.entries(bootStages)
            .map(([name, duration]) => `${name}=${duration}ms`)
            .join(' ');
        const timed = async (name, work) => {
          const stageStarted = Date.now();
          try {
            return await work();
          } finally {
            bootStages[name] = Date.now() - stageStarted;
          }
        };
        const logBoot = (outcome) => {
          if (bootFinished) return;
          bootFinished = true;
          clearTimeout(bootWatchdog);
          const total = Date.now() - bootStarted;
          const slow = total > 1500 || Object.values(bootStages).some((d) => parseInt(d, 10) > 1000);
          if (slow || outcome !== 'ok') console.log(bootLine(outcome));
        };
        const bootWatchdog = setTimeout(() => {
          if (bootFinished) return;
          const pending = (
            bootMode === 'light'
              ? ['overview', 'subagent', 'prefs']
              : ['overview', 'status', 'models', 'subagent', 'prefs']
          ).filter((name) => !(name in bootStages));
          console.log(`${bootLine('waiting')} pending=${pending.join(',') || 'none'}`);
        }, 8000);
        // Client timeout/abort while stages hang: capture the outstanding
        // stages now instead of staying silent. One line per hung request.
        res.on('close', () => logBoot('aborted'));
        const withMetricsId = (overview) => ({
          ...overview,
          studioVersion: VERSION,
          projects: overview.projects.map((project) => ({
            ...project,
            metricsId: metricsProjectId(project.cwd),
          })),
        });
        const basePreferences = {
          attachments: true,
          inspector: true,
          nativeFileOpen: desktop,
          providers: true,
          directoryPicker: process.platform === 'win32',
          openTerminal: process.platform === 'win32',
        };
        // Light bootstrap for the app shell: conversation list without
        // waiting for runtime --version or the cold model catalog. The app
        // hydrates version/models separately. No arbitrary telemetry.
        const light = bootMode === 'light';
        try {
          let overview, version, catalog, subagentPolicy;
          if (light) {
            [overview, subagentPolicy] = await Promise.all([
              timed('overview', () => overviewSingleFlight()),
              timed('subagent', () => subagentDefaults.get().catch(() => null)),
            ]);
          } else {
            [overview, version, catalog, subagentPolicy] = await Promise.all([
              timed('overview', () => overviewSingleFlight()),
              timed('status', () => status()),
              timed('models', () => models()),
              timed('subagent', () => subagentDefaults.get().catch(() => null)),
            ]);
          }
          const prefs = await timed('prefs', () => studioPreferences());
          logBoot('ok');
          return json(res, 200, {
            ...withMetricsId(overview),
            ...(light ? {} : { version, models: catalog }),
            // Global subagent default for the first-message setup steps, known
            // before the first render (null when the settings are unreadable).
            subagentModel: subagentPolicy?.global?.model ?? null,
            studioPreferences: prefs,
            runs: activeRuns(),
            wakeUps: wakeUps.list(),
            preferences: basePreferences,
            canvas: await canvasHead(),
            ...(light ? { light: true } : {}),
          });
        } catch (error) {
          logBoot('error');
          throw error;
        }
      }
      if (method === 'GET' && path === '/api/version') return json(res, 200, await status());
      if (path === '/api/system' && method === 'GET')
        return json(res, 200, {
          studio: VERSION,
          node: process.versions.node,
          platform: process.platform,
          runtime: await status(),
          activeRuns: activeRuns().length,
        });
      if (path === '/api/votes' && method === 'PUT')
        return json(res, 200, await votes.set(await readBody(req), { store, inspector, projectId: metricsProjectId }));
      if (path === '/api/metrics/summary' && method === 'GET')
        return json(res, 200, await metrics.summary({ ...Object.fromEntries(url.searchParams), feedback: true }));
      if (path === '/api/system/logs' && method === 'POST') {
        await readBody(req);
        const logs = join(dataDir, 'logs');
        await mkdir(logs, { recursive: true });
        await (options.openDirectory || openDirectory)(logs);
        return json(res, 200, { opened: true });
      }
      if (path === '/api/remote-access/network' && method === 'GET')
        return json(res, 200, await remoteNetwork.get());
      if (path === '/api/remote-access/network' && method === 'POST')
        return json(res, 200, await remoteNetwork.configure(await readBody(req)));
      if (path === '/api/remote-access/qr' && method === 'GET')
        return json(res, 200, await remoteNetwork.qr(url.searchParams.get('channel')));
      if (path === '/api/remote-access' && method === 'GET') return json(res, 200, await remoteAccess.get());
      if (path === '/api/passkeys' && method === 'GET')
        return json(res, 200, await remoteAccess.listPasskeys());
      if (path === '/api/passkeys/revoke' && method === 'POST')
        return json(res, 200, await remoteAccess.revokePasskey((await readBody(req)).id));
      if (path === '/api/remote-access/code' && method === 'POST')
        return json(res, 200, await remoteAccess.changeCode(await readBody(req)));
      if (method === 'GET' && path === '/api/updates/metadata')
        return json(
          res,
          200,
          await remoteUpdates.metadata({ force: url.searchParams.get('refresh') === '1' }),
        );
      if (method === 'POST' && path === '/api/updates/request')
        return json(res, 200, await remoteUpdates.requestUpdate(await readBody(req)));
      if (method === 'GET' && path === '/api/models') return json(res, 200, await models());
      if (method === 'POST' && path === '/api/models/refresh') {
        await readBody(req);
        return json(res, 200, await models({ refresh: true }));
      }
      if (method === 'GET' && path === '/api/inspector') {
        const data = await votes.agents(
          await inspector.inspect(url.searchParams.get('cwd'), url.searchParams.get('sessionId')),
        );
        const remote = req.headers['x-prime-lan-remote'] === '1';
        return json(res, 200, remote ? sanitizeInspectorForReadOnly(data) : data);
      }
      if (method === 'GET' && path === '/api/inspector/history')
        return json(
          res,
          200,
          await inspector.history(
            url.searchParams.get('cwd'),
            url.searchParams.get('sessionId'),
            url.searchParams.get('agentId'),
          ),
        );
      if (method === 'POST' && path === '/api/inspector/nudge') {
        const body = await readBody(req);
        return json(
          res,
          200,
          await inspector.nudge(body.cwd, body.sessionId, body.childId, (sessionId, payload) =>
            liveMessages.send(sessionId, payload),
          ),
        );
      }
      if (method === 'POST' && path === '/api/inspector/cancel-child') {
        const body = await readBody(req);
        return json(res, 200, await inspector.cancelChild(body.cwd, body.sessionId, body.childId));
      }
      if (method === 'POST' && (path === '/api/project-files/open' || path === '/api/project-files/run')) {
        const run = path.endsWith('/run');
        const body = await readBody(req);
        if ((run || body.external) && req.headers['x-prime-lan-remote'])
          throw new HttpError(403, tr('server.requete_externe_non_autorisee'));
        const files = filesFor(body.cwd);
        const file = body.external
          ? await files.externalFile(body.cwd, body.path, '', await filePreviewSettings.get())
          : await files.localFile(body.cwd, body.path);
        if (run) {
          const exe = extname(file).toLowerCase() === '.exe';
          if (exe ? body.confirmedPath !== file : body.external || body.confirmedPath !== undefined)
            throw new HttpError(400, tr('files.confirm_exe'));
          return json(res, 200, await (options.runFile || runLocalFile)(file));
        }
        fileLaunchMode(file);
        return json(res, 200, await (options.openFile || openLocalFile)(file));
      }
      if (['GET', 'HEAD'].includes(method) && path === '/api/project-files/image') {
        const image = await filesFor(url.searchParams.get('cwd')).image(
          url.searchParams.get('cwd'),
          url.searchParams.get('reference'),
          url.searchParams.get('basePath') || '',
        );
        return sendImage(res, method, image);
      }
      // Heavy preview (video, sound, large image, PDF) and the download
      // fallback: one seekable response built from the validated file handle.
      if (['GET', 'HEAD'].includes(method) && ['/api/project-files/media', '/api/project-files/download'].includes(path)) {
        const cwd = url.searchParams.get('cwd');
        const stream = await filesFor(cwd).stream(cwd, url.searchParams.get('path') || '', {
          download: path.endsWith('/download'),
        });
        return await sendFileStream(req, res, method, stream);
      }
      if (method === 'GET' && path.startsWith('/api/project-files')) {
        const cwd = url.searchParams.get('cwd'),
          file = url.searchParams.get('path') || '';
        if (path === '/api/project-files')
          return json(
            res,
            200,
            await filesFor(cwd).list(cwd, file, Number(url.searchParams.get('offset') || 0)),
          );
        if (path === '/api/project-files/changes') return json(res, 200, await filesFor(cwd).changes(cwd));
        if (path === '/api/project-files/preview')
          return json(res, 200, await filesFor(cwd).preview(cwd, file));
        if (path === '/api/project-files/check')
          return json(
            res,
            200,
            await filesFor(cwd).checkReferences(
              cwd,
              url.searchParams.getAll('reference'),
              url.searchParams.get('basePath') || '',
            ),
          );
        if (path === '/api/project-files/resolve')
          return json(
            res,
            200,
            await filesFor(cwd).resolveReference(
              cwd,
              url.searchParams.get('reference'),
              url.searchParams.get('basePath') || '',
            ),
          );
        if (path === '/api/project-files/diff') return json(res, 200, await filesFor(cwd).diff(cwd, file));
      }
      // Conversation-linked files outside the project require the enabled
      // preview setting (on by default). Existing project-files routes above stay confined; this
      // companion route only serves exact explicit outside references.
      if (method === 'GET' && path === '/api/file-preview-settings')
        return json(res, 200, await filePreviewSettings.get());
      if (method === 'POST' && path === '/api/file-preview-settings')
        return json(res, 200, await filePreviewSettings.set(await readBody(req)));
      if (method === 'GET' && path === '/api/file-previews/external') {
        const settings = await filePreviewSettings.get();
        if (!settings.allowOutsideProject) throw new HttpError(403, tr('server.ce_lien_sort_du_projet'));
        return json(
          res,
          200,
          await filesFor(url.searchParams.get('cwd')).externalPreview(
            url.searchParams.get('cwd'),
            url.searchParams.get('reference'),
            url.searchParams.get('basePath') || '',
            settings,
          ),
        );
      }
      // Heavy outside media and its download fallback: same exact-reference
      // checks and same setting as the external preview above.
      if (['GET', 'HEAD'].includes(method) && path === '/api/file-previews/external/media') {
        const settings = await filePreviewSettings.get();
        if (!settings.allowOutsideProject) throw new HttpError(403, tr('server.ce_lien_sort_du_projet'));
        const cwd = url.searchParams.get('cwd');
        return await sendFileStream(
          req,
          res,
          method,
          await filesFor(cwd).externalStream(
            cwd,
            url.searchParams.get('reference'),
            url.searchParams.get('basePath') || '',
            { ...settings, download: url.searchParams.get('download') === '1' },
          ),
        );
      }
      // Bytes attached to a message. A passive media format (same allowlist as
      // the project routes) is streamed in place and seekable, so a picture or
      // a video attached by the user has a real thumbnail and plays in the
      // viewer; `download=1` and every other format keep the download answer.
      if (['GET', 'HEAD'].includes(method) && /^\/api\/files\/[a-f0-9-]+$/.test(path)) {
        const file = await fileStore.open(path.slice('/api/files/'.length));
        const media = url.searchParams.get('download') === '1' ? null : mediaTypeFor(file.name);
        return await sendFileStream(req, res, method, {
          ...file,
          mime: media?.mime || 'application/octet-stream',
          download: !media,
        });
      }
      if (method === 'GET' && path === '/api/providers') return json(res, 200, await providers.list());
      // Minimal safe linkage metadata for mobile/remote quota.
      // No credentials, no full provider list. Authenticated gateway may proxy this read-only GET.
      if (method === 'GET' && path === '/api/providers/codex-link')
        return json(res, 200, await providers.codexLink(url.searchParams.get('provider') || 'openai-codex'));
      if (method === 'GET' && path === '/api/providers/codex-usage')
        return json(
          res,
          200,
          await providers.codexUsage({
            fresh: url.searchParams.get('fresh') === '1',
            provider: url.searchParams.get('provider') || 'openai-codex',
            revision: url.searchParams.get('revision') || '',
          }),
        );
      if (method === 'POST' && path === '/api/providers/key')
        return json(res, 200, await providers.save(await readBody(req)));
      if (method === 'POST' && path === '/api/providers/disconnect')
        return json(res, 200, await providers.remove(await readBody(req)));
      if (method === 'POST' && path === '/api/providers/login')
        return json(res, 200, providers.login(await readBody(req)));
      const providerJob = path.match(/^\/api\/providers\/login\/([a-f0-9-]{36})$/);
      if (providerJob && method === 'GET') return json(res, 200, providers.job(providerJob[1]));
      if (providerJob && method === 'POST')
        return json(res, 200, providers.answer(providerJob[1], await readBody(req)));
      if (providerJob && method === 'DELETE') return json(res, 200, providers.cancel(providerJob[1]));
      if (method === 'GET' && path === '/api/model-config') return json(res, 200, await modelConfig.list());
      if (path === '/api/personal-instructions' && ['GET', 'POST'].includes(method)) {
        const saved = method === 'GET' ? personalInstructions.read() : personalInstructions.write(await readBody(req));
        return json(res, 200, { ...(await saved), aside: await runtime.asideMemories?.() });
      }
      if (path === '/api/commands' && method === 'GET')
        return json(
          res,
          200,
          await commands.list({ cwd: url.searchParams.get('cwd') }),
        );
      if (path === '/api/commands/open-directory' && method === 'POST') {
        const body = await readBody(req);
        if (!['skill', 'prompt'].includes(body.source) || !['global', 'project'].includes(body.scope))
          throw new HttpError(400, tr('folders.invalid_resource'));
        const project = isTaskFilesCwd(body.cwd)
          ? { cwd: await resolveWorktreeFileRoot(body.cwd) }
          : await store.findProject(body.cwd);
        const base = body.scope === 'global' ? agentHome : join(project.cwd, '.prime', 'agent');
        const folder = join(base, body.source === 'skill' ? 'skills' : 'prompts');
        await mkdir(folder, { recursive: true });
        return json(res, 200, await (options.openDirectory || openDirectory)(folder));
      }
      if (path === '/api/mcp' && method === 'GET') return json(res, 200, await mcp.list());
      if (path === '/api/mcp' && method === 'POST')
        return json(res, 200, await mcp.upsert(await readBody(req)));
      if (path === '/api/mcp' && method === 'PATCH')
        return json(res, 200, await mcp.toggle(await readBody(req)));
      if (path === '/api/mcp' && method === 'DELETE')
        return json(res, 200, await mcp.remove(await readBody(req)));
      if (path === '/api/mcp/test' && method === 'POST')
        return json(res, 200, await mcp.probe(await readBody(req)));
      if (path === '/api/mcp/login' && method === 'POST')
        return json(res, 200, await mcp.login(await readBody(req)));
      if (path === '/api/mcp/disconnect' && method === 'POST')
        return json(res, 200, await mcp.disconnect(await readBody(req)));
      if (path === '/api/mcp/login/complete' && method === 'POST')
        return json(res, 200, await mcp.complete(await readBody(req)));
      const mcpJob = path.match(/^\/api\/mcp\/login\/([a-f0-9-]{36})$/);
      if (mcpJob && method === 'GET') return json(res, 200, mcp.job(mcpJob[1]));
      if (mcpJob && method === 'DELETE') return json(res, 200, mcp.cancel(mcpJob[1]));
      if (method === 'GET' && path === '/api/model-defaults')
        return json(res, 200, await modelDefaults.get());
      if (
        ['/api/subagent-defaults', '/api/project-subagent-defaults'].includes(path) &&
        ['GET', 'POST'].includes(method)
      ) {
        const body = method === 'POST' ? await readBody(req) : {};
        if (Object.keys(body).some((key) => !['cwd', 'policy', 'revision'].includes(key)))
          throw new HttpError(400, tr('server.reglages_des_sous_agents_invalides'));
        if (body.cwd !== undefined && (typeof body.cwd !== 'string' || !body.cwd.trim()))
          throw new HttpError(400, tr('server.projet_invalide'));
        const cwd = body.cwd || url.searchParams.get('cwd') || undefined;
        if (path === '/api/project-subagent-defaults' && !cwd)
          throw new HttpError(400, tr('server.choisissez_un_projet_pour_modifier_ses_sous_agents'));
        if (cwd) await store.findProject(cwd);
        if (method === 'GET') return json(res, 200, await subagentDefaults.get(cwd));
        if (body.policy !== null) {
          const { level3, ...base } = body.policy || {};
          if (!validPolicy(base) || (level3 !== undefined && !validPolicy(level3)))
            throw new HttpError(400, tr('server.reglages_des_sous_agents_invalides'));
          const levels = [base];
          if (level3) levels.push({ model: level3.model || base.model, thinking: level3.thinking || base.thinking });
          const catalog = levels.some((level) => level.model) ? await models() : null;
          for (const effective of levels) {
            if (!effective.model) continue;
            const model = catalog.models?.find((m) => m.id === effective.model);
            if (!model)
              throw new HttpError(400, tr('server.ce_modele_n_est_pas_disponible_dans_prime_agent'));
            if (model.availability === 'unavailable')
              throw new HttpError(409, tr('model.unavailableSelection'));
            if (effective.thinking && !model.thinkingLevels?.includes(effective.thinking))
              throw new HttpError(
                400,
                tr('server.ce_niveau_de_reflexion_n_est_pas_compatible_avec_le_modele_chois'),
              );
          }
        }
        return json(res, 200, await subagentDefaults.set({ ...body, cwd }));
      }
      if (method === 'POST' && path === '/api/model-defaults')
        return json(res, 200, await setDefaultModel(await readBody(req)));
      if (method === 'POST' && path === '/api/model-config')
        return json(res, 200, await configuredModels(modelConfig.upsert(await readBody(req))));
      if (method === 'DELETE' && path === '/api/model-config')
        return json(res, 200, await configuredModels(modelConfig.remove(await readBody(req))));
      if (path.startsWith('/api/live/'))
        return json(
          res,
          200,
          await routeLiveMessages({
            service: liveMessages,
            method,
            url,
            readBody: () => readBody(req),
          }),
        );
      if (method === 'GET' && path === '/api/overview') {
        const overview = await overviewSingleFlight();
        return json(res, 200, {
          ...overview,
          projects: overview.projects.map((project) => ({
            ...project,
            metricsId: metricsProjectId(project.cwd),
          })),
          runs: activeRuns(),
          wakeUps: wakeUps.list(),
          studioPreferences: await studioPreferences(),
          canvas: await canvasHead(),
        });
      }
      if (path === '/api/canvas') {
        if (method === 'GET')
          return json(res, 200, await canvasStore.read({ id: url.searchParams.get('id'), since: Number(url.searchParams.get('since')) }));
        if (method === 'PATCH') return json(res, 200, await canvasStore.patch(await readBody(req)));
      }
      if (path === '/api/studio-preferences') {
        if (method === 'GET') return json(res, 200, await studioPreferences());
        if (method === 'PATCH') return json(res, 200, await setStudioPreferencesGuarded(await readBody(req)));
      }
      // Desktop notifications stay local push plus gateway read for full control (consultation blocked).
      if (method === 'GET' && path === '/api/desktop-notifications')
        return json(
          res,
          200,
          desktopNotifications.snapshot(Number(url.searchParams.get('after')) || 0, runs),
        );
      if (method === 'GET' && path === '/api/push/vapid-key')
        return json(res, 200, { publicKey: await pushService.publicKey() });
      if (method === 'GET' && path === '/api/push/subscriptions')
        return json(res, 200, await pushService.preferences(url.searchParams.get('endpoint') || ''));
      if (method === 'POST' && path === '/api/push/subscriptions') {
        const body = await readBody(req);
        const sub = body.subscription || {};
        return json(
          res,
          201,
          await pushService.subscribe({
            endpoint: sub.endpoint,
            p256dh: sub.keys?.p256dh,
            auth: sub.keys?.auth,
            questions: body.questions,
            turnComplete: body.turnComplete,
            token: body.token,
          }),
        );
      }
      if (method === 'PATCH' && path === '/api/push/subscriptions')
        return json(res, 200, await pushService.update(await readBody(req)));
      if (method === 'DELETE' && path === '/api/push/subscriptions')
        return json(res, 200, await pushService.unsubscribe(await readBody(req)));
      if (method === 'POST' && path === '/api/push/focus')
        return json(res, 200, await pushService.focus(await readBody(req)));
      if (method === 'GET' && path === '/api/roadmap') {
        syncSoon(0, 60000);
        return json(res, 200, await roadmapRoutes.read(url.searchParams.get('cwd')));
      }
      if (method === 'GET' && path === '/api/roadmap/session')
        return json(
          res,
          200,
          await roadmapSession({
            cwd: url.searchParams.get('cwd'),
            sessionId: url.searchParams.get('sessionId'),
            rootSessionId: url.searchParams.get('rootSessionId') || undefined,
          }),
        );
      if (method === 'POST' && path === '/api/roadmap')
        return json(res, 200, await roadmapRoutes.mutate(await readBody(req)));
      if (method === 'POST' && path === '/api/roadmap/work')
        return json(res, 201, await roadmapRoutes.work(await readBody(req)));
      if (method === 'POST' && path === '/api/roadmap/retry-links')
        return json(res, 200, await roadmapRoutes.retryLinks(await readBody(req)));
      if (method === 'GET' && path === '/api/roadmap/export') {
        const markdown = await roadmapRoutes.exportMarkdown(url.searchParams.get('cwd'));
        res.writeHead(200, {
          'Content-Type': 'text/markdown; charset=utf-8',
          'Content-Disposition': 'attachment; filename="roadmap.md"',
          'Cache-Control': 'no-store',
        });
        res.end(markdown);
        return;
      }
      if (path === '/api/sync') {
        if (method === 'GET') return json(res, 200, await conversationSync.status());
        if (method === 'PUT') return json(res, 200, await conversationSync.configure(await readBody(req)));
        if (method === 'DELETE') return json(res, 200, await conversationSync.forget());
      }
      if (method === 'POST' && path === '/api/sync/session') {
        const body = await readBody(req);
        if (!validId(body.id)) throw new HttpError(400, tr('server.identifiant_de_session_invalide'));
        return json(res, 200, await conversationSync.checkSession(body.id));
      }
      if (method === 'POST' && path === '/api/sync/run') {
        const current = await conversationSync.status();
        if (!current.configured) throw new HttpError(400, tr('sync.err_not_configured'));
        void conversationSync.run().catch(() => {});
        return json(res, 202, { ...current, running: true });
      }
      if (method === 'POST' && path === '/api/sync/open-conflicts') {
        await readBody(req);
        const folder = join(dataDir, 'sync-conflicts');
        await mkdir(folder, { recursive: true });
        return json(res, 200, await (options.openDirectory || openDirectory)(folder));
      }
      // .pastudio portable archives v1 (LAN gateway allows full control, blocks consultation).
      // State-changing import is POST only, never GET. Raw octet-stream uploads only.
      if (method === 'GET' && path === '/api/project-archives/export') {
        const result = await projectArchives.exportArchive(url.searchParams.get('cwd'));
        const safeName =
          String(result.manifest?.sourceProject?.name || 'projet')
            .normalize('NFKD')
            .replace(/[\u0300-\u036f]/g, '')
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '-')
            .replace(/^-|-$/g, '')
            .slice(0, 60) || 'projet';
        const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
        res.writeHead(200, {
          'Content-Type': 'application/octet-stream',
          'Content-Length': result.buffer.length,
          'Content-Disposition': `attachment; filename="${safeName}-${stamp}.pastudio"`,
          'X-Pastudio-Archive-Id': result.archiveId,
          'X-Pastudio-Digest': result.payloadDigest,
          'X-Pastudio-Warning': 'histories-may-contain-secrets',
          'Cache-Control': 'no-store',
        });
        res.end(result.buffer);
        return;
      }
      if (method === 'POST' && path === '/api/project-archives/preview') {
        const raw = await readRawArchive(req);
        return json(res, 200, await projectArchives.previewArchive(raw, url.searchParams.get('cwd')));
      }
      if (method === 'POST' && path === '/api/project-archives/import') {
        const raw = await readRawArchive(req);
        return json(
          res,
          200,
          await projectArchives.importArchive(
            raw,
            url.searchParams.get('cwd'),
            url.searchParams.get('token'),
          ),
        );
      }
      if (method === 'GET' && path === '/api/knowledge')
        return json(
          res,
          200,
          await knowledge.search({
            cwd: url.searchParams.get('cwd'),
            q: url.searchParams.get('q') || '',
            kind: url.searchParams.get('kind') || 'all',
            limit: url.searchParams.has('limit') ? Number(url.searchParams.get('limit')) : 30,
            cursor: url.searchParams.get('cursor') || undefined,
          }),
        );
      if (method === 'GET' && path === '/api/knowledge/item')
        return json(
          res,
          200,
          await knowledge.detail({ cwd: url.searchParams.get('cwd'), id: url.searchParams.get('id') }),
        );
      if (method === 'GET' && path === '/api/history') {
        const { file, ...history } = await store.history(url.searchParams.get('id'));
        const limitRaw = url.searchParams.get('limit');
        const beforeRaw = url.searchParams.get('before');
        // Additive opt-in pagination: absent params keep the FULL response
        // byte-shape compatible (no historyPage key). Only messages paginate;
        // every other session field stays FULL authoritative. Gzip path kept.
        if (limitRaw === null && beforeRaw === null) return await historyJson(req, res, 200, history);
        const limit = parseHistoryLimit(limitRaw);
        if (limit === null) throw new HttpError(400, 'Invalid cursor. Send limit with before.');
        const { messages, historyPage } = pageHistoryMessages(history, { limit, before: beforeRaw });
        // media=1: same pagination, messages reduced to what the media index
        // reads, attachments without their bytes. A whole conversation then
        // costs a hundred times less than its full history, which is what
        // makes the media of the user visible without scrolling the gallery
        // through megabytes of base64.
        if (url.searchParams.get('media') === '1')
          return await historyJson(req, res, 200, {
            ...history,
            messages: mediaHistoryMessages(history.id, messages),
            historyPage,
          });
        return await historyJson(req, res, 200, { ...history, messages: url.searchParams.get('feedback') === '1' ? await votes.decorate(history, messages) : messages, historyPage });
      }
      // Bytes of one inline image attachment of a saved conversation, named by
      // the message id and the attachment slot of the media projection. Same
      // answer shape as the project-files image route: an allowlisted passive
      // type, nosniff, no store, and nothing to resolve on disk.
      if (['GET', 'HEAD'].includes(method) && path === '/api/session-attachments/image') {
        const history = await store.history(url.searchParams.get('id'));
        const image = findMediaImage(history, {
          messageId: url.searchParams.get('message'),
          index: url.searchParams.get('index'),
        });
        if (!image) throw new HttpError(404, tr('server.fichier_introuvable'));
        return sendImage(res, method, image);
      }
      if (method === 'POST' && (path === '/api/sessions/read' || path === '/api/sessions/unread')) {
        const body = await readBody(req);
        const result = await (path === '/api/sessions/read' ? store.markRead(body) : store.markUnread(body));
        // Share the read state with other PCs shortly, coalescing quick successive reads.
        clearTimeout(readSyncTimers.get(result.id));
        readSyncTimers.set(
          result.id,
          setTimeout(() => {
            readSyncTimers.delete(result.id);
            if (!closing) void conversationSync.checkSession(result.id).catch(() => {});
          }, 2000).unref(),
        );
        return json(res, 200, result);
      }
      if (method === 'POST' && path === '/api/tags') return json(res, 200, await store.editTags(await readBody(req)));
      if (method === 'POST' && path === '/api/projects/move')
        return json(res, 200, await store.moveProject(await readBody(req)));
      if (method === 'POST' && path === '/api/sessions/move')
        return json(res, 200, await store.moveSession(await readBody(req)));
      if (method === 'GET' && path === '/api/check-cwd') {
        try {
          return json(res, 200, { cwd: await validateDirectory(url.searchParams.get('cwd')), exists: true });
        } catch {
          return json(res, 200, { cwd: url.searchParams.get('cwd'), exists: false });
        }
      }
      // Project folder moved on disk (local only, never exposed to LAN clients
      // or the public API). Re-points the project at its new folder, keeping its
      // conversations, their ids and their history; a later resume then runs in
      // the new folder. Refused while an agent works in either folder.
      if (method === 'POST' && path === '/api/projects/relink') {
        if (req.headers['x-prime-lan-remote'] === '1')
          throw new HttpError(403, tr('server.requete_externe_non_autorisee'));
        const body = await readBody(req);
        const project = await store.findProject(body.cwd);
        const target = await validateDirectory(body.newCwd);
        for (const folder of [project.cwd, target])
          if (activeRuns().some((run) => run.cwd && cwdKey(run.cwd) === cwdKey(folder)))
            throw new HttpError(409, tr('git.align_busy'));
        const result = await store.relinkProject({ cwd: project.cwd, newCwd: target });
        forgetGitHead(project.cwd);
        return json(res, 200, result);
      }
      if ((method === 'POST' || method === 'PATCH') && path === '/api/projects') {
        const body = await readBody(req);
        // On a server, a name is enough: the user has nothing else there to make a folder with.
        if (!desktop && method === 'POST' && typeof body.cwd === 'string' && body.cwd.trim()) {
          body.cwd = resolve(initialCwd, body.cwd.trim());
          if (body.cwd.startsWith(initialCwd + sep)) await mkdir(body.cwd, { recursive: true }).catch(() => {});
        }
        const result = await store.project(body, method === 'PATCH');
        return json(res, method === 'POST' ? 201 : 200, result);
      }
      if (method === 'POST' && path === '/api/projects/pick-directory') {
        const body = await readBody(req);
        const controller = new AbortController();
        const abort = () => controller.abort();
        res.once('close', abort);
        if (res.destroyed) abort();
        try {
          const result = await directoryPicker.pick({
            cwd: body.cwd,
            title: tr('folders.choose', {}, requestLanguage(req.headers)),
            signal: controller.signal,
          });
          if (!res.destroyed) return json(res, 200, result);
          return;
        } finally {
          res.off('close', abort);
        }
      }
      if (method === 'POST' && path === '/api/projects/open') {
        const body = await readBody(req);
        let folder;
        try {
          folder = await directoryForReference(body);
        } catch (error) {
          // Preserve the existing unambiguous bare-filename lookup for message links.
          if (error.status !== 404 || typeof body.reference !== 'string' || /[\\/:]/.test(body.reference))
            throw error;
          const found = await filesFor(body.cwd).resolveReference(body.cwd, body.reference, body.basePath);
          if (found.matches)
            throw new HttpError(
              409,
              tr('server.plusieurs_fichiers_portent_ce_nom_indiquez_leur_chemin_dans_le_pr'),
            );
          folder = await directoryForReference({ cwd: body.cwd, reference: found.path });
        }
        return json(res, 200, await (options.openDirectory || openDirectory)(folder));
      }
      // Puts the project on the Git state recorded by a conversation (local only).
      if (method === 'POST' && path === '/api/projects/git-align') {
        const body = await readBody(req);
        const session = await store.history(body.sessionId);
        const owner = (await store.overview()).projects.find((p) =>
          p.sessions.some((s) => s.id === session.id),
        );
        if (!owner || !session.git?.commit) throw new HttpError(400, tr('git.align_no_commit'));
        if (activeRuns().some((run) => run.cwd && cwdKey(run.cwd) === cwdKey(owner.cwd)))
          throw new HttpError(409, tr('git.align_busy'));
        const result = await alignGit({ cwd: owner.cwd, ...session.git, dataDir });
        forgetGitHead(owner.cwd);
        return json(res, 200, result);
      }
      // Git panel of the Files tab (registered projects only). Switch and pull
      // are refused while an agent run is active in the project; commit and
      // push stay allowed. Every mutation forgets the cached Git head.
      if (method === 'GET' && path === '/api/project-git')
        return json(res, 200, await projectGit.status(url.searchParams.get('cwd')));
      if (method === 'GET' && path === '/api/project-git/history')
        return json(
          res,
          200,
          await projectGit.history(url.searchParams.get('cwd'), {
            ref: url.searchParams.get('ref'),
            offset: url.searchParams.get('offset'),
            limit: url.searchParams.get('limit'),
          }),
        );
      if (method === 'GET' && path === '/api/project-git/commit')
        return json(
          res,
          200,
          await projectGit.commitInfo(url.searchParams.get('cwd'), url.searchParams.get('hash')),
        );
      if (method === 'GET' && path === '/api/project-git/commit-diff')
        return json(
          res,
          200,
          await projectGit.commitDiff(
            url.searchParams.get('cwd'),
            url.searchParams.get('hash'),
            url.searchParams.get('path'),
          ),
        );
      if (method === 'GET' && path === '/api/project-git/worktrees') {
        const managedService = worktrees;
        const native = await projectGit.nativeWorktrees(url.searchParams.get('cwd'), {
          isManaged: async (taskPath) =>
            !!(await managedService.findByPath({ path: taskPath }).catch(() => null)),
        });
        // Read-only enrichment: mark entries owned by the managed registry.
        const service = managedService;
        const listed = [];
        for (const entry of native.worktrees) {
          let managed = false;
          let id;
          try {
            const found =
              service && typeof service.findByPath === 'function'
                ? await service.findByPath({ path: entry.path }).catch(() => null)
                : null;
            if (found) {
              managed = true;
              id = found.id;
            }
          } catch {
            managed = false;
          }
          listed.push({ ...entry, managed, ...(id ? { id } : {}) });
        }
        return json(res, 200, { worktrees: listed, currentPath: native.currentPath });
      }
      if (method === 'POST' && path === '/api/project-git/fetch') {
        const body = await readBody(req);
        const cwd = await projectGit.resolveCwd(body.cwd);
        const result = await projectGit.fetch(cwd);
        forgetGitHead(cwd);
        return json(res, 200, result);
      }
      if (method === 'POST' && path === '/api/project-git/switch') {
        const body = await readBody(req);
        const cwd = await projectGit.resolveCwd(body.cwd);
        if (activeRuns().some((run) => run.cwd && cwdKey(run.cwd) === cwdKey(cwd)))
          throw new HttpError(409, tr('git.align_busy'));
        const result = await projectGit.switchBranch(cwd, body);
        forgetGitHead(cwd);
        return json(res, 200, result);
      }
      if (method === 'POST' && path === '/api/project-git/commit') {
        const body = await readBody(req);
        const cwd = await projectGit.resolveCwd(body.cwd);
        const result = await projectGit.commit(cwd, body);
        forgetGitHead(cwd);
        return json(res, 200, result);
      }
      if (method === 'POST' && path === '/api/project-git/pull') {
        const body = await readBody(req);
        const cwd = await projectGit.resolveCwd(body.cwd);
        if (activeRuns().some((run) => run.cwd && cwdKey(run.cwd) === cwdKey(cwd)))
          throw new HttpError(409, tr('git.align_busy'));
        const result = await projectGit.pull(cwd);
        forgetGitHead(cwd);
        return json(res, 200, result);
      }
      if (method === 'POST' && path === '/api/project-git/push') {
        const body = await readBody(req);
        const cwd = await projectGit.resolveCwd(body.cwd);
        const result = await projectGit.push(cwd);
        forgetGitHead(cwd);
        return json(res, 200, result);
      }
      if (method === 'POST' && path === '/api/project-git/suggest-message') {
        const body = await readBody(req);
        const cwd = await projectGit.resolveCwd(body.cwd);
        const complete = options.suggestComplete || runSuggestModel;
        return json(res, 200, await projectGitSuggest.suggestMessage(cwd, body, { complete }));
      }
      if (method === 'POST' && path === '/api/projects/open-terminal') {
        const body = await readBody(req);
        const project = await store.findProject(body.cwd);
        return json(res, 200, await (options.openTerminal || openTerminal)(project.cwd));
      }
      if (method === 'DELETE' && path === '/api/projects') {
        const project = await store.findProject((await readBody(req)).cwd);
        if (activeRuns().some((run) => cwdKey(run.cwd) === cwdKey(project.cwd)))
          throw new HttpError(
            409,
            tr('server.un_agent_travaille_dans_ce_projet_attendez_sa_fin_avant_de_le_re'),
          );
        const removed = await store.removeProject(project.cwd);
        await browser.manager.closeProject(project.cwd);
        // Also those of its task worktrees.
        const gone = new Set(project.sessions.map(({ id }) => id));
        await wakeUps.pause(({ sessionId, cwd }) => gone.has(sessionId) || cwdKey(cwd) === cwdKey(project.cwd));
        return json(res, 200, removed);
      }
      if (method === 'PATCH' && path === '/api/conversation-settings')
        return json(res, 200, await conversationSettings.update(await readBody(req)));
      if (method === 'PATCH' && path === '/api/sessions')
        return json(res, 200, await store.patchSession(await readBody(req)));
      if (path === '/api/worktrees') {
        if (method === 'GET') return json(res, 200, await worktreeRoutes.list(url.searchParams.get('cwd')));
        if (method === 'POST') {
          const body = await readBody(req);
          return json(res, 201, await worktreeRoutes.create(body));
        }
      }
      {
        const match = path.match(/^\/api\/worktrees\/([A-Za-z0-9_-]+)(\/(integrate|remove|prepare))?$/);
        if (match) {
          const id = match[1];
          const action = match[3] || '';
          if (!action && method === 'GET')
            return json(res, 200, await worktreeRoutes.inspect({ id, cwd: url.searchParams.get('cwd') }));
          if (action && method === 'POST') {
            const body = await readBody(req);
            if (action === 'integrate')
              return json(res, 200, await worktreeRoutes.integrate({ id, ...body }));
            if (action === 'remove') return json(res, 200, await worktreeRoutes.remove({ id, ...body }));
            if (action === 'prepare') {
              const run = await worktreeRoutes.prepare({ id, ...body });
              const { _pendingWorktree: _dropped, ...publicRunData } = run;
              return json(res, 201, publicRunData);
            }
          }
        }
      }
      // Computer Use: session-scoped real desktop lease. Enabling needs a
      // selected existing session or the current run. Disable/stop only
      // clear desktop input, never the agent run or the server.
      if (path.startsWith('/api/browser/')) return await browser.http({ path, method, url, req, res, json, readBody, tunnel: !!chromium && peerOf(req) === containerHost(), sendFile: (file) => sendFileStream(req, res, method, file) });
      if (method === 'GET' && path === '/api/computer-use') {
        return json(
          res,
          200,
          computer.status({
            ...(url.searchParams.get('sessionId') ? { sessionId: url.searchParams.get('sessionId') } : {}),
            ...(url.searchParams.get('runId') ? { runId: url.searchParams.get('runId') } : {}),
          }),
        );
      }
      if (method === 'POST' && path === '/api/computer-use') {
        const admission = computer.status().controlRevision;
        return json(res, 200, await setComputerUse(await readBody(req), { admission }));
      }
      if (method === 'POST' && path === '/api/computer-use/stop') {
        const body = await readBody(req).catch(() => ({}));
        return json(res, 200, await computer.stop(typeof body?.reason === 'string' ? body.reason : 'user'));
      }
      if (method === 'GET' && path === '/api/runs' && url.searchParams.has('storage'))
        return json(res, 200, {
          storageReady: cleaning() && !sessionLocks.size && !activeRuns().length && mcp.isBusy?.() === false,
        });
      if (method === 'GET' && path === '/api/runs') return json(res, 200, { runs: activeRuns() });
      if (method === 'POST' && path === '/api/runs')
        return json(res, 201, await startRun(await readBody(req), { browserLanguage: requestLanguage(req.headers) }));
      if (method === 'GET' && path === '/api/runs/events') return subscribeAll(res, url);
      const commandRoute = path.match(/^\/api\/runs\/([a-f0-9-]+)\/commands\/([a-f0-9]{32})(\/stop)?$/);
      if (commandRoute) {
        const [, runId, commandId, stop] = commandRoute;
        const run = runs.get(runId);
        if (!run?.commands?.some(({ id }) => id === commandId)) throw new HttpError(404, tr('activity.commandGone'));
        if (method === 'GET' && !stop) return json(res, 200, { output: await run.handle.commandOutput(commandId) });
        if (method === 'POST' && stop) {
          await run.handle.stopCommand(commandId);
          return json(res, 200, { stopped: true });
        }
      }
      const wakeUpRoute = path.match(/^\/api\/wake-ups\/([a-f0-9-]{36})\/(pause|resume|stop)$/);
      if (method === 'POST' && wakeUpRoute) {
        await wakeUps.change(wakeUpRoute[1], wakeUpRoute[2]);
        return json(res, 200, { wakeUps: wakeUps.list() });
      }
      const runRoute = path.match(/^\/api\/runs\/([a-f0-9-]+)\/(events|stop|interactions)$/);
      if (runRoute) {
        const run = runs.get(runRoute[1]);
        if (!run) throw new HttpError(404, tr('server.execution_introuvable_rechargez_son_historique'));
        if (method === 'POST' && runRoute[2] === 'interactions') {
          return json(res, 200, await respondRun(run, await readBody(req)));
        }
        if (method === 'GET' && runRoute[2] === 'events') return subscribe(req, res, run, url);
        if (method === 'POST' && runRoute[2] === 'stop') {
          return json(res, 200, await stopRun(run));
        }
      }
      if (method === 'GET' || method === 'HEAD') {
        let file, edit;
        if (path === '/' || path === '/index.html') {
          file = join(ROOT, 'index.html');
          const server = chromium ? '<html data-server="browser" ' : '<html data-server ';
          if (!desktop) edit = (html) => Buffer.from(html.toString().replace('<html ', server));
        } else if (path === '/api-docs' || path === '/api-docs/') file = join(ROOT, 'public', 'api-docs.html');
        else if (path === '/openapi-v1.json') {
          res.writeHead(200, {
            'Content-Type': 'application/json; charset=utf-8',
            'Content-Length': Buffer.byteLength(OPENAPI_DOCUMENT),
            'Cache-Control': 'no-cache',
          });
          res.end(method === 'HEAD' ? undefined : OPENAPI_DOCUMENT);
          return;
        } else if (path === '/vendor/marked.js')
          file = join(ROOT, 'node_modules', 'marked', 'lib', 'marked.esm.js');
        else if (path === '/vendor/purify.js')
          file = join(ROOT, 'node_modules', 'dompurify', 'dist', 'purify.es.mjs');
        else if (path === '/vendor/passkeys.js')
          file = join(
            ROOT,
            'node_modules',
            '@simplewebauthn',
            'browser',
            'dist',
            'bundle',
            'index.umd.min.js',
          );
        else if (path === '/vendor/jsqr.js') file = join(ROOT, 'node_modules', 'jsqr', 'dist', 'jsQR.js');
        else if (path === '/vendor/hljs.js')
          file = join(ROOT, 'node_modules', '@highlightjs', 'cdn-assets', 'es', 'highlight.min.js');
        else if (path.startsWith('/vendor/hljs-') && path.endsWith('.js')) file = hljsExtraFile(path);
        else if (path === '/favicon.ico') file = join(icons, 'prime-agent.ico');
        else if (path === '/manifest.webmanifest') {
          const locale = requestLanguage(req.headers, url.searchParams.get('lang'));
          const manifest = JSON.parse(await readFile(join(ROOT, 'public', 'manifest.webmanifest'), 'utf8'));
          manifest.lang = locale;
          manifest.description = tr('pwa.description', {}, locale);
          // An address that follows the image: an app already installed only looks for a new icon when it changes.
          if (!desktop)
            for (const icon of manifest.icons) {
              const image = await readFile(join(icons, icon.src.slice('/assets/'.length)));
              icon.src += `?${createHash('sha256').update(image).digest('hex').slice(0, 8)}`;
            }
          res.writeHead(200, {
            'Content-Type': 'application/manifest+json',
            'Cache-Control': 'no-cache',
            Vary: 'Accept-Language, Cookie',
          });
          res.end(method === 'HEAD' ? undefined : JSON.stringify(manifest));
          return;
        } else if (path === '/service-worker.js') file = join(ROOT, 'public', 'service-worker.js');
        else if (path.startsWith('/public/')) {
          const base = resolve(ROOT, 'public');
          file = resolve(ROOT, '.' + decodeURIComponent(path));
          if (!file.startsWith(base + sep)) throw new HttpError(404, tr('server.fichier_introuvable'));
        } else if (path.startsWith('/assets/')) {
          const base = resolve(ROOT, 'assets');
          file = resolve(ROOT, '.' + decodeURIComponent(path));
          if (!file.startsWith(base + sep)) throw new HttpError(404, tr('server.fichier_introuvable'));
          const icon = /^\/assets\/(prime-agent[\w-]*\.(?:png|svg))$/.exec(path);
          if (icon) file = join(icons, icon[1]);
        }
        if (file) {
          if (!(await stat(file).catch(() => null))?.isFile())
            throw new HttpError(404, tr('server.fichier_introuvable'));
          return await sendInterfaceFile(req, res, method, file, edit);
        }
      }
      throw new HttpError(404, tr('server.route_introuvable'));
    } catch (error) {
      if (/^\/api\/(?:v1|public-api)(?:\/|\?|$)/.test(req.url)) return publicApiError(res, error);
      if (res.headersSent) {
        res.end();
        return;
      }
      const setupUrl = tailscaleSetupUrl(error.setupUrl) || tailscaleSignInUrl(error.setupUrl);
      json(res, error.status || 500, {
        ...(setupUrl ? { setupUrl } : {}),
        error: error.status ? error.message : tr('server.une_erreur_interne_est_survenue') + error.message,
        ...(typeof error.code === 'string' &&
        (error.code.startsWith('roadmap_') ||
          error.code.startsWith('pastudio_') ||
          error.code.startsWith('computer_use_') ||
          error.code.startsWith('worktree_'))
          ? {
              code: error.code,
              // Allowlisted .pastudio pending-contract fields only (server-generated, no secrets).
              ...Object.fromEntries(
                [
                  'recoverable',
                  'pending',
                  'pendingFinalization',
                  'marksPending',
                  'lineagePending',
                  'duplicate',
                  'archiveId',
                  'payloadDigest',
                  'destinationCwd',
                  'destCwd',
                ]
                  .filter((key) => error[key] !== undefined)
                  .map((key) => [key, error[key]]),
              ),
            }
          : {}),
        ...(Number.isSafeInteger(error.currentRevision) ||
        (typeof error.currentRevision === 'string' && /^[a-f0-9]{64}$/.test(error.currentRevision)) ||
        error.currentRevision === null
          ? { currentRevision: error.currentRevision }
          : {}),
      });
    }
  });
  server.requestTimeout = 30000;
  server.headersTimeout = 15000;
  async function close() {
    remoteNetwork.close();
    await publicApi.close();
    directoryPicker.close?.();
    mcp.close?.();
    providers.close?.();
    commands.close?.();
    closing = true;
    clearInterval(cleanup);
    inspector.stopSampling();
    clearTimeout(syncStartup);
    clearTimeout(syncSoonTimer);
    clearInterval(syncTimer);
    sessionGate.revoke();
    await roadmapBridge.close();
    await browser.close();
    await computerBridge.close();
    await computer.close();
    await runtime.close();
    await wakeUps.close();
    await metrics.close();
    await roadmapRoutes.close();
    await roadmap.close();
    for (const run of runs.values()) for (const client of run.clients) client.end();
    server.closeAllConnections();
    if (server.listening) await new Promise((resolve) => server.close(resolve));
  }
  return {
    server,
    address,
    store,
    worktrees,
    worktreeRoutes,
    runtime,
    metrics,
    modelConfig,
    modelDefaults,
    engineSettings,
    remoteAccess,
    remoteNetwork,
    publicApiAccess,
    publicApi,
    wakeUps,
    roadmap,
    roadmapBridge,
    computer,
    computerBridge,
    browserManager: browser.manager,
    projectArchives,
    projectGit,
    projectGitSuggest,
    conversationSync,
    runs,
    pushService,
    close,
  };
}

if (isDirectInvocation(import.meta.url)) {
  const port = Number(process.env.PORT || 3088);
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error(tr('server.port_doit_etre_compris_entre_1_et_65535'));
  const app = createApp();
  async function startNetwork() {
    try {
      await app.remoteNetwork.start();
      for (const channel of (await app.remoteNetwork.get()).channels) {
        if (channel.url) console.log(tr('server.acces', { value1: channel.kind, value2: channel.url }));
        else if (channel.enabled)
          console.error(tr('server.acces_indisponible', { value1: channel.kind, value2: channel.error }));
      }
    } catch (error) {
      console.error(tr('server.acces_mobile_indisponible', { value1: error.message }));
    }
  }
  app.server.on('error', (error) => {
    console.error(
      error.code === 'EADDRINUSE'
        ? tr('server.le_port_est_deja_utilise_ouvrez_http_127_0_0_1_ou_definissez_por', {
            value1: port,
            value2: port,
          })
        : error.message,
    );
    process.exitCode = 1;
  });
  await app.engineSettings.migrate().catch((error) => console.warn(`Legacy settings cleanup: ${error.message}`));
  // B2: replay-or-rollback pending .pastudio imports before accepting traffic.
  await app.projectArchives.recoverPending().catch(() => {});
  app.server.listen(port, app.address, () => {
    console.log(`Prime Agent Studio ${VERSION} — http://127.0.0.1:${port}`);
    void startNetwork();
    // The engine installs its Python the first time: not while the user waits for an answer.
    app.runtime.enginePython?.().catch(({ message }) => console.warn(`[python] ${message}`));
  });
  for (const signal of ['SIGINT', 'SIGTERM'])
    process.once(signal, () => {
      const timer = setTimeout(() => process.exit(1), 10000);
      timer.unref();
      app.close().then(() => process.exit(0));
    });
}
