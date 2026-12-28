import { execFile } from 'node:child_process';
import { mkdir, readFile, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { nativeAgentMessage } from '../public/agent-messages.js';
import { formatMessage as tr } from '../public/i18n-core.js';
import { subagentInstruction } from '../runtime/subagent-policy.mjs';
import { agentEnvironment, discoverEngine } from './engine.mjs';
import { splitFileMessage } from './files.mjs';
import { goalContinuation, goalEcho, goalNumbering, goalText, publicGoal } from './goal.mjs';
import { imageAttachments, imageMessageText, validateImages } from './images.mjs';
import { stripJsonComments, withoutStudioModels } from './jsonc.mjs';
import { createModelAvailability } from './model-availability.mjs';
import { MODEL_ENV } from './model-env.mjs';
import { createRustEngine } from './rust-engine.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const THINKING = new Set(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']);
const MAX_LINE = 16 * 1024 * 1024;
/** What Studio does with the text of an agent. */
const DISPLAY_INSTRUCTIONS = `Studio can display existing project images inline. Use Markdown ![caption](project-relative/path.png) for PNG, JPEG, GIF or WebP files that exist inside the current project. Do not embed base64 or use localhost/file URLs. The image is read from its original location, not archived; removed files display an unavailable placeholder.\n\nStudio turns file references in your messages into clickable previews when the file exists. For project files, write the path from the project folder, as a Markdown link [app.js](src/app.js) or inline code \`src/app.js:42\`. Do not use a bare file name or a path relative to another folder.`;
const record = (value) => value && typeof value === 'object' && !Array.isArray(value);
const cleanString = (value, limit = 300) => (typeof value === 'string' ? value.slice(0, limit) : '');
const finite = (value) => (typeof value === 'number' && Number.isFinite(value) ? value : undefined);
const textOf = (content) =>
  typeof content === 'string'
    ? content
    : Array.isArray(content)
      ? content
          .filter((c) => c?.type === 'text' && typeof c.text === 'string')
          .map((c) => c.text)
          .join('\n')
      : '';

function diagnostic(value) {
  return String(value || '')
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '')
    .replace(/\b(sk-[a-zA-Z0-9_-]{12,}|Bearer\s+[a-zA-Z0-9._-]{12,})/g, '[secret masqué]')
    .slice(-8000)
    .trim();
}

async function readJson(path, jsonc = false) {
  try {
    const info = await stat(path);
    if (info.size > 8 * 1024 * 1024) return {};
    const source = await readFile(path, 'utf8');
    const value = JSON.parse(jsonc ? stripJsonComments(source) : source);
    return record(value) ? value : {};
  } catch {
    return {};
  }
}

function usageOf(value) {
  if (!record(value)) return undefined;
  const usage = {};
  for (const key of ['input', 'output', 'cacheRead', 'cacheWrite', 'totalTokens']) {
    if (finite(value[key]) !== undefined) usage[key] = value[key];
  }
  if (record(value.cost)) {
    usage.cost = {};
    for (const key of ['input', 'output', 'cacheRead', 'cacheWrite', 'total']) {
      if (finite(value.cost[key]) !== undefined) usage.cost[key] = value.cost[key];
    }
  }
  return usage;
}

const LIVE_CONTEXT_KINDS = new Set(['continuation', 'budget_limit', 'objective_updated']);
const liveContextKindOf = (message) => {
  if (message?.customType !== 'goal_context') return undefined;
  const kind = message?.details?.kind;
  return typeof kind === 'string' && LIVE_CONTEXT_KINDS.has(kind) ? kind : undefined;
};

