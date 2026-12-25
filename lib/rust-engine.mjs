import { readdir, readFile, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { formatMessage as tr } from '../public/i18n-core.js';
import { createOwnedDaemon } from './daemon.mjs';
import { DaemonClient } from './daemon-client.mjs';
import { goalText } from './goal.mjs';

// From 0.10, Prime Agent is a Rust binary: no JavaScript to import or patch.
// Studio drives it through its daemon protocol only.
const THINKING = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
// Windows worker startup can be slow under antivirus scanning.
const CREATE_TIMEOUT = 120000;

/** Same rule as the engine: xhigh and max exist only when the model maps them. */
export function supportedThinking(model) {
  if (!model?.reasoning) return ['off'];
  return THINKING.filter((level) => {
    const mapped = model.thinkingLevelMap?.[level];
    return mapped !== null && (mapped !== undefined || !['xhigh', 'max'].includes(level));
  });
}

function autonomousFailure(state) {
  if (!state?.enabled) return false;
  if (state.gates?.commands?.length) return !!state.lastGateFailure;
  const { limits = {} } = state;
  return (
    state.continuationsUsed >= limits.maxContinuations ||
    state.turnsUsed >= limits.maxTurns ||
    state.tokensUsed >= limits.maxTokens ||
    (state.startedAt !== undefined && Date.now() - state.startedAt >= limits.timeoutMs)
  );
}

// The engine writes Windows verbatim paths (\\?\C:\...) in its delegation ledger.
const plainPath = (path) => (typeof path === 'string' ? path.replace(/^\\\\\?\\(?!UNC\\)/, '') : '');
const samePath = (a, b) =>
  process.platform === 'win32' ? resolve(a).toLowerCase() === resolve(b).toLowerCase() : resolve(a) === resolve(b);

/** Read-only view of the delegations recorded for this session folder. */
export async function readRustEdges(agentHome, sessionDir) {
  const directory = join(agentHome, 'rlm-ledger');
  const edges = new Map();
  for (const name of await readdir(directory).catch(() => [])) {
    if (!name.endsWith('.jsonl')) continue;
    const rows = [];
    for (const line of (await readFile(join(directory, name), 'utf8')).split('\n')) {
      try {
        if (line.trim()) rows.push(JSON.parse(line));
      } catch {
        // The last line can still be in flight.
      }
    }
    const meta = rows.find((row) => row.op === 'meta');
    if (meta && !samePath(plainPath(meta.sessionsDir), sessionDir)) continue;
    for (const row of rows) {
      const child = plainPath(row.child);
      if (row.op === 'spawn') edges.set(child, { ...row, child, parent: plainPath(row.parent) });
      else if (row.op === 'rename' && edges.has(child)) edges.get(child).name = row.name;
      else if (row.op === 'delete') edges.delete(child);
    }
  }
  const exists = (path) => stat(path).then((info) => info.isFile(), () => false);
  const alive = await Promise.all(
    [...edges.values()].map(async (edge) => (await exists(edge.child)) && (await exists(edge.parent))),
  );
  return [...edges.values()].filter((_edge, index) => alive[index]);
}

export function createRustEngine({ cli, env, agentHome, sessionDir, cwd: daemonCwd, onDiagnostic }) {
  // Sessions of running turns, for steering, the queue and the Agents tab.
  const bindings = new Map();
  let daemon;

  async function connect() {
    daemon ||= createOwnedDaemon({ cli, env, cwd: daemonCwd, onDiagnostic }, { loadClient: async () => DaemonClient });
    const { socketPath } = await daemon.ensureReady();
    const client = new DaemonClient(socketPath);
    await client.connect(10000);
    await client.waitForHello(10000);
    return client;
  }

  /** One read outside any conversation, through a session that is never saved. */
  async function ask(cwd, type) {
    const client = await connect();
    try {
      const { activeSessionId } = await client.call(
        { type: 'create', noSession: true, lifecycle: 'client_owned', config: { cwd, sessionDir } },
        CREATE_TIMEOUT,
      );
      try {
        return await client.call({ type, activeSessionId });
      } finally {
        await client.request({ type: 'complete_owned_session', activeSessionId }).catch(() => {});
      }
    } finally {
      client.close();
    }
  }

  /** One turn: open or resume the session, send the message, wait for the last delegated agent. */
  function start({ input, images, instructions, project, diagnostic, emit }) {
    const cwd = resolve(input.cwd);
    let sessionId = input.sessionId || null;
    let client, active, failure, providerFailure, closing, complete;
    let stopped = false;
    const done = new Promise((resolvePromise) => (complete = resolvePromise));

    // Rules of runtime/session-goal.mjs: only the user restarts a goal, and three automatic
    // continuations in a row without a tool call pause it.
    let idleTurns = 0;
    let idleGoal = false;
    const pauseGoal = () =>
      client.request({ type: 'retire_continuations', activeSessionId: active }, 5000).catch(() => {});
    function watchGoal(message) {
      const kind = message.customType === 'goal_context' && message.details?.kind;
      // The first notice after a command is the user's own start, not a continuation.
      if (message.customType === 'session_slash_command') idleTurns = -1;
      else if (kind === 'continuation') idleTurns++;
      else if (message.role !== 'assistant' || message.content?.some?.((part) => part.type === 'toolCall'))
        idleTurns = 0;
      else if (idleTurns >= 3) {
        idleGoal = true;
        void pauseGoal();
      }
    }

    function observe(message) {
      if (!active || message.activeSessionId !== active) return;
      if (message.type === 'session_closed' && !closing) failure ||= tr('server.session_fermee_par_le_moteur');
      if (message.type !== 'session_event') return;
      const { event } = message;
      const answer = event.type === 'message_end' && event.message?.role === 'assistant' ? event.message : null;
      if (answer?.stopReason === 'error')
        providerFailure =
          diagnostic(answer.errorMessage) || tr('server.le_fournisseur_de_modele_a_renvoye_une_erreur');
      // Refused before any answer: unknown model, missing credentials.
      if (event.type === 'turn_end' && typeof event.error === 'string') providerFailure = diagnostic(event.error);
      if (event.type === 'auto_retry_end' && event.success === true) providerFailure = undefined;
      if (event.type === 'message_end' && event.message) watchGoal(event.message);
      if (event.type === 'goal_update' && idleGoal && event.goal?.status === 'paused')
        event.goal.lastReason = 'studio:idle';
      for (const normalized of project(event)) emit(normalized);
    }

    async function run() {
      client = await connect();
      if (stopped) return;
      client.onMessage(observe);
      const slash = input.model?.indexOf('/') ?? -1;
      const provider = input.provider || (slash > 0 ? input.model.slice(0, slash) : undefined);
      const model = !input.provider && slash > 0 ? input.model.slice(slash + 1) : input.model;
      const file = input.sessionFile || (input.sessionId && join(sessionDir, `${input.sessionId}.jsonl`));
      const session = await client.call(
        {
          type: 'create',
          lifecycle: 'client_owned',
          ...(file ? { sessionPath: file } : {}),
          config: {
            cwd,
            sessionDir,
            executionMode: 'rpc',
            ...(provider ? { provider } : {}),
            ...(model ? { model } : {}),
            ...(input.thinking ? { thinking: input.thinking } : {}),
            appendSystemPrompt: instructions,
          },
        },
        CREATE_TIMEOUT,
      );
      active = session.activeSessionId;
      sessionId = session.sessionId;
      bindings.set(sessionId, {
        sessionId,
        activeSessionId: active,
        ownerClientId: client.protocolClientId,
        sessionFile: session.sessionFile,
      });
      if (stopped) return;
      // Studio reads the history on disk: ask only for the live events.
      const { snapshot } = await client.call({
        type: 'attach',
        activeSessionId: active,
        capabilities: ['event_sequence', 'slim_attach', 'windowed_snapshot', 'elide_snapshot_images'],
      });
      if (stopped) return;
      emit({ kind: 'session', sessionId, cwd });
      if (snapshot?.state?.goal?.status === 'active') await pauseGoal();
      await client.call({
        type: 'prompt',
        activeSessionId: active,
        // Unlike the TypeScript engine, this one reads a goal over several lines.
        message: goalText(input.message.trim()) || 'Analyse les images jointes.',
        ...(images.length ? { images } : {}),
      });
      const autonomous = await client.call(
        { type: 'wait_for_headless_completion', activeSessionId: active, waitForRlmQuiescence: true },
        0,
      );
      if (autonomousFailure(autonomous)) failure = 'La vérification autonome du moteur n’a pas abouti.';
    }

    // Ends the worker and its delegated agents, then frees the session file for the next message.
    function close() {
      return (closing ||= (async () => {
        bindings.delete(sessionId);
        if (active)
          await client.request({ type: 'complete_owned_session', activeSessionId: active }, 20000).catch(() => {});
        client?.close();
        const error = stopped ? undefined : failure || providerFailure;
        const event = {
          kind: 'done',
          sessionId,
          status: stopped ? 'stopped' : error ? 'failed' : 'completed',
          code: error ? 1 : 0,
          ...(error ? { error } : {}),
        };
        emit(event);
        complete(event);
      })());
    }

    run()
      .catch((error) => (failure ||= diagnostic(error.message)))
      .finally(close);

    return {
      pid: daemon?.pid,
      get sessionId() {
        return sessionId;
      },
      done,
      respond: async () => {
        throw new Error(tr('questions.closed'));
      },
      async cancel() {
        if (!stopped && !closing) {
          stopped = true;
          if (active) {
            // The abort is only acknowledged: wait for the turn to settle, so that the
            // partial answer reaches the history before the session closes.
            await pauseGoal();
            await client.request({ type: 'abort', activeSessionId: active }, 5000).catch(() => {});
            await client
              .request({ type: 'wait_for_idle', activeSessionId: active, timeoutMs: 10000 }, 12000)
              .catch(() => {});
            void close();
          }
        }
        return done;
      },
    };
  }

  return {
    start,
    catalog: {
      async read() {
        const { models } = await ask(agentHome, 'get_available_models');
        return {
          models: models.map((model) => ({ ...model, thinkingLevels: supportedThinking(model) })),
          configuredProviders: [...new Set(models.map((model) => model.provider))],
          refreshing: false,
        };
      },
      async close() {},
    },
    /** Same shape as scripts/command-catalog-worker.mjs. */
    async commands(cwd) {
      const { commands } = await ask(cwd, 'get_commands');
      return {
        commands: commands.map(({ name, description, source, sourceInfo, argumentHint }) => ({
          name,
          description,
          source,
          sourceInfo: { scope: sourceInfo?.scope, path: sourceInfo?.path },
          builtin: sourceInfo?.source === 'builtin',
          argumentHint: argumentHint || (source === 'skill' ? '[consignes]' : '[arguments]'),
        })),
        builtins: ['compact', 'refine', 'goal', 'autonomous'].map((name) => ({ name })),
        diagnostics: [],
      };
    },
    liveEndpoint: () =>
      daemon
        ? {
            Client: DaemonClient,
            socketPath: daemon.socketPath,
            supervisorPid: daemon.pid,
            resolveOwner: async (id, cwd) => ({ ...bindings.get(id), cwd }),
          }
        : null,
    close: async () => daemon?.close(),
  };
}
