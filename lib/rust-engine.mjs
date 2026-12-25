import { readdir, readFile, stat } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { formatMessage as tr } from '../public/i18n-core.js';
import { createOwnedDaemon } from './daemon.mjs';
import { DaemonClient } from './daemon-client.mjs';
import { goalText } from './goal.mjs';
import { createNativeInteractions } from './native-interactions.mjs';
import { readRoadmapSessionHeader } from './roadmap-bridge.mjs';
import { createStudioTools } from './studio-tools.mjs';
import studioQuestion from '../runtime/studio-question-extension.mjs';
import { validateQuestions } from '../runtime/studio-question-protocol.mjs';
import studioRoadmap from '../runtime/studio-roadmap-extension.mjs';
import studioKnowledge from '../runtime/studio-knowledge-extension.mjs';

// From 0.10, Prime Agent is a Rust binary: no JavaScript to import or patch.
// Studio drives it through its daemon protocol only.
const THINKING = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
// Windows worker startup can be slow under antivirus scanning.
const CREATE_TIMEOUT = 120000;
const PYTHON_MODULE = join(dirname(fileURLToPath(import.meta.url)), '../runtime/rust-skills/prime-studio');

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

const answerText = (answers, language = 'fr') =>
  answers
    .map(
      ({ question, answer, skipped }) =>
        `${tr('questions.title', {}, language)} — ${question}\n→ ${skipped ? tr('questions.skipped', {}, language) : answer}`,
    )
    .join('\n\n');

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

// A Python cell leaves the foreground after three minutes at most, so a question never holds
// one: it returns at once, and the answer becomes the next message of the conversation.
const questionTool = (host) =>
  studioQuestion({
    registerTool: (tool) =>
      host.registerTool({
        ...tool,
        offered: (session) => !!session.context?.ask,
        promptGuidelines: [
          '`question` returns at once and the answer arrives later, as a message. Finish the work that does not depend on it, then end your turn. Never ask the same question twice.',
        ],
        async execute(id, params, _signal, onUpdate, context) {
          if (!context.ask)
            throw new Error(
              context.agentId
                ? 'Only the main agent can question the user. Ask your parent agent.'
                : 'The user turned questions off for this conversation. Decide, and state your assumption.',
            );
          validateQuestions(params.questions);
          context.ask(() => tool.execute(id, params, undefined, onUpdate, context));
          const text = 'Shown to the user. The answer will arrive as a message: end your turn once nothing else is left to do.';
          return { content: [{ type: 'text', text }] };
        },
      }),
  });

// The user's setting for conversations that an agent opens by itself (rlm.create_session).
const newConversationTool = (authorizeSession) => (host) =>
  host.registerTool({
    name: 'new_conversation',
    internal: true,
    parameters: {
      type: 'object',
      required: ['prompt'],
      properties: { prompt: { type: 'string' }, name: { type: ['string', 'null'] } },
    },
    async execute(_id, { prompt, name }, signal, _onUpdate, context) {
      const allowed = await authorizeSession(
        {
          sessionId: context.sessionManager.getSessionId(),
          name: name?.slice(0, 200),
          prompt: prompt.length > 2000 ? prompt.slice(0, 2000) + '…' : prompt,
        },
        signal,
      );
      if (!allowed) throw new Error('The user did not allow this new conversation.');
      return { content: [{ type: 'text', text: 'true' }] };
    },
  });