export function normalizeMessage(message = {}) {
  message = record(message) ? message : {};
  const content = Array.isArray(message.content) ? message.content : [];
  const liveContextKind = liveContextKindOf(message);
  const continuation = goalContinuation(message);
  const { text, attachments } = splitFileMessage(imageMessageText(textOf(message.content)));
  return {
    ...(nativeAgentMessage(message) ? { agentMessage: nativeAgentMessage(message) } : {}),
    ...(message.role === 'custom' && typeof message.customType === 'string'
      ? { customType: cleanString(message.customType, 100) }
      : {}),
    ...(liveContextKind ? { contextKind: liveContextKind } : {}),
    ...(continuation ? { continuation } : {}),
    ...(goalEcho(message) ? { echo: true } : {}),
    role:
      message.role === 'custom' && message.display === true
        ? message.customType === 'session_slash_command'
          ? 'user'
          : 'system'
        : cleanString(message.role, 40),
    text: message.customType === 'session_slash_command' ? goalText(text) : text,
    attachments: [...imageAttachments(content), ...attachments],
    thinking: content
      .filter((c) => c?.type === 'thinking')
      .map((c) => cleanString(c.thinking, MAX_LINE))
      .join('\n'),
    tools: content
      .filter((c) => c?.type === 'toolCall')
      .map((c) => ({
        id: cleanString(c.id),
        name: cleanString(c.name),
        args: c.arguments,
        status: 'pending',
      })),
    timestamp: message.timestamp ?? null,
    usage: usageOf(message.usage),
    model: message.model ? [message.provider, message.model].filter(Boolean).join('/') : undefined,
    stopReason: cleanString(message.stopReason, 40) || undefined,
    error: message.errorMessage ? diagnostic(message.errorMessage) : undefined,
    toolCallId: cleanString(message.toolCallId) || undefined,
    toolName: cleanString(message.toolName) || undefined,
    ...(message.role === 'toolResult' && message.toolName?.startsWith?.('browser_') && record(message.details) ? { details: message.details } : {}),
    isError: message.isError === true,
  };
}

/** Stateless projection of documented Prime Agent JSON events to GUI events. */
export function normalizeEvent(event) {
  if (!record(event)) return [];
  switch (event.type) {
    case 'session':
      return [{ kind: 'session', sessionId: cleanString(event.id), cwd: cleanString(event.cwd, 32768) }];
    case 'message_start':
      return [{ kind: 'message_start', role: cleanString(event.message?.role, 40) }];
    case 'message_update': {
      const update = event.assistantMessageEvent;
      if (!update || typeof update.delta !== 'string') return [];
      // Never infer the delta type from the last content block: tool argument
      // JSON, text and reasoning can be interleaved in a single assistant turn.
      if (update.type === 'text_delta') return [{ kind: 'text', delta: update.delta }];
      if (update.type === 'thinking_delta') return [{ kind: 'thinking', delta: update.delta }];
      return [];
    }
    case 'message_end':
      return [{ kind: 'message', message: normalizeMessage(event.message) }];
    case 'tool_execution_start':
      return [
        {
          kind: 'tool_start',
          id: cleanString(event.toolCallId),
          name: cleanString(event.toolName),
          args: event.args,
        },
      ];
    case 'tool_execution_update':
      return [
        {
          kind: 'tool_update',
          id: cleanString(event.toolCallId),
          name: cleanString(event.toolName),
          result: event.partialResult,
        },
      ];
    case 'tool_execution_end':
      return [
        {
          kind: 'tool_end',
          id: cleanString(event.toolCallId),
          name: cleanString(event.toolName),
          result: event.result,
          isError: event.isError === true,
        },
      ];
    case 'auto_retry_start':
      return [
        {
          kind: 'status',
          status: 'retrying',
          message: diagnostic(event.errorMessage),
          attempt: finite(event.attempt),
          delayMs: finite(event.delayMs),
          maxAttempts: finite(event.maxAttempts),
          reason: ['usage', 'unavailable', 'backup'].includes(event.reason) ? event.reason : undefined,
          backupModel: cleanString(event.backupModel, 400) || undefined,
        },
      ];
    case 'auto_retry_end':
      return [
        {
          kind: 'status',
          status: event.success === true ? 'running' : 'retry_failed',
          retryEnded: true,
          message: event.success === true ? undefined : diagnostic(event.finalError),
          attempt: finite(event.attempt),
          restoredModel: cleanString(event.restoredModel, 400) || undefined,
        },
      ];
    case 'compaction_start':
      return [{ kind: 'status', status: 'compacting', message: 'Optimisation du contexte…' }];
    case 'compaction_end':
      return [
        {
          kind: 'status',
          status: 'running',
          message: event.errorMessage ? diagnostic(event.errorMessage) : tr('server.contexte_optimise'),
        },
      ];
    case 'agent_start':
      return [{ kind: 'status', status: 'running' }];
    case 'agent_input':
      return [{ kind: 'status', status: 'running' }];
    case 'agent_end':
      // Nonterminal turn boundary: the run stays alive (background work,
      // resident handle, or scheduler delay). Never emit done here. Only the
      // process close barrier emits done. Later agent_start, input, tool,
      // compaction or retry events resume activity in the UI.
      return [{ kind: 'status', status: 'turn_end' }];
    default:
      return [];
  }
}

