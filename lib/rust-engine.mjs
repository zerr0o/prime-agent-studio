import { existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { basename, delimiter, dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { formatMessage as tr } from '../public/i18n-core.js';
import { createAgentCommands } from './agent-commands.mjs';
import { createOwnedDaemon } from './daemon.mjs';
import { DaemonClient } from './daemon-client.mjs';
import { createGlobalMemories } from './global-memories.mjs';
import { IDLE, idleContinuations } from './goal.mjs';
import { sessionsBelow } from './live-session-client.mjs';
import { createNativeInteractions } from './native-interactions.mjs';
import { replaceFile } from './replace-file.mjs';
import { readRoadmapSessionHeader } from './roadmap-bridge.mjs';
import { readSpawnEdges, takeOverLedger } from './spawn-ledger.mjs';
import { cwdKey, plainPath } from './store.mjs';
import { hiddenSkill, prepareRustPackage } from './rust-package.mjs';
import { createRustAccounts } from './rust-accounts.mjs';
import { forgetReasoning, keepContext, reasoningRefused, SIGNED_WITH_CONTEXT } from './rust-history.mjs';
import { createRustImages } from './rust-images.mjs';
import { createRustModels } from './rust-models.mjs';
import { createStudioTools } from './studio-tools.mjs';
import studioQuestion from '../runtime/studio-question-extension.mjs';
import { validateQuestions } from '../runtime/studio-question-protocol.mjs';
import studioRoadmap from '../runtime/studio-roadmap-extension.mjs';
import studioKnowledge from '../runtime/studio-knowledge-extension.mjs';
import studioBrowser from '../runtime/studio-browser-extension.mjs';
import studioComputerUse from '../runtime/studio-computer-use-extension.mjs';
import { goalCommand } from '../public/goal-command.js';
import { validSkills } from '../public/skill-selection.js';
import { commitSpawnPolicy, stageSpawnPolicy } from '../runtime/subagent-policy.mjs';

// From 0.10, Prime Agent is a Rust binary: no JavaScript to import or patch.
// Studio drives it through its daemon protocol only.
const THINKING = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
// Windows worker startup can be slow under antivirus scanning.
const CREATE_TIMEOUT = 120000;
// How long conversations that write to each other stay in the engine once they are all idle.
const REST_TIMEOUT = 30 * 60 * 1000;
// Between two looks at the commands that go on after the end of a turn.
const WORK_INTERVAL = 1000;
// Between two looks at the commands that the agents run.
const COMMANDS_INTERVAL = 2000;
// What the engine gives at most.
const OUTPUT_LINES = 200;
// The engine delivers a wake-up that is due within moments after the conversation opens.
const WAKE_TIMEOUT = 10 * 1000;
// An account that takes longer to renew does not hold a message back.
const RENEW_TIMEOUT = 10 * 1000;
const RENEW_INTERVAL = 5 * 60 * 1000;
// For the agent only, once Claude has taken its earlier reasoning back.
const GO_ON = 'Go on with the last request. Your earlier reasoning is no longer available.';
// Python and its packages can come from the network the first time.
const PYTHON_TIMEOUT = 10 * 60 * 1000;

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

/** `anthropic/claude-opus-5-6`, as the engine wants it. */
function splitModel(name) {
  const slash = name?.indexOf('/') ?? -1;
  return slash > 0 ? { provider: name.slice(0, slash), model: name.slice(slash + 1) } : name ? { model: name } : {};
}

/** The engine resumes a paused goal only. One that an error stopped starts again. */
const resumedGoal = (message, goal) =>
  goal?.status === 'error' && goalCommand(message)?.action === 'resume'
    ? `/goal ${goal.budget ? `--budget ${goal.budget} ` : ''}${goal.objective}`
    : message;

const samePath = (a, b) => cwdKey(a) === cwdKey(b);

const answerText = (answers, language = 'fr') =>
  answers
    .map(
      ({ question, answer, skipped }) =>
        `${tr('questions.title', {}, language)} — ${question}\n→ ${skipped ? tr('questions.skipped', {}, language) : answer}`,
    )
    .join('\n\n');

// A Python cell leaves the foreground after three minutes at most, so a question never holds
// one: the turn ends with it, and the answer becomes the next message of the conversation.
const questionTool = (host) =>
  studioQuestion({
    registerTool: (tool) =>
      host.registerTool({
        ...tool,
        offered: (session) => !!session.context?.ask,
        promptGuidelines: [
          '`question` ends your turn and the answer arrives as the next message. First finish the work that does not depend on it, and write what the user needs to read. Never ask the same question twice.',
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
          const text = 'Shown to the user. The answer arrives as the next message.';
          return { content: [{ type: 'text', text }] };
        },
      }),
  });

const MEMORY_RULE =
  'Studio does not give global memories to other conversations: keep yours local. When the user states a rule that holds for every project, suggest adding it to their personal instructions (Studio Preferences, Models and agents). Never write that file yourself.';

const ACTIVITY_RULES =
  'Studio shows the user, in the Activity panel, your heartbeats and the commands that you run. Your heartbeats (`rlm_heartbeat`) wake this conversation even after your turn: write their interval as `every 10m`, or as five cron fields in UTC, and delete them as soon as they are of no use, because each one costs the user a turn. Those of a sub-agent end with your turn: create them yourself. The user can pause or delete a heartbeat, and stop a command: the notice of a stopped command says `stopped="true"`. Do not start it again unless the user asks.';

const openedBy = (id) =>
  `Another agent wrote the first message of this conversation. If that message expects a result, send it with \`await agent_message.send(text, receiver_role="sibling", receiver_name="${id}")\`.`;

// rlm.create_session: Studio opens the conversation, as the user would, with the user's permission.
const newConversationTool = (openConversation) => (host) =>
  host.registerTool({
    name: 'new_conversation',
    internal: true,
    parameters: {
      type: 'object',
      required: ['prompt'],
      properties: {
        prompt: { type: 'string', minLength: 1 },
        ...Object.fromEntries(
          ['name', 'model', 'thinking', 'cwd'].map((name) => [name, { type: ['string', 'null'] }]),
        ),
      },
    },
    promptGuidelines: [
      '`rlm.create_session` opens a new conversation of the project in Studio: the user finds it in the list and follows it live. Write to it with `agent_message.send(text, receiver_role="sibling", receiver_name=opened.session_id)`.',
    ],
    async execute(_id, params, signal, _onUpdate, context) {
      if (context.agentId) throw new Error('Only the main agent can open a conversation. Use rlm.spawn.');
      const given = Object.fromEntries(Object.entries(params).filter(([, value]) => value));
      const opened = await openConversation(
        { ...given, sessionId: context.sessionManager.getSessionId() },
        signal,
      );
      return { content: [{ type: 'text', text: JSON.stringify(opened) }] };
    },
  });

// The browser of the Windows application, once the user has turned it on for the conversation.
// The user can also turn it on during the turn, for example to answer a question of the agent.
const BROWSER_OFF =
  'You have no browser in this conversation. If a task needs one, ask the user to turn on the browser option below the message field, then read `print(await prime_studio.help())` again.';
const BROWSER_RULES =
  'The `browser_…` functions drive the browser that the user sees next to this conversation. Print what they return: `print(await prime_studio.browser_snapshot())`. `browser_screenshot` also shows you the image. Prefer them to other ways of driving a browser. When a result says `waitsForUser`, the page asks the user for what it lists, such as the camera: only they can answer, in the browser panel.';
const browserTools = (call) => (host) =>
  studioBrowser(
    {
      registerTool: (tool) =>
        host.registerTool({
          ...tool,
          offered: ({ context }) => context.browser === true,
          ...(tool.name === 'browser_screenshot' ? { promptGuidelines: [BROWSER_RULES] } : {}),
        }),
    },
    // A call that Studio cannot cancel must not hold the cell of the agent.
    (action, params, ctx, signal) =>
      Promise.race([
        call(action, ctx.rootSessionId, params, signal),
        new Promise((_resolve, reject) => {
          signal.throwIfAborted();
          signal.addEventListener('abort', () => reject(signal.reason), { once: true });
        }),
      ]),
  );

// On a server, where a command that opens a page finds docker/open.mjs. It is for the user, whatever the agent may do there.
const shownPages = (show) => (host) =>
  host.registerTool({
    name: 'browser_show',
    internal: true,
    parameters: { type: 'object', required: ['url'], properties: { url: { type: 'string' } } },
    promptGuidelines: [
      'Studio runs on a server. A page that a command opens, for example to connect to an account, appears in the browser next to this conversation: tell the user to go on there. `localhost` is the same for that browser and for you.',
    ],
    async execute(_id, { url }, signal, _onUpdate, { rootSessionId }) {
      await show(rootSessionId, url, signal);
      return { content: [{ type: 'text', text: 'Shown.' }] };
    },
  });

// The Windows desktop, once the user has turned Computer Use on for the conversation. The bridge
// of Studio lets one sub-agent at a time drive it, with the model chosen for that.
const COMPUTER_OFF =
  'You cannot see or drive the Windows desktop in this conversation. If a task needs it, ask the user to turn on Computer Use, the screen icon below the message field, then read `print(await prime_studio.help())` again.';
const computerOn = ({ computerModel, computerThinking }) => {
  const chosen = Object.entries({ model: computerModel, thinking: computerThinking }).filter(([, value]) => value);
  const options = chosen.map(([name, value]) => `, ${name}=${JSON.stringify(value)}`).join('');
  return `The user turned Computer Use on: a sub-agent can see and drive the Windows desktop, you cannot. When a task needs the desktop, and only then, give the whole of it to one sub-agent: \`await rlm.spawn(task, name="..."${options})\`. Tell it to start with \`print(await prime_studio.help())\`, which explains the \`computer_...\` functions, and to send you the result. Write to the same sub-agent for the next desktop task.`;
};
const COMPUTER_RULES =
  'The `computer_…` functions drive the real Windows desktop of the user. Use them only if your task needs the desktop. Print what they return: `print(await prime_studio.computer_observe())` also shows you the screenshot. Observe again after every action. The desktop is yours from your first call to the end of your turn.';
const computerTools = (call) => (host) =>
  studioComputerUse(
    {
      on: host.on,
      registerTool: (tool) =>
        host.registerTool({
          ...tool,
          offered: ({ agentId, context }) => !!agentId && !!context.computer,
          ...(tool.name === 'computer_act' ? { promptGuidelines: [COMPUTER_RULES] } : {}),
        }),
    },
    call,
  );

// rlm.spawn, in every agent: the model and the thinking level that the user chose for the
// sub-agents of this level, unless the agent names others. Called again with the agent that
// started, it keeps a trace of the choice for the Agents tab.
const subagentTool = (policyFile) => (host) =>
  host.registerTool({
    name: 'subagent',
    internal: true,
    parameters: {
      type: 'object',
      properties: {
        ...Object.fromEntries(['name', 'model', 'thinking'].map((name) => [name, { type: 'string' }])),
        started: {
          type: 'object',
          required: ['session_dir', 'model'],
          properties: { session_dir: { type: 'string' }, model: { type: 'string' } },
        },
      },
    },
    async execute(_id, { started, ...given }, _signal, _onUpdate, { policyCwd, depth }) {
      const chosen = stageSpawnPolicy(policyCwd, given, policyFile, depth);
      if (started)
        commitSpawnPolicy(chosen, {
          childSessionDir: started.session_dir,
          actualModel: started.model,
          actualThinking: chosen.thinking,
        });
      return { content: [{ type: 'text', text: JSON.stringify(chosen) }] };
    },
  });

// How the engine tells a wake-up to its agent: in its inbox, or directly when that is off.
const WAKE_UP_NOTICES = ['inbox_notice', 'heartbeat_prompt'];
// The engine also programs the end of a usage limit: only the user takes that work up again.
const isWakeUp = ({ source }) => source === 'rlm_heartbeat' || source === 'heartbeat';
/** The engine cancels what a session has programmed when its owner ends it: Studio only closes it. */
async function keepWakeUps(file, before) {
  const known = JSON.parse(before).jobs;
  const saved = JSON.parse(await readFile(file, 'utf8'));
  const jobs = saved.jobs.map((job) => {
    if (isWakeUp(job)) return known.find(({ id }) => id === job.id) || job;
    return job.status === 'active' ? { ...job, status: 'cancelled', nextRunAt: undefined } : job;
  });
  if (JSON.stringify(jobs) !== JSON.stringify(saved.jobs))
    await replaceFile(file, `${JSON.stringify({ ...saved, jobs }, null, 2)}\n`);
}
const wakeUpOf = ({ id, activeSessionId, status, label, prompt, schedule, nextRunAt, lastRunAt, runCount }) => ({
  id,
  activeSessionId,
  status,
  ...(label ? { label } : {}),
  instruction: prompt,
  schedule,
  nextRunAt,
  lastRunAt,
  runCount,
});

const kill = (client, activeSessionId) =>
  client.call({ type: 'kill', activeSessionId, rlmCloseReason: 'shutdown' }, 20000);

export function createRustEngine({
  cli,
  env,
  root,
  agentHome,
  sessionDir,
  cwd: daemonCwd,
  roadmap = null,
  knowledge = null,
  subagentPolicyFile,
  browserTool,
  showPage,
  computerTool,
  openConversation,
  onSessionWoken,
  onWakeUps,
  onDiagnostic,
}) {
  // Sessions of running turns, for the tools, steering, the queue and the Agents tab.
  const bindings = new Map();
  // Conversations that an agent opened, and those of these agents: they write to each other.
  const linked = new Set();
  // By active session: those that already belong to a run, and those that Studio holds in the
  // engine, each with the connection that owns it.
  const followed = new Set();
  const owned = new Map();
  // By conversation: a run is opening it. The engine can start a wake-up that is due before it answers.
  const starting = new Set();
  // By conversation: the engine is still closing it.
  const releasing = new Map();
  const globalMemories = createGlobalMemories({ agentHome });
  const accounts = createRustAccounts({ agentHome, onDiagnostic });
  const studioModels = createRustModels({
    agentHome,
    engineDir: cli.dir,
    env,
    museModels: accounts.museModels,
  });
  const renewals = setInterval(() => daemon && void accounts.renew(), RENEW_INTERVAL).unref();
  let daemon, watcher, preparing, telling;
  const tools = createStudioTools({
    extensions: [
      questionTool,
      (host) => studioRoadmap(host, roadmap),
      (host) => studioKnowledge(host, knowledge),
      newConversationTool(openLinked),
      subagentTool(subagentPolicyFile),
      ...(browserTool ? [browserTools(browserTool)] : []),
      ...(showPage ? [shownPages(showPage)] : []),
      ...(computerTool ? [computerTools(computerTool)] : []),
    ],
    resolveSession,
    rules: ({ agentId, context }) =>
      agentId
        ? []
        : [
            ACTIVITY_RULES,
            ...(browserTool && !context.browser ? [BROWSER_OFF] : []),
            ...(computerTool ? [context.computer ? computerOn(context.computer) : COMPUTER_OFF] : []),
          ],
  });

  /** The run in progress behind a session: its own, or the one that delegated to it. */
  async function resolveSession(id) {
    // A session that a message has just woken can call before Studio follows it.
    for (let tries = 0; tries < 30; tries++) {
      const found = bindings.get(id) || (await resolveDelegated(id));
      if (found) return found;
      await delay(100);
    }
    return null;
  }
  async function resolveDelegated(id) {
    const edges = await readSpawnEdges(agentHome, sessionDir);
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
          context: {
            agentId,
            depth: own.depth,
            policyCwd: root.cwd,
            // The agents of a conversation share its browser.
            browser: root.context.browser,
            computer: root.context.computer,
            browserLanguage: root.context.browserLanguage,
            rootSessionId: root.sessionId,
          },
        };
      }
      edge = edges.find((item) => samePath(item.child, parent));
    }
    return null;
  }

  async function openLinked(request, signal) {
    const opened = await openConversation(request, signal);
    linked.add(request.sessionId).add(opened.session_id);
    return opened;
  }

  /** The engine ends a session with the connection that owns it. It can be resumed like any other. */
  function release(activeSessionId) {
    const held = owned.get(activeSessionId);
    if (!held) return;
    owned.delete(activeSessionId);
    clearInterval(held.timer);
    const ending = end(activeSessionId, held).finally(() => releasing.delete(held.sessionId));
    releasing.set(held.sessionId, ending);
    return ending;
  }
  async function end(activeSessionId, held) {
    const { sessions } = await held.client.call({ type: 'list' }).catch(() => ({ sessions: [] }));
    const { sessionId, cwd } = held;
    await wakeUpsOf(held.client, activeSessionId).then(
      (wakeUps) => onWakeUps?.({ sessionId, cwd, wakeUps }),
      () => {},
    );
    const programmed = join(dirname(dirname(held.file)), 'session-artifacts', sessionId, 'scheduled-jobs.json');
    const before = await readFile(programmed, 'utf8').catch(() => null);
    await held.client.request({ type: 'complete_owned_session', activeSessionId }, 20000).catch(() => {});
    held.client.close();
    if (before)
      await keepWakeUps(programmed, before).catch(({ message }) => onDiagnostic?.({ kind: 'wake-ups', message }));
    // A sub-agent that hears from this conversation again starts with another context.
    const below = sessionsBelow(sessions, held.sessionId);
    await Promise.all(
      [
        keepContext(held.file, held.from, held.rows),
        ...below.map(({ sessionFile }) => sessionFile && forgetReasoning(sessionFile, SIGNED_WITH_CONTEXT)),
      ].map((work) => work?.catch(({ message }) => onDiagnostic?.({ kind: 'history', message }))),
    );
  }
  const agentsBelow = async (client, sessionId) =>
    sessionsBelow((await client.call({ type: 'list' })).sessions, sessionId);
  const wakeUpsOf = async (client, activeSessionId) =>
    (await client.call({ type: 'cron_list', activeSessionId })).jobs.filter(isWakeUp).map(wakeUpOf);
  /** The wake-ups of a conversation that the engine holds, and those of its agents. */
  async function tellWakeUps(activeSessionId, held) {
    const { client, sessionId, cwd } = held;
    const wakeUps = await wakeUpsOf(client, activeSessionId);
    for (const { activeSessionId: id, sessionName: agent } of await agentsBelow(client, sessionId))
      wakeUps.push(...(await wakeUpsOf(client, id).catch(() => [])).map((wakeUp) => ({ ...wakeUp, agent })));
    if (owned.get(activeSessionId) === held) onWakeUps?.({ sessionId, cwd, wakeUps });
  }
  /** The engine says that a wake-up changed, not which one: read them again, once for a burst. */
  function wakeUpsChanged() {
    telling ||= setTimeout(() => {
      telling = null;
      for (const [id, held] of owned) void tellWakeUps(id, held).catch(() => {});
    }, 100);
  }
  /** Whether a sub-agent of the conversation has a message to read, or a command that still runs. The
   * engine wakes it for them, but calls it finished until then. */
  async function workBelow(client, sessionId) {
    return (await agentsBelow(client, sessionId)).some(
      ({ sessionActions, hasBackgroundWakeWork }) =>
        hasBackgroundWakeWork || (sessionActions?.queuedCount && !sessionActions.queuedInputSuspended),
    );
  }
  /** Ends the idle sessions that match: the engine keeps their folder open. */
  const free = (matches) =>
    Promise.all(
      [...owned].filter(([id, held]) => !followed.has(id) && matches(held)).map(([id]) => release(id)),
    );
  /** The engine delivers messages only to the sessions that it holds: this one stays, idle. */
  function rest(activeSessionId) {
    const held = owned.get(activeSessionId);
    clearInterval(held.timer);
    held.timer = setInterval(() => {
      // One of them still works: it may have something to tell the others.
      if (![...bindings.keys()].some((id) => linked.has(id))) void release(activeSessionId);
    }, REST_TIMEOUT);
    held.timer.unref();
  }

  /** The message of another agent wakes an idle session inside the engine: tell Studio. */
  async function wake(client, activeSessionId) {
    if (followed.has(activeSessionId)) return;
    followed.add(activeSessionId);
    // The announcement can be late: ask the session itself.
    const state = await client.call({ type: 'get_state', activeSessionId }).catch(() => null);
    if (!state?.isSessionActive) return followed.delete(activeSessionId);
    onSessionWoken?.({
      sessionId: state.sessionId,
      activeSessionId,
      cwd: plainPath(state.cwd),
      model: state.model ? `${state.model.provider}/${state.model.id}` : undefined,
      thinking: state.thinkingLevel,
    });
  }
  /** For the sessions that an agent opens around Studio: the others tell it themselves. */
  async function watch(socketPath) {
    const client = (watcher = new DaemonClient(socketPath));
    const forget = () => {
      if (watcher === client) watcher = null;
    };
    client.onClose(forget);
    client.onMessage((message) => {
      if (message.type === 'heartbeats_changed') return wakeUpsChanged();
      if (message.type !== 'roster_update') return;
      for (const { status, summary } of message.changed || [])
        if (
          status === 'running' &&
          !summary.rlmDepth &&
          !starting.has(summary.sessionId) &&
          summary.sessionFile &&
          samePath(dirname(summary.sessionFile), sessionDir)
        )
          void wake(client, summary.activeSessionId);
    });
    try {
      await client.connect(10000);
      await client.call({ type: 'roster_subscribe' });
    } catch {
      forget();
      client.close();
    }
  }

  // These variables are for the engine only, not for the other programs that Studio starts.
  const venv = join(root, '.local', 'rust-kernel', 'venv');
  const prepare = () =>
    (preparing ||= Promise.all([
      tools.endpoint(),
      prepareRustPackage({ cli, root }),
      takeOverLedger(agentHome, sessionDir).catch(({ message }) => onDiagnostic?.({ kind: 'ledger', message })),
    ]).then(
      ([PRIME_STUDIO_TOOLS, PI_PACKAGE_DIR]) => ({
        ...env,
        PRIME_STUDIO_TOOLS,
        PI_PACKAGE_DIR,
        // The engine builds this Python environment itself, with uv: the one of the user, or ours.
        PRIME_AGENT_KERNEL_VENV: venv,
        // After a crash, a session left alone keeps its conversation locked, for five minutes by default.
        PRIME_AGENT_INTERNAL_WORKER_SUPERVISOR_LOST_EXIT_MS: '10000',
        PATH: `${env.PATH || ''}${delimiter}${join(cli.dir, 'uv')}`,
      }),
    )).catch((error) => {
      preparing = null;
      throw error;
    });

  async function connect() {
    const engineEnv = await prepare();
    daemon ||= createOwnedDaemon({ cli, env: engineEnv, cwd: daemonCwd, onDiagnostic });
    const { socketPath } = await daemon.ensureReady();
    if (!watcher) void watch(socketPath);
    const client = new DaemonClient(socketPath);
    await client.connect(10000);
    await client.waitForHello(10000);
    return client;
  }

  /** Work outside any conversation, in a session that is never saved. */
  async function aside(config, work) {
    const client = await connect();
    let activeSessionId;
    try {
      ({ activeSessionId } = await client.call(
        { type: 'create', noSession: true, lifecycle: 'client_owned', config: { sessionDir, ...config } },
        CREATE_TIMEOUT,
      ));
      return await work((command, timeout) => client.call({ ...command, activeSessionId }, timeout));
    } finally {
      // The session takes half a second to stop: nobody waits for that.
      const ended = activeSessionId ? client.request({ type: 'complete_owned_session', activeSessionId }) : null;
      void Promise.resolve(ended)
        .catch(() => {})
        .then(() => client.close());
    }
  }
  const ask = (cwd, type) => aside({ cwd }, (call) => call({ type }));

  /** The Python of the engine, for what Studio reads with it. The engine builds it with its first
   * session: this one stays open until it is there. */
  async function python({ signal } = {}) {
    const path = process.platform === 'win32' ? join(venv, 'Scripts', 'python.exe') : join(venv, 'bin', 'python');
    const ready = () => existsSync(join(venv, '.bootstrap-version')) && existsSync(path);
    if (!ready())
      await aside({ cwd: agentHome }, async () => {
        for (const end = Date.now() + PYTHON_TIMEOUT; !ready(); await delay(250, undefined, { signal }))
          if (Date.now() > end) throw new Error('The Python of the engine is not ready.');
      });
    return path;
  }

  const pictures = createRustImages({ python });

  /** One answer of a model, outside any conversation. */
  const complete = ({ system, user, model, timeout }) =>
    aside({ cwd: agentHome, systemPrompt: system, ...splitModel(model) }, async (call) => {
      await call({ type: 'prompt_and_wait', message: user }, timeout);
      return (await call({ type: 'get_last_assistant_text' })).text || '';
    });

  /** The skills of the user that are left out of this conversation. The engine hides them from
   * the main agent only: it has no way to do so for a sub-agent. */
  async function hiddenSkills(cwd, skills) {
    if (!Array.isArray(skills)) return [];
    const { commands } = await ask(cwd, 'get_commands');
    return Promise.all(
      commands
        .filter(({ source, sourceInfo }) => source === 'skill' && sourceInfo?.source !== 'builtin')
        .map(({ name, sourceInfo }) => ({ name: name.slice('skill:'.length), path: sourceInfo.path }))
        .filter(({ name }) => !skills.includes(name) && validSkills([name]))
        .map((skill) => hiddenSkill({ ...skill, root })),
    );
  }

  /**
   * One turn: open or resume the session, send the message, wait for the last delegated agent.
   * With `input.activeSessionId`, the turn already began: only follow it. With `input.wakeUp`, the
   * engine starts it: a wake-up is due.
   */
  function start({ input, images, instructions, project, diagnostic, emit }) {
    const cwd = resolve(input.cwd);
    let sessionId = input.sessionId || null;
    let client, active, failure, providerFailure, closing, complete, ignore, lost, forgetting;
    let stopped = false;
    let refused = false;
    let refusals = 0;
    let goalActive = false;
    const done = new Promise((resolvePromise) => (complete = resolvePromise));
    let halt;
    const halted = new Promise((_resolve, reject) => (halt = reject));
    halted.catch(() => {});
    let announce;
    const opened = new Promise((resolvePromise, reject) => (announce = { resolve: resolvePromise, reject }));
    opened.catch(() => {});
    let begin;
    const begun = new Promise((resolvePromise) => (begin = resolvePromise));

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

    // Only the user restarts a goal, and an agent that no longer acts pauses it.
    const talksOnly = idleContinuations();
    let idleGoal = false;
    const pauseGoal = () =>
      client.request({ type: 'retire_continuations', activeSessionId: active }, 5000).catch(() => {});
    function watchGoal(message) {
      if (!talksOnly(message)) return;
      idleGoal = true;
      void pauseGoal();
    }

    const commands = createAgentCommands();
    let looking = false;
    /** The engine does not tell when a command starts or ends. */
    async function look() {
      if (looking || !active || closing) return;
      looking = true;
      try {
        const agents = [{ activeSessionId: active }, ...(await agentsBelow(client, sessionId))];
        const rows = await Promise.all(
          agents.map(async ({ activeSessionId, sessionName: agent }) => {
            const command = { type: 'list_kernel_bash', activeSessionId };
            const { success, data, error } = await client.request(command, 5000);
            // An agent that has not used Python yet runs no command.
            if (!success && !/not running/.test(error)) throw new Error(error);
            return (data?.activities || []).map((row) => ({ ...row, activeSessionId, agent }));
          }),
        );
        const list = !closing && commands.update(rows.flat());
        if (list) emit({ kind: 'commands', commands: list });
      } finally {
        looking = false;
      }
    }
    const watching = setInterval(() => void look().catch(() => {}), COMMANDS_INTERVAL).unref();

    function observe(message) {
      if (closing || !active || message.activeSessionId !== active) return;
      if (message.type === 'session_closed') {
        failure ||= tr('server.session_fermee_par_le_moteur');
        void close();
      }
      if (message.type !== 'session_event') return;
      const { event } = message;
      if (event.type === 'agent_start') begin();
      // The conversation is about to open again without it: nothing to tell the user.
      if (event.type === 'message_start' && reasoningRefused(event.message))
        refused ||= !refusals++ && owned.has(active);
      if (event.type === 'message_end' && event.message?.role === 'assistant') {
        if (!reasoningRefused(event.message)) refusals = 0;
        providerFailure =
          event.message.stopReason === 'error'
            ? diagnostic(event.message.errorMessage) ||
              tr('server.le_fournisseur_de_modele_a_renvoye_une_erreur')
            : undefined;
      }
      // Refused before any answer: unknown model, missing credentials.
      if (event.type === 'turn_end' && typeof event.error === 'string') providerFailure = diagnostic(event.error);
      if (event.type === 'auto_retry_end' && event.success === true) providerFailure = undefined;
      if (event.type === 'agent_end') tools.end((session) => session.sessionId === sessionId);
      if (refused) return;
      if (event.type === 'message_end' && event.message) watchGoal(event.message);
      if (event.type === 'goal_update') {
        goalActive = event.goal?.status === 'active';
        if (idleGoal && event.goal?.status === 'paused') event.goal.lastReason = IDLE;
      }
      for (const normalized of project(event)) {
        if (normalized.kind === 'subagent_idle')
          tools.end((session) => session.agentId === normalized.agentId);
        emit(normalized);
      }
    }

    async function run() {
      const context = {
        ui,
        depth: 0,
        policyCwd: cwd,
        browserLanguage: input.browserLanguage,
        // The user can turn it on and off while the agent works.
        get browser() {
          return input.browser === true;
        },
        get computer() {
          return input.computer;
        },
        get rootSessionId() {
          return sessionId;
        },
        ...(input.allowQuestions === true ? { ask } : {}),
      };
      const { provider, model } = input.provider ? input : splitModel(input.model);
      let file = input.sessionFile || (input.sessionId && join(sessionDir, `${input.sessionId}.jsonl`));
      // The file of a conversation says which one opened it: same instructions with each message.
      const { parentSession } = input.parentSession
        ? input
        : (file && (await readRoadmapSessionHeader(file, [sessionDir]).catch(() => null))) || {};
      const studioSkill = join((await prepare()).PI_PACKAGE_DIR, 'skills', 'prime-studio');
      const hidden = input.activeSessionId ? [] : await hiddenSkills(cwd, input.skills);
      // The engine reads them when the session opens.
      await globalMemories.setAside();
      await Promise.race([accounts.renew(), delay(RENEW_TIMEOUT, undefined, { ref: false })]);
      if (file && !input.activeSessionId)
        await pictures
          .fitSession(file, input.model)
          .catch(({ message }) => onDiagnostic?.({ kind: 'images', message }));
      // The engine reads the user's own file only when nobody else adds instructions.
      const appended = [join(cwd, '.prime', 'agent'), agentHome]
        .map((folder) => join(folder, 'APPEND_SYSTEM.md'))
        .filter((path) => existsSync(path))
        .slice(0, 1);
      const create = () =>
        client.call(
          {
            type: 'create',
            lifecycle: 'client_owned',
            ...(file ? { sessionPath: file } : {}),
            ...(input.name ? { name: input.name } : {}),
            config: {
              cwd,
              sessionDir,
              executionMode: 'rpc',
              ...(provider ? { provider } : {}),
              ...(model ? { model } : {}),
              ...(input.thinking ? { thinking: input.thinking } : {}),
              ...(parentSession ? { parentSessionPath: parentSession } : {}),
              // Also there when the user turned the skills of the engine off.
              skills: [studioSkill, ...hidden],
              appendSystemPrompt: [
                ...appended,
                ...instructions,
                tools.describe({ context }),
                MEMORY_RULE,
                ...(parentSession ? [openedBy(basename(parentSession, '.jsonl'))] : []),
              ],
            },
          },
          CREATE_TIMEOUT,
        );
      const idle = (id) =>
        Promise.race([client.request({ type: 'wait_for_idle', activeSessionId: id }, 0).catch(() => {}), halted]);
      let joined = input.activeSessionId;
      /** Opens the conversation in the engine, or joins it there. */
      async function open() {
        client = owned.get(joined)?.client || (await connect());
        if (stopped) return null;
        ignore = client.onMessage(observe);
        lost = new Promise((_resolve, reject) => client.onClose(reject));
        lost.catch(() => {});
        let session;
        if (joined) session = await client.call({ type: 'get_state', activeSessionId: joined });
        else {
          // Kept in the engine for the messages of other agents: it starts again with this message.
          const [resting] = [...owned].find(([, held]) => held.sessionId === input.sessionId) || [];
          if (resting) {
            await idle(resting);
            await release(resting);
          }
          const from = file ? await stat(file).then(({ size }) => size, () => 0) : 0;
          starting.add(input.sessionId);
          session = await create()
            .catch(async (error) => {
              // Opened around Studio: nobody owns it, it has to be killed.
              const stranger = /^Session is already active in (\w+):/.exec(error.message)?.[1];
              if (!stranger) throw error;
              await idle(stranger);
              await kill(client, stranger);
              return create();
            })
            .finally(() => starting.delete(input.sessionId));
          const id = session.activeSessionId;
          const held = { client, sessionId: session.sessionId, cwd, file: session.sessionFile, from, rows: [] };
          owned.set(id, held);
          wakeUpsChanged();
          client.onMessage(({ activeSessionId, event }) => {
            if (activeSessionId !== id) return;
            if (event?.type === 'agent_start') void wake(client, id);
            // What the agent read before it answered.
            if (event?.type === 'agent_end') {
              const answer = event.messages.findIndex(({ role }) => role === 'assistant');
              held.rows.push(...event.messages.slice(0, answer + 1 || undefined));
            }
          });
        }
        active = session.activeSessionId;
        sessionId = session.sessionId;
        file = session.sessionFile;
        followed.add(active);
        bindings.set(sessionId, {
          sessionId,
          activeSessionId: active,
          ownerClientId: client.protocolClientId,
          sessionFile: file,
          cwd,
          context,
          sharedMemories: input.sharedMemories === true,
        });
        announce.resolve({
          session_id: sessionId,
          active_session_id: active,
          name: session.sessionName || input.name || sessionId,
          session_file: file,
          model: input.model || '',
        });
        if (stopped) return null;
        // Studio reads the history on disk: ask only for the live events.
        const { snapshot } = await client.call({
          type: 'attach',
          activeSessionId: active,
          capabilities: ['event_sequence', 'slim_attach', 'windowed_snapshot', 'elide_snapshot_images'],
        });
        return stopped ? null : snapshot;
      }
      /** Ends the conversation in the engine, and takes out of its file what Claude refuses. */
      async function forget() {
        const refusing = active;
        active = joined = null;
        ignore();
        followed.delete(refusing);
        await release(refusing);
        await forgetReasoning(file);
        refused = false;
      }
      const since = input.wakeUp ? Date.now() : 0;
      const snapshot = await open();
      if (!snapshot) return;
      if (input.activeSessionId || input.wakeUp) {
        // What the turn already holds, from the message that woke the session.
        const turn = snapshot.messages
          .slice(
            snapshot.messages.findLastIndex((message) => message.role === 'assistant' && message.stopReason !== 'toolUse') + 1,
          )
          .filter(({ timestamp }) => !(timestamp < since));
        const startedAt = turn[0]?.timestamp;
        emit({ kind: 'session', sessionId, cwd, ...(startedAt ? { startedAt: new Date(startedAt).toISOString() } : {}) });
        for (const message of turn)
          for (const normalized of project({ type: 'message_end', message })) emit(normalized);
        // Only the user restarts a goal.
        if (input.wakeUp && input.goal?.interrupted) await pauseGoal();
        // Nothing comes when the wake-up has just been withdrawn.
        if (input.wakeUp && !turn.some(({ customType }) => WAKE_UP_NOTICES.includes(customType)))
          await Promise.race([begun, delay(WAKE_TIMEOUT, undefined, { ref: false }), halted, lost]);
      } else {
        emit({ kind: 'session', sessionId, cwd });
        if (input.goal?.interrupted) {
          // Still active for the engine, which would go on with it: only the user restarts a goal.
          await send('/goal pause');
          await idle(active);
          if (stopped) return;
        }
        await client.call({
          type: 'prompt',
          activeSessionId: active,
          message: resumedGoal(input.message.trim(), input.goal) || 'Analyse les images jointes.',
          ...(images.length ? { images: await pictures.fit(images) } : {}),
        });
      }
      for (;;) {
        const autonomous = await client.call(
          { type: 'wait_for_headless_completion', activeSessionId: active, waitForRlmQuiescence: true },
          0,
        );
        if (stopped || closing) return;
        if (refused) {
          await (forgetting = forget());
          if (!(await open())) return;
          const customMessage = { role: 'custom', customType: 'studio_go_on', content: GO_ON, display: false };
          await client.call({ type: 'prompt', activeSessionId: active, message: GO_ON, customMessage });
        }
        // The agent waits for an answer: the run goes on with it.
        else if (answers.size) await Promise.race([...answers, lost]);
        else {
          // A command that the agent left running wakes it when it ends.
          if (!autonomous?.outstandingBackgroundJobs && !(await workBelow(client, sessionId).catch(() => false))) {
            if (autonomousFailure(autonomous)) failure = 'La vérification autonome du moteur n’a pas abouti.';
            return;
          }
          await Promise.race([delay(WORK_INTERVAL), lost]);
        }
        if (stopped || closing) return;
      }
    }

    // Ends the worker and its delegated agents, then frees the session file for the next message.
    function close() {
      return (closing ||= (async () => {
        clearInterval(watching);
        await forgetting?.catch(() => {});
        bindings.delete(sessionId);
        tools.end((session) => session.sessionId === sessionId || session.rootId === sessionId);
        interactions.close();
        for (const settle of dialogs.values()) settle();
        ignore?.();
        if (active) {
          const stay = linked.has(sessionId) && !stopped;
          if (!owned.has(active)) await (stopped && kill(client, active).catch(() => {}));
          else if (stay) rest(active);
          else await release(active);
          followed.delete(active);
          // A message that came during the last moments already wakes it.
          if (stay) void wake(client, active);
        }
        if (owned.get(active)?.client !== client) client?.close();
        const error = stopped ? undefined : failure || providerFailure;
        announce.reject(new Error(error || 'The conversation was stopped before it began.'));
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
      opened,
      respond: (id, response) => interactions.respond(id, response),
      /** The last lines that a command wrote. */
      commandOutput: async (id) =>
        (
          await client.call({
            type: 'tail_kernel_bash',
            activeSessionId: commands.owner(id),
            activityId: id,
            lines: OUTPUT_LINES,
          })
        ).tail,
      async stopCommand(id) {
        await client.call({ type: 'kill_kernel_bash', activeSessionId: commands.owner(id), activityId: id });
        await look();
      },
      async cancel() {
        if (!stopped && !closing) {
          stopped = true;
          halt(new Error('Stopped.'));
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
    /** The models that the connected accounts open. */
    async models() {
      void accounts.renew();
      // Without them the list still works: only the newest models are missing.
      await studioModels
        .sync()
        .catch(({ message }) => onDiagnostic?.({ kind: 'models', message: `models.json: ${message}` }));
      const { models } = await ask(agentHome, 'get_available_models');
      return models.map((model) => ({ ...model, thinkingLevels: supportedThinking(model) }));
    },
    /** The commands and the skills of a folder. */
    async commands(cwd) {
      const { commands } = await ask(cwd, 'get_commands');
      return {
        commands: commands
          // Studio's own module: for the agents, not for the user.
          .filter(({ name }) => name !== 'skill:prime-studio')
          .map(({ name, description, source, sourceInfo, argumentHint }) => ({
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
    asideMemories: globalMemories.count,
    /** Pauses, resumes or stops a wake-up, whether the engine holds its conversation or not. */
    async manageWakeUp({ sessionId, activeSessionId, id, action }) {
      await releasing.get(sessionId);
      const [, held] = [...owned].find(([, { sessionId: own }]) => own === sessionId) || [];
      const client = held?.client || (await connect());
      try {
        const command = { type: 'heartbeat_manage', activeSessionId, jobId: id, action };
        return wakeUpOf((await client.call(command)).heartbeat);
      } finally {
        if (!held) client.close();
      }
    },
    python,
    complete,
    liveEndpoint: () =>
      daemon
        ? {
            Client: DaemonClient,
            socketPath: daemon.socketPath,
            supervisorPid: daemon.pid,
            resolveOwner: async (id, cwd) => ({ ...bindings.get(id), cwd }),
            fitImages: pictures.fit,
          }
        : null,
    free,
    async close() {
      clearInterval(renewals);
      clearTimeout(telling);
      for (const { client, timer } of owned.values()) {
        clearInterval(timer);
        client.close();
      }
      watcher?.close();
      await daemon?.close();
      tools.close();
    },
  };
}
