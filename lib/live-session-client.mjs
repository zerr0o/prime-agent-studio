import { formatMessage as tr } from '../public/i18n-core.js';
import { queuedAgentMessage } from '../public/agent-messages.js';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { isAbsolute, resolve } from 'node:path';
import { validateImages } from './images.mjs';
import { parseCommand, SESSION_COMMANDS } from './commands.mjs';
import { sanitizeContextUsage } from './session-inspector.mjs';
import { cwdKey } from './store.mjs';

const idPattern = /^[A-Za-z0-9][A-Za-z0-9_-]{0,199}$/;
const laneNames = new Set(['steering', 'followUp']);
const canonical = cwdKey;
const socketKey = (path) => (process.platform === 'win32' ? path.toLowerCase() : resolve(path));
const record = (value) => value && typeof value === 'object' && !Array.isArray(value);

export class LiveSessionError extends Error {
  constructor(status, message, code = 'live_session_unavailable') {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const unavailable = () =>
  new LiveSessionError(409, tr('server.cette_session_n_est_plus_disponible_en_direct'));

function validateTarget(sessionId, cwd) {
  if (
    typeof sessionId !== 'string' ||
    !idPattern.test(sessionId) ||
    typeof cwd !== 'string' ||
    !isAbsolute(cwd) ||
    cwd.length > 32768
  ) {
    throw new LiveSessionError(
      400,
      tr('server.la_session_ou_le_dossier_du_projet_est_invalide'),
      'invalid_target',
    );
  }
}

function validateText(text, { blank = false } = {}) {
  if (
    typeof text !== 'string' ||
    (!blank && !text.trim()) ||
    text.includes('\0') ||
    Buffer.byteLength(text) > 512 * 1024
  ) {
    throw new LiveSessionError(400, tr('server.le_message_est_vide_ou_depasse_512_ko'), 'invalid_message');
  }
  return text;
}

function commandCounter(identity) {
  const bytes = identity ? createHash('sha256').update(identity).digest().subarray(0, 6) : randomBytes(6);
  // The native CLI starts at zero. Separate observer counters also prevent its
  // command journal from confusing concurrent sockets sharing one owner ID.
  return 2 ** 50 + bytes.readUIntBE(0, 6);
}

/** What a session does at the moment. */
function occupation(state) {
  const result = {};
  for (const name of ['isStreaming', 'isCompacting', 'isBashRunning', 'isRunningTools', 'hasRunningSubagents'])
    if (typeof state[name] === 'boolean') result[name] = state[name];
  // A command that goes on after the turn: the engine calls the session idle.
  if (typeof state.isSessionActive === 'boolean')
    result.isSessionActive = state.isSessionActive || state.hasBackgroundWakeWork === true;
  return result;
}
/** The live sessions of the agents of a conversation, at every level. */
export function sessionsBelow(sessions, rootId) {
  const family = new Set([rootId]);
  for (let size = 0; size < family.size; ) {
    size = family.size;
    for (const { sessionId, parentSessionId } of sessions)
      if (family.has(parentSessionId)) family.add(sessionId);
  }
  family.delete(rootId);
  return sessions.filter(({ sessionId }) => family.has(sessionId));
}
function activityOf(session) {
  if (session?.isRunningTools || session?.isBashRunning) return { kind: 'executing', toolName: 'ipython' };
  if (session?.isStreaming || session?.isCompacting) return { kind: 'writing' };
  if (session?.hasRunningSubagents || session?.hasBackgroundWakeWork) return { kind: 'waiting' };
}
/** The engine names the direct sub-agents only. What each of them does, and the agents below, are in
 *  its list of sessions. Paths and credentials stay in the engine. */
function liveAgents(children, sessions, rootId) {
  const bySession = new Map(sessions.map((session) => [session.sessionId, session]));
  const live = new Map(
    sessionsBelow(sessions, rootId).map((session) => [session.activeSessionId, session]),
  );
  const direct = new Set(children.map(({ activeSessionId }) => activeSessionId));
  const deeper = [...live.values()]
    .filter(({ activeSessionId }) => !direct.has(activeSessionId))
    .map((session) => ({
      id: session.rlmChildId,
      activeSessionId: session.activeSessionId,
      sessionName: session.sessionName,
      model: session.model?.provider ? `${session.model.provider}/${session.model.id}` : undefined,
      status: session.lastError ? 'error' : activityOf(session) ? 'running' : 'done',
      error: session.lastError,
    }));
  return [...children, ...deeper].map((child) => {
    const session = live.get(child.activeSessionId);
    return {
      id: child.id,
      parentId: bySession.get(session?.parentSessionId)?.rlmChildId,
      sessionName: child.sessionName,
      model: child.model,
      thinkingLevel: session?.thinkingLevel,
      label: child.label,
      status: child.status,
      durationMs: child.durationMs,
      answerPreview: child.answerPreview,
      toolUseCount: session?.toolUseCount,
      progressNote: session?.progressNote,
      lastActivityAt: Date.parse(session?.lastActivityAt) || undefined,
      activity: activityOf(session),
      error: child.error,
    };
  });
}

/** Commands for an existing GUI-owned session; never creates or resumes one. */
export function createLiveSessionClient(options) {
  const { Client, socketPath, supervisorPid, supervisorProcessStartId, resolveOwner } = options;
  if (
    typeof Client !== 'function' ||
    typeof resolveOwner !== 'function' ||
    typeof socketPath !== 'string' ||
    !socketPath ||
    socketPath.includes('\0')
  ) {
    throw new LiveSessionError(400, tr('server.le_point_d_acces_au_moteur_est_invalide'), 'invalid_endpoint');
  }
  const timeout = options.timeout ?? 10000;
  let closed = false;
  const clients = new Set();
  async function request(client, command, { mutation = false } = {}) {
    let response;
    try {
      response = await client.request(command, timeout, { recoverable: false });
    } catch {
      throw mutation
        ? new LiveSessionError(
            503,
            tr('server.le_moteur_n_a_pas_confirme_cette_action_verifiez_la_file_avant_de'),
            'delivery_uncertain',
          )
        : unavailable();
    }
    if (!response?.success)
      throw new LiveSessionError(
        409,
        tr('server.le_moteur_a_refuse_cette_action_sur_la_session_active'),
        'native_rejected',
      );
    return response.data;
  }

  async function open(owner) {
    if (closed) throw unavailable();
    let client;
    try {
      client = new Client(socketPath);
      if (typeof client.requestId !== 'number') throw unavailable();
      client.protocolClientId = owner.ownerClientId;
      client.requestId = commandCounter();
      clients.add(client);
      await client.connect(Math.min(timeout, 2000));
      const hello = await client.waitForHello(Math.min(timeout, 3000));
      if (
        (supervisorPid !== undefined && hello.supervisorPid !== supervisorPid) ||
        (supervisorProcessStartId !== undefined &&
          hello.supervisorProcessStartId !== supervisorProcessStartId) ||
        (typeof hello.socketPath === 'string' && socketKey(hello.socketPath) !== socketKey(socketPath))
      )
        throw unavailable();
      return client;
    } catch {
      client?.close();
      clients.delete(client);
      throw unavailable();
    }
  }

  function validateOwner(owner, sessionId, cwd) {
    if (
      !record(owner) ||
      owner.sessionId !== sessionId ||
      typeof owner.cwd !== 'string' ||
      canonical(owner.cwd) !== canonical(cwd) ||
      typeof owner.activeSessionId !== 'string' ||
      !idPattern.test(owner.activeSessionId) ||
      typeof owner.ownerClientId !== 'string' ||
      !owner.ownerClientId ||
      owner.ownerClientId.length > 300 ||
      /[\x00-\x1f]/.test(owner.ownerClientId)
    )
      throw unavailable();
  }

  async function inspect(client, owner, sessionId, cwd) {
    const state = await request(client, { type: 'get_state', activeSessionId: owner.activeSessionId });
    const { header } =
      (await request(client, { type: 'get_session_header', activeSessionId: owner.activeSessionId })) || {};
    if (
      !record(state) ||
      state.sessionId !== sessionId ||
      (state.activeSessionId ?? state.id) !== owner.activeSessionId ||
      typeof state.cwd !== 'string' ||
      canonical(state.cwd) !== canonical(cwd) ||
      !record(header) ||
      header.type !== 'session' ||
      header.id !== sessionId ||
      typeof header.cwd !== 'string' ||
      canonical(header.cwd) !== canonical(cwd) ||
      (owner.sessionFile &&
        (typeof state.sessionFile !== 'string' ||
          canonical(owner.sessionFile) !== canonical(state.sessionFile)))
    )
      throw unavailable();
    return state;
  }

  async function snapshot(client, owner, sessionId, cwd, knownState) {
    const state = knownState || (await inspect(client, owner, sessionId, cwd));
    const queue = await request(client, { type: 'get_queue', activeSessionId: owner.activeSessionId });
    if (
      !record(queue) ||
      !Array.isArray(queue.steering) ||
      !Array.isArray(queue.followUp) ||
      [...queue.steering, ...queue.followUp].some((text) => typeof text !== 'string')
    )
      throw unavailable();
    const publicState = occupation(state);
    if (Number.isSafeInteger(state.messageCount)) publicState.messageCount = state.messageCount;
    return {
      available: true,
      sessionId,
      activeSessionId: owner.activeSessionId,
      cwd: resolve(cwd),
      steering: queue.steering,
      followUps: queue.followUp,
      state: publicState,
      capabilities: { mutateQueue: client.supportsServerCapability('queue_message_mutation') },
    };
  }

  async function withSession(sessionId, cwd, action) {
    validateTarget(sessionId, cwd);
    let owner;
    try {
      owner = await resolveOwner(sessionId, cwd);
    } catch {
      throw unavailable();
    }
    validateOwner(owner, sessionId, cwd);
    const client = await open(owner);
    try {
      const state = await inspect(client, owner, sessionId, cwd);
      return await action(client, owner, state);
    } finally {
      // No detach/complete_owned_session: another socket still owns this worker.
      client.close();
      clients.delete(client);
    }
  }

  async function afterMutation(client, owner, sessionId, cwd) {
    try {
      return await snapshot(client, owner, sessionId, cwd);
    } catch {
      return null;
    }
  }

  return {
    setThinking(sessionId, cwd, level) {
      if (!['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'].includes(level))
        throw new LiveSessionError(400, tr('server.niveau_de_reflexion_invalide'));
      return withSession(sessionId, cwd, async (client, owner) => {
        await request(
          client,
          { type: 'set_thinking_level', activeSessionId: owner.activeSessionId, level },
          { mutation: true },
        );
        const state = await inspect(client, owner, sessionId, cwd);
        if (!['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'].includes(state.thinkingLevel))
          throw unavailable();
        return state.thinkingLevel;
      });
    },
    getSnapshot(sessionId, cwd) {
      return withSession(sessionId, cwd, (client, owner, state) =>
        snapshot(client, owner, sessionId, cwd, state),
      );
    },
    getInspector(sessionId, cwd) {
      return withSession(sessionId, cwd, async (client, owner, state) => {
        const { activeSessionId } = owner;
        const { children } = (await request(client, { type: 'get_rlm_children', activeSessionId })) || {};
        const { sessions } = (await request(client, { type: 'list' })) || {};
        if (!Array.isArray(children) || !Array.isArray(sessions)) throw unavailable();
        const agents = liveAgents(children, sessions, sessionId);
        // A duplicate may be outside the 200 rows displayed by the inspector.
        const seen = new Set(), duplicates = new Set();
        for (const { id } of agents) {
          if (seen.has(id)) duplicates.add(id);
          seen.add(id);
        }
        // Accurate live context usage comes from get_connection_state only.
        // Never derive it from cumulative token totals. Hide when unavailable.
        let contextUsage;
        try {
          const connection = await request(client, {
            type: 'get_connection_state',
            activeSessionId,
          });
          contextUsage = sanitizeContextUsage(connection?.contextUsage);
        } catch {
          contextUsage = undefined;
        }
        return {
          state: {
            ...occupation(state),
            model:
              state.model?.provider && state.model?.id
                ? `${state.model.provider}/${state.model.id}`
                : undefined,
            thinkingLevel: state.thinkingLevel,
            ...(contextUsage ? { contextUsage } : {}),
          },
          children: agents
            .slice(0, 200)
            .map((agent) => ({ ...agent, ...(duplicates.has(agent.id) && { ambiguous: true }) })),
        };
      });
    },
    async cancelChild(sessionId, cwd, childId) {
      if (typeof childId !== 'string' || !idPattern.test(childId))
        throw new LiveSessionError(400, tr('server.agent_invalide'), 'invalid_child');
      return withSession(sessionId, cwd, async (client, owner) => {
        const { sessions } = (await request(client, { type: 'list' })) || {};
        // The engine stops the direct sub-agents of a session only: ask the parent of this one.
        const child = sessionsBelow(sessions || [], sessionId).find(({ rlmChildId }) => rlmChildId === childId);
        const activeSessionId = child?.parentActiveSessionId || owner.activeSessionId;
        const data = await request(
          client,
          { type: 'cancel_rlm_child', activeSessionId, childId },
          { mutation: true },
        );
        return { cancelled: data?.cancelled === true };
      });
    },
    async send(sessionId, cwd, input = {}) {
      const images = await (options.fitImages || ((given) => given))(validateImages(input.images));
      const rawMessage = validateText(input.message);
      const command = parseCommand(rawMessage)?.name;
      const message = command ? rawMessage.trim() : rawMessage;
      if (!['steer', 'follow_up'].includes(input.mode))
        throw new LiveSessionError(400, tr('server.le_mode_d_envoi_est_invalide'), 'invalid_mode');
      const requestId = input.requestId ?? randomUUID();
      if (typeof requestId !== 'string' || !idPattern.test(requestId))
        throw new LiveSessionError(400, 'L’identifiant d’envoi est invalide.', 'invalid_request');
      return withSession(sessionId, cwd, async (client, owner, state) => {
        // Text-only models refuse image turns explicitly, before the engine.
        if (images.length && Array.isArray(state.model?.input) && !state.model.input.includes('image'))
          throw new LiveSessionError(
            400,
            tr('server.ce_modele_ne_prend_pas_en_charge_les_images'),
            'unsupported_images',
          );
        client.requestId = commandCounter(`${owner.ownerClientId}\0${sessionId}\0${requestId}`);
        const sessionCommand = SESSION_COMMANDS.has(command);
        // Only an objective may span several lines.
        if (sessionCommand && (images.length || (command !== 'goal' && /[\r\n\u2028\u2029]/.test(message))))
          throw new LiveSessionError(
            400,
            tr('server.une_commande_de_session_s_ecrit_sur_une_seule_ligne_sans_image'),
            'invalid_command',
          );
        const data = await request(
          client,
          {
            type: sessionCommand ? 'prompt' : input.mode,
            activeSessionId: owner.activeSessionId,
            message,
            ...(images.length ? { images } : {}),
            ...(sessionCommand
              ? { streamingBehavior: input.mode === 'steer' ? 'steer' : 'followUp', queueIfBusy: true }
              : { queueKey: `prime-studio:${requestId}` }),
          },
          { mutation: true },
        );
        const accepted = input.mode !== 'follow_up' || data?.queued !== false;
        return {
          accepted,
          mode: input.mode,
          requestId,
          snapshot: await afterMutation(client, owner, sessionId, cwd),
        };
      });
    },
    async mutate(sessionId, cwd, input = {}) {
      if (
        !laneNames.has(input.lane) ||
        !Number.isSafeInteger(input.index) ||
        input.index < 0 ||
        input.index > 10000
      )
        throw new LiveSessionError(
          400,
          tr('server.la_position_dans_la_file_est_invalide'),
          'invalid_queue_position',
        );
      const expectedText = validateText(input.expectedText, { blank: true });
      if (queuedAgentMessage(expectedText))
        throw new LiveSessionError(409, tr('agents.message_protected'), 'protected_agent_message');
      const supplied = input.mutation;
      let mutation;
      if (supplied?.type === 'delete') mutation = { type: 'delete' };
      else if (supplied?.type === 'move' && [-1, 1].includes(supplied.direction))
        mutation = { type: 'move', direction: supplied.direction };
      else if (supplied?.type === 'replace' && laneNames.has(supplied.lane))
        mutation = { type: 'replace', text: validateText(supplied.text), lane: supplied.lane };
      else
        throw new LiveSessionError(
          400,
          tr('server.la_modification_de_la_file_est_invalide'),
          'invalid_queue_mutation',
        );
      return withSession(sessionId, cwd, async (client, owner) => {
        if (!client.supportsServerCapability('queue_message_mutation'))
          return { status: 'unsupported', snapshot: await snapshot(client, owner, sessionId, cwd) };
        const data = await request(
          client,
          {
            type: 'mutate_queued_message',
            activeSessionId: owner.activeSessionId,
            lane: input.lane,
            index: input.index,
            expectedText,
            mutation,
          },
          { mutation: true },
        );
        if (!['applied', 'rejected', 'invalid'].includes(data?.status))
          throw new LiveSessionError(
            502,
            tr('server.le_moteur_a_renvoye_une_reponse_de_file_invalide'),
            'invalid_native_response',
          );
        return { status: data.status, snapshot: await afterMutation(client, owner, sessionId, cwd) };
      });
    },
    close() {
      closed = true;
      for (const client of clients) client.close();
      clients.clear();
    },
  };
}