/**
 * Per-run projection: normalizeEvent plus native rlm_child_update tracking.
 * Updates cover every descendant. A subagent counts while queued or running,
 * or while a retained one works on a follow-up (activity set). Between root
 * turns the boundary reads `children` instead of `turn_end` while one is
 * active, and follows changes until the next root turn. Presentation only:
 * completion still waits for the native close barrier.
 */
export function createEventProjection() {
  const active = new Set();
  let idle = false;
  let goalKey = null;
  const numbered = goalNumbering();
  const boundary = () => ({ kind: 'status', status: active.size ? 'children' : 'turn_end' });
  return (event) => {
    if (!record(event)) return [];
    if (event.type === 'rlm_child_update') {
      const child = event.child;
      if (!record(child) || typeof child.id !== 'string' || !child.id) return [];
      const waiting = active.size > 0;
      if (['queued', 'running'].includes(child.status) || record(child.activity)) active.add(child.id);
      else active.delete(child.id);
      const events = idle && waiting !== active.size > 0 ? [boundary()] : [];
      // An idle/deleted/crashed retained child no longer owns desktop input.
      // This also covers a child process dying before its extension can release.
      if (!active.has(child.id)) events.push({ kind: 'subagent_idle', agentId: child.id });
      return events;
    }
    if (event.type === 'goal_update') {
      // Accounting updates come with every model call: only a real change is news.
      const goal = publicGoal(event.goal, Date.now());
      if (goal?.error) goal.error = diagnostic(goal.error);
      const key = goal ? JSON.stringify({ ...goal, seconds: 0, at: 0 }) : '';
      if (key === goalKey) return [];
      goalKey = key;
      return [{ kind: 'goal', goal }];
    }
    if (event.type === 'agent_end') {
      idle = true;
      return [boundary()];
    }
    if (event.type === 'agent_start' || event.type === 'agent_input') idle = false;
    const events = normalizeEvent(event);
    if (event.type === 'message_end') numbered(events[0].message);
    return events;
  };
}

/**
 * The agents of Studio. `start(input)` resolves a handle { sessionId, opened, done, respond(),
 * cancel() }; `onEvent` receives normalized events and one final `done`. An HTTP disconnect does
 * not cancel a run: the server owns its lifetime.
 */