export function createRustEngine({
  cli,
  env,
  agentHome,
  sessionDir,
  cwd: daemonCwd,
  roadmap = null,
  knowledge = null,
  authorizeSession = async () => true,
  onDiagnostic,
}) {
  // Sessions of running turns, for the tools, steering, the queue and the Agents tab.
  const bindings = new Map();
  let daemon;
  const tools = createStudioTools({
    extensions: [
      questionTool,
      (host) => studioRoadmap(host, roadmap),
      (host) => studioKnowledge(host, knowledge),
      newConversationTool(authorizeSession),
    ],
    resolveSession,
  });

  /** The run in progress behind a session: its own, or the one that delegated to it. */
  async function resolveSession(id) {
    if (bindings.has(id)) return bindings.get(id);
    const edges = await readRustEdges(agentHome, sessionDir);
    const own = edges.find((edge) => basename(edge.child, '.jsonl') === id);
    for (let edge = own, depth = 0; edge && depth < 32; depth++) {
      const { parent } = edge;
      const root = [...bindings.values()].find((binding) => samePath(binding.sessionFile, parent));
      if (root) {
        const roots = [sessionDir, join(agentHome, 'session-artifacts')];
        const { cwd } = await readRoadmapSessionHeader(own.child, roots);
        const agentId = own.childId;
        return {
          sessionId: id,
          sessionFile: own.child,
          cwd,
          agentId,
          rootId: root.sessionId,
          sharedMemories: root.sharedMemories,
          context: { agentId },
        };
      }
      edge = edges.find((item) => samePath(item.child, parent));
    }
    return null;
  }

  async function connect() {
    env.PRIME_STUDIO_TOOLS = await tools.endpoint();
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
    let goalActive = false;
    const done = new Promise((resolvePromise) => (complete = resolvePromise));

    const dialogs = new Map();
    const answers = new Set();
    const interactions = createNativeInteractions({
      // Once sent, the answer shows as a message: the card has nothing left to say.
      emit: (event) => emit({ ...event, request: { ...event.request, answeredInMessage: true } }),
      send({ id, value }) {
        interactions.consume({ type: 'response', command: 'extension_ui_response', id, success: true });
        dialogs.get(id)?.(value);
        dialogs.delete(id);
      },
    });
    const dialog = (method, detailName) => (title, detail) =>
      new Promise((resolvePromise) => {
        const id = randomUUID();
        dialogs.set(id, resolvePromise);
        interactions.consume({ type: 'extension_ui_request', id, method, title, [detailName]: detail });
      });
    const ui = { select: dialog('select', 'options'), input: dialog('input', 'placeholder') };
    const send = (message, streamingBehavior) =>
      client.call({ type: 'prompt', activeSessionId: active, message, streamingBehavior, queueIfBusy: true });
    function ask(show) {
      const answer = (async () => {
        // A goal would go on without the answer.
        const held = goalActive;
        if (held) await pauseGoal();
        const { details } = await show();
        if (stopped || closing) return;
        await send(answerText(details.answers, input.browserLanguage), 'steer');
        if (held) await send('/goal resume', 'followUp');
      })()
        .catch((error) => (failure ||= diagnostic(error.message)))
        .finally(() => answers.delete(answer));
      answers.add(answer);
    }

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
      if (message.type === 'session_closed' && !closing) {
        failure ||= tr('server.session_fermee_par_le_moteur');
        void close();
      }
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
      if (event.type === 'goal_update') {
        goalActive = event.goal?.status === 'active';
        if (idleGoal && event.goal?.status === 'paused') event.goal.lastReason = 'studio:idle';
      }
      if (event.type === 'agent_end') tools.end((session) => session.sessionId === sessionId);
      for (const normalized of project(event)) {
        if (normalized.kind === 'subagent_idle')
          tools.end((session) => session.agentId === normalized.agentId);
        emit(normalized);
      }
    }

    async function run() {
      const context = { ui, ...(input.allowQuestions === true ? { ask } : {}) };
      client = await connect();
      if (stopped) return;
      client.onMessage(observe);
      const lost = new Promise((_resolve, reject) => client.onClose(reject));
      lost.catch(() => {});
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
            skills: [PYTHON_MODULE],
            appendSystemPrompt: [...instructions, tools.describe({ context })],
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
        cwd,
        context,
        sharedMemories: input.sharedMemories === true,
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
      for (;;) {
        const autonomous = await client.call(
          { type: 'wait_for_headless_completion', activeSessionId: active, waitForRlmQuiescence: true },
          0,
        );
        // The agent waits for an answer: the run goes on with it.
        if (answers.size) await Promise.race([...answers, lost]);
        else {
          if (autonomousFailure(autonomous)) failure = 'La vérification autonome du moteur n’a pas abouti.';
          return;
        }
        if (stopped || closing) return;
      }
    }

    // Ends the worker and its delegated agents, then frees the session file for the next message.
    function close() {
      return (closing ||= (async () => {
        bindings.delete(sessionId);
        tools.end((session) => session.sessionId === sessionId || session.rootId === sessionId);
        interactions.close();
        for (const settle of dialogs.values()) settle();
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
      respond: (id, response) => interactions.respond(id, response),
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
    async close() {
      await daemon?.close();
      tools.close();
    },
  };
}