export function createAgentRuntime(options = {}) {
  const agentHome = resolve(
    options.agentHome || process.env.PRIME_AGENT_CODING_AGENT_DIR || join(homedir(), '.prime', 'agent'),
  );
  const sessionDir = resolve(
    options.sessionDir || process.env.PRIME_AGENT_SESSION_DIR || join(agentHome, 'sessions'),
  );
  const cli = discoverEngine(options.cliPath);
  const env = agentEnvironment({ agentHome, sessionDir, env: options.env || process.env });
  // Never the policy of another Studio, inherited from the environment.
  const subagentPolicyFile = options.subagentPolicyFile ? resolve(options.subagentPolicyFile) : '';
  const engine =
    options.engine ||
    (cli &&
      createRustEngine({
        cli,
        env,
        root: resolve(options.kernelRoot || ROOT),
        agentHome,
        sessionDir,
        cwd: ROOT,
        roadmap: options.roadmap?.config,
        knowledge: options.knowledge?.dataDir
          ? { dataDir: resolve(options.knowledge.dataDir), agentHome, sessionDir }
          : undefined,
        subagentPolicyFile,
        browserTool: options.browserTool,
        showPage: options.showPage,
        computerTool: options.computerTool,
        openConversation: options.openConversation,
        onSessionWoken: options.onSessionWoken,
        onWakeUps: options.onWakeUps,
        onDiagnostic: ({ kind, message }) => console.error(`[${kind}] ${diagnostic(message)}`),
      }));
  const active = new Set();
  const modelAvailability = options.modelAvailability || createModelAvailability();
  const pendingStarts = new Set();
  let closing = false;
  let statusPromise;

  function getStatus() {
    const nodeVersion = process.versions.node;
    if (!cli)
      return Promise.resolve({
        available: false,
        version: null,
        cli: null,
        nodeVersion,
        error: tr('server.moteur_introuvable'),
      });
    return (statusPromise ||= new Promise((done) => {
      execFile(
        cli.path,
        ['--version'],
        { env, windowsHide: true, timeout: 20000, maxBuffer: 256 * 1024 },
        (error, stdout, stderr) =>
          done({
            available: !error,
            version: /\d+\.\d+\S*/.exec(stdout)?.[0] || cli.version,
            cli: cli.path,
            nodeVersion,
            // Settings of Studio that this engine cannot apply. The page leaves them out.
            without: ['subagent-skills', 'shared-memories'],
            ...(error ? { error: diagnostic(stderr || error.message) } : {}),
          }),
      );
    }));
  }

  async function getModels({ refresh = false } = {}) {
    const [custom, settings, auth] = await Promise.all([
      readJson(join(agentHome, 'models.json'), true),
      readJson(join(agentHome, 'settings.json')),
      readJson(join(agentHome, 'auth.json')),
    ]);
    const providers = record(custom.providers) ? withoutStudioModels(custom).providers : {};
    const configured = new Set([...Object.keys(auth), ...Object.keys(providers)]);
    for (const [provider, names] of Object.entries(MODEL_ENV))
      if (names.some((name) => env[name])) configured.add(provider);
    const models = new Map();
    const rawModels = new Map();
    function add(provider, model) {
      if (!record(model) || typeof model.id !== 'string' || !model.id || !provider) return;
      const id = `${cleanString(provider)}/${cleanString(model.id)}`;
      rawModels.set(id, model);
      // Positive allowlist: never return raw model/provider objects, headers,
      // API keys, endpoint URLs, compatibility settings, or auth.json values.
      models.set(id, {
        id,
        name: cleanString(model.name) || cleanString(model.id),
        provider: cleanString(provider),
        reasoning: model.reasoning === true,
        thinkingLevels: (model.thinkingLevels || []).filter((value) => THINKING.has(value)),
        contextWindow: finite(model.contextWindow),
        maxTokens: finite(model.maxTokens),
        ...(model.availability ? { availability: model.availability } : {}),
        ...(Array.isArray(model.input)
          ? { input: model.input.filter((value) => ['text', 'image'].includes(value)) }
          : {}),
      });
    }
    // Without the list of the engine, the models that the user defined or used stay visible.
    const listed = await engine?.models().catch(() => null);
    for (const model of listed || []) add(model.provider, model);
    if (!listed)
      for (const [provider, value] of Object.entries(providers))
        for (const model of Array.isArray(value?.models) ? value.models : []) add(provider, model);
    /** One that the user chose, and that no account opens at the moment. */
    function addMissing(id) {
      const slash = id.indexOf('/');
      if (slash > 0 && slash < id.length - 1 && !models.has(id))
        add(id.slice(0, slash), {
          id: id.slice(slash + 1),
          ...(listed ? { availability: 'unavailable' } : {}),
        });
    }
    for (const value of Array.isArray(settings.recentModels) ? settings.recentModels : [])
      addMissing(
        typeof value === 'string'
          ? value
          : record(value)
            ? `${value.provider || ''}/${value.modelId || value.model || ''}`
            : '',
      );
    const defaultProvider = cleanString(settings.defaultProvider);
    const defaultModel = cleanString(settings.defaultModel);
    const defaultId =
      defaultModel && defaultProvider && !defaultModel.startsWith(`${defaultProvider}/`)
        ? `${defaultProvider}/${defaultModel}`
        : defaultModel;
    addMissing(defaultId);
    const availability = await modelAvailability.apply([...models.values()], {
      refresh,
      customProviders: providers,
      skipIds: new Set(
        [...rawModels].filter(([, model]) => model.openRouterPublic === false).map(([id]) => id),
      ),
    });
    return {
      models: availability.models.sort(
        (a, b) => a.provider.localeCompare(b.provider) || a.name.localeCompare(b.name),
      ),
      configuredProviders: [...new Set([...configured, ...(listed || []).map(({ provider }) => provider)])],
      refreshing: availability.refreshing,
      default: {
        model: defaultId || null,
        thinking: THINKING.has(settings.defaultThinkingLevel) ? settings.defaultThinkingLevel : 'medium',
      },
    };
  }

  function run(input, images = []) {
    const handle = engine.start({
      input,
      images,
      instructions: [DISPLAY_INSTRUCTIONS, subagentInstruction(input.cwd, subagentPolicyFile)],
      project: createEventProjection(),
      diagnostic,
      emit(event) {
        try {
          input.onEvent?.(event);
        } catch {
          /* Observers cannot interrupt process cleanup. */
        }
      },
    });
    active.add(handle);
    void handle.done.then(() => active.delete(handle));
    return handle;
  }

  async function startInner(input) {
    if (closing) throw new Error(tr('server.le_runtime_est_en_cours_d_arret'));
    if (!engine) throw new Error(tr('server.moteur_introuvable'));
    if (!record(input)) throw new TypeError(tr('server.parametres_de_session_invalides'));
    if (
      typeof input.cwd !== 'string' ||
      !isAbsolute(input.cwd) ||
      !(await stat(input.cwd).catch(() => null))?.isDirectory()
    )
      throw new Error(tr('server.le_dossier_du_projet_est_introuvable'));
    const images = validateImages(input.images);
    if (typeof input.message !== 'string' || (!input.message.trim() && !images.length && !input.wakeUp))
      throw new Error('Le message est vide.');
    if (Buffer.byteLength(input.message) > 512 * 1024)
      throw new Error(tr('server.le_message_depasse_512_ko'));
    for (const field of ['model', 'provider'])
      if (
        input[field] != null &&
        (typeof input[field] !== 'string' || input[field].length > 500 || /[\x00-\x1f]/.test(input[field]))
      )
        throw new Error(`${field} invalide.`);
    // A saved providerBackupModel would let the native retry silently switch
    // provider and billing on quota or outage. Studio refuses the run with a
    // reset pointer instead of guessing another model.
    const { providerBackupModel } = await readJson(join(agentHome, 'settings.json'));
    if (typeof providerBackupModel === 'string' && providerBackupModel.trim())
      throw new Error(tr('server.backup_model_reset_required'));
    if (input.thinking && !THINKING.has(input.thinking)) throw new Error('Niveau de réflexion invalide.');
    if (input.sessionId && !/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(input.sessionId))
      throw new Error('Identifiant de session invalide.');
    if (
      input.sessionFile &&
      (!isAbsolute(input.sessionFile) || !(await stat(input.sessionFile).catch(() => null))?.isFile())
    )
      throw new Error(tr('server.fichier_de_session_introuvable'));
    await mkdir(sessionDir, { recursive: true });
    if (closing) throw new Error(tr('server.le_runtime_est_en_cours_d_arret'));
    return run(input, images);
  }

  function start(input) {
    const pending = startInner(input);
    pendingStarts.add(pending);
    const settled = () => pendingStarts.delete(pending);
    pending.then(settled, settled);
    return pending;
  }

  return {
    agentHome,
    sessionDir,
    getStatus,
    getModels,
    start,
    getLiveEndpoint: () => engine?.liveEndpoint() || null,
    ...(engine
      ? {
          follow: run,
          listCommands: engine.commands,
          freeSessions: engine.free,
          manageWakeUp: engine.manageWakeUp,
          asideMemories: engine.asideMemories,
          enginePython: engine.python,
          complete: engine.complete,
        }
      : {}),
    async close() {
      closing = true;
      await Promise.allSettled([...pendingStarts, ...[...active].map((handle) => handle.cancel())]);
      await engine?.close();
      await modelAvailability.close();
    },
  };
}
