// Isolated Studio for the Canvas mode: about fifty made-up conversations spread
// over several projects, and a scripted agent instead of the engine. No account,
// real project, production data or paid model is ever read or used.
//
//   node scripts/canvas-sandbox.mjs            http://127.0.0.1:3199, kept data
//   CANVAS_SANDBOX_PORT / CANVAS_SANDBOX_DIR   other port or data folder
//   CANVAS_SANDBOX_AGENTS=0                    no agent running on its own
import { appendFile, mkdir, readFile, utimes, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createApp } from '../server.mjs';

const MODELS = [
  { id: 'demo', name: 'Agent simulé', reasoning: true },
  { id: 'demo-rapide', name: 'Agent simulé rapide', reasoning: false },
];
const PROJECTS = [
  ['Atelier audio', '#2563eb', 14, 'le mixage'],
  ['Boutique en ligne', '#16a34a', 11, 'le panier'],
  ['Moteur de jeu', '#dc2626', 9, 'le rendu'],
  ['Site vitrine', '#d97706', 7, 'la page d’accueil'],
  ['Domotique', '#7c3aed', 6, 'les capteurs'],
  ['Notes personnelles', '', 3, 'le classement'],
];
const SUBJECTS = [
  'Corriger une erreur dans',
  'Préparer les tests pour',
  'Accélérer',
  'Documenter',
  'Repenser l’interface de',
  'Migrer les données de',
  'Vérifier la sécurité de',
];
const PARAGRAPHS = [
  'J’ai relu le code concerné. Le défaut vient d’un état partagé entre deux écrans, modifié sans prévenir l’autre.',
  'Voici les points à retenir :\n\n- la valeur est lue une seule fois au démarrage ;\n- elle n’est jamais rafraîchie ensuite ;\n- le test existant ne couvre pas ce cas.',
  '```js\nexport function refresh(state, next) {\n  if (state === next) return state;\n  return { ...state, ...next, updatedAt: Date.now() };\n}\n```\n\nCette version évite un rendu inutile quand rien ne change.',
  'J’ai comparé les deux approches. La première est plus simple à maintenir. La seconde est plus rapide sur de très gros volumes, ce qui n’est pas ton cas.',
  '| Mesure | Avant | Après |\n| --- | --- | --- |\n| Ouverture | 420 ms | 180 ms |\n| Mémoire | 96 Mo | 71 Mo |',
];
// Shows the context and the cache under each composer, as in real life.
const USAGE = { input: 20, output: 900, cacheRead: 5100, cacheWrite: 0 };
const SERVER = 'cd "C:/Projets/Atelier audio" && npm install --no-audit --no-fund \\\n  && npm run dev -- --host --port 5173';
const wait = (ms) => new Promise((done) => setTimeout(done, ms));
const line = (value) => `${JSON.stringify(value)}\n`;

async function seedSession(sessionDir, cwd, id, title, turns, updatedAt) {
  let parentId = null;
  let raw = line({ type: 'session', id, cwd, version: 3, timestamp: new Date(updatedAt - 3600000).toISOString() });
  const add = (message) => {
    const entry = { type: 'message', id: randomUUID(), parentId, timestamp: new Date(updatedAt).toISOString(), message };
    parentId = entry.id;
    raw += line(entry);
  };
  for (let turn = 0; turn < turns; turn++) {
    add({ role: 'user', content: turn ? 'Continue avec le point suivant.' : title, timestamp: updatedAt });
    add({
      role: 'assistant',
      provider: 'simulation',
      model: 'demo',
      stopReason: 'stop',
      usage: USAGE,
      content: [{ type: 'text', text: PARAGRAPHS[(turn + title.length) % PARAGRAPHS.length] }],
      timestamp: updatedAt,
    });
  }
  const file = join(sessionDir, `${id}.jsonl`);
  await writeFile(file, raw);
  // Studio sorts by file date: written within a few milliseconds, the sessions
  // would come in another order each time.
  await utimes(file, new Date(updatedAt), new Date(updatedAt));
}

// Follows the runtime contract of lib/agent.mjs with scripted answers. Words in
// the message pick a scenario: "question", "erreur", "long" or "serveur", that leaves a
// command running after the answer.
function createScriptedRuntime(sessionDir) {
  const live = new Set();
  const wakeUps = new Map();
  function programme(sessionId, cwd, wakeUp) {
    wakeUps.set(sessionId, [wakeUp]);
    runtime.onWakeUps({ sessionId, cwd, wakeUps: [wakeUp] });
  }
  const runtime = {
    programme,
    async manageWakeUp({ sessionId, action }) {
      const [wakeUp] = wakeUps.get(sessionId);
      const nextRunAt = action === 'resume' ? new Date(Date.now() + wakeUp.schedule.intervalMs).toISOString() : undefined;
      const changed = { ...wakeUp, status: action === 'resume' ? 'active' : 'paused', nextRunAt };
      wakeUps.set(sessionId, [changed]);
      return changed;
    },
    getStatus: async () => ({ available: true, version: 'simulation' }),
    getModels: async () => ({
      models: MODELS.map((model) => ({
        ...model,
        id: `simulation/${model.id}`,
        provider: 'simulation',
        contextWindow: 200000,
        ...(model.reasoning ? { thinkingLevels: ['low', 'medium', 'high'] } : {}),
      })),
      default: { model: 'simulation/demo', thinking: 'medium' },
    }),
    async start(input) {
      const sessionId = input.sessionId || randomUUID();
      const file = input.sessionFile || join(sessionDir, `${sessionId}.jsonl`);
      if (!input.sessionFile)
        await writeFile(
          file,
          line({ type: 'session', id: sessionId, cwd: input.cwd, version: 3, timestamp: new Date().toISOString() }),
        );
      const last = (await readFile(file, 'utf8')).trim().split('\n').at(-1);
      let parentId = JSON.parse(last).type === 'message' ? JSON.parse(last).id : null;
      const save = async (message) => {
        const entry = { type: 'message', id: randomUUID(), parentId, timestamp: new Date().toISOString(), message };
        parentId = entry.id;
        await appendFile(file, line(entry));
      };
      let stopped = false;
      let answer, command, stopCommand;
      const emit = (event) => input.onEvent(event);
      const run = async () => {
        await wait(60);
        emit({ kind: 'session', sessionId, cwd: input.cwd });
        if (input.wakeUp) {
          const [wakeUp] = wakeUps.get(sessionId);
          const text = `<harness_notice kind="inbox" time="10:00 UTC">1 new message (heartbeat); shown below and marked read; total waiting: 0.\n\n[heartbeat: ${wakeUp.schedule.expression} run#${wakeUp.runCount}]\n\n${wakeUp.instruction}\n</harness_notice>`;
          await save({ role: 'custom', customType: 'inbox_notice', content: text, display: true, timestamp: Date.now() });
          emit({ kind: 'message', message: { role: 'system', customType: 'inbox_notice', text, tools: [], timestamp: Date.now() } });
          const now = Date.now();
          const nextRunAt = new Date(now + wakeUp.schedule.intervalMs).toISOString();
          programme(sessionId, input.cwd, { ...wakeUp, runCount: wakeUp.runCount + 1, lastRunAt: new Date(now).toISOString(), nextRunAt });
        } else await save({ role: 'user', content: input.message, timestamp: Date.now() });
        const fails = /erreur/i.test(input.message);
        if (/question/i.test(input.message)) {
          const request = {
            id: randomUUID(),
            method: 'select',
            title: 'Quelle version faut-il garder ?',
            options: ['La plus simple', 'La plus rapide'],
            optionDetails: [
              { label: 'La plus simple', description: 'Moins de code à maintenir.' },
              { label: 'La plus rapide', description: 'Utile sur de gros volumes.' },
            ],
            allowCustom: true,
            status: 'pending',
            createdAt: Date.now(),
          };
          emit({ kind: 'interaction', request });
          const response = await new Promise((done) => {
            answer = done;
          });
          answer = null;
          emit({
            kind: 'interaction',
            request: { ...request, status: response?.value ? 'answered' : 'cancelled', answer: response?.value },
          });
        }
        const paragraphs = /long/i.test(input.message) ? 24 : 3;
        let text = '';
        emit({ kind: 'message_start', role: 'assistant' });
        for (let index = 0; index < paragraphs && !stopped; index++) {
          for (const word of `${PARAGRAPHS[(index + sessionId.length) % PARAGRAPHS.length]}\n\n`.split(/(?<=\s)/)) {
            if (stopped) break;
            text += word;
            emit({ kind: 'text', delta: word });
            await wait(45);
          }
          if (fails) break;
        }
        const message = {
          role: 'assistant',
          provider: 'simulation',
          model: String(input.model || 'demo').split('/').at(-1),
          stopReason: stopped ? 'aborted' : 'stop',
          usage: USAGE,
          content: [{ type: 'text', text }],
          timestamp: Date.now(),
        };
        await save(message);
        emit({ kind: 'message', message: { role: 'assistant', text, tools: [], stopReason: message.stopReason } });
        if (/serveur/i.test(input.message) && !stopped) {
          command = { id: randomUUID().replaceAll('-', ''), command: SERVER, startedAt: new Date().toISOString(), running: true };
          emit({ kind: 'commands', commands: [command] });
          emit({ kind: 'status', status: 'turn_end' });
          await new Promise((done) => (stopCommand = done));
          const durationMs = Date.now() - Date.parse(command.startedAt);
          command = { ...command, running: false, exitCode: 1, durationMs };
          emit({ kind: 'commands', commands: [command] });
          await wait(1500);
        }
        const status = stopped ? 'stopped' : fails ? 'failed' : 'completed';
        const result = {
          kind: 'done',
          sessionId,
          status,
          code: status === 'completed' ? 0 : 1,
          ...(fails && !stopped ? { error: 'Erreur simulée : le service ne répond pas.' } : {}),
        };
        emit(result);
        return result;
      };
      const control = {
        done: run().finally(() => live.delete(control)),
        async cancel() {
          stopped = true;
          answer?.({ cancelled: true });
          stopCommand?.();
          return control.done;
        },
        async commandOutput() {
          const ticks = Math.floor((Date.now() - Date.parse(command.startedAt)) / 1000);
          return [
            '\x1b[32m  VITE v7.1.0\x1b[0m  ready in 312 ms',
            '',
            '  ➜  Local:   http://localhost:5173/',
            ...Array.from({ length: ticks }, (_, index) => `[${index + 1}] page reload src/app.js`),
          ].join('\n');
        },
        async stopCommand() {
          stopCommand();
        },
        async respond(id, response) {
          if (!answer) throw new Error('Cette demande n’attend plus de réponse.');
          answer(response);
          return { ok: true };
        },
      };
      live.add(control);
      return control;
    },
    async close() {
      await Promise.all([...live].map((control) => control.cancel()));
    },
  };
  return runtime;
}

export async function createCanvasSandbox({ root, port = 0, agents = 0, connectNative }) {
  const agentHome = join(root, 'agent');
  const sessionDir = join(agentHome, 'sessions');
  const dataDir = join(root, 'studio');
  const folder = (name) => join(root, 'projets', name);
  const fresh = !existsSync(sessionDir);
  for (const path of [sessionDir, dataDir, ...PROJECTS.map(([name]) => folder(name))])
    await mkdir(path, { recursive: true });
  // Their own repositories: inside a checkout, the Files tool would otherwise
  // fetch, pull and push the real one.
  for (const [name] of PROJECTS)
    if (!existsSync(join(folder(name), '.git')))
      execFileSync('git', ['init', '--quiet', folder(name)], { windowsHide: true });
  const demos = [];
  if (fresh) {
    await writeFile(join(agentHome, 'auth.json'), '{}');
    await writeFile(
      join(agentHome, 'settings.json'),
      JSON.stringify({ defaultProvider: 'simulation', defaultModel: 'demo', telemetry: { enabled: false, noticeShown: true } }),
    );
    await writeFile(
      join(agentHome, 'models.json'),
      JSON.stringify({
        providers: {
          simulation: {
            api: 'openai-completions',
            baseUrl: 'http://127.0.0.1:9/v1',
            apiKey: 'simulation-only',
            models: MODELS.map((model) => ({ ...model, input: ['text'], contextWindow: 131072, maxTokens: 4096 })),
          },
        },
      }),
    );
    await writeFile(
      join(dataDir, 'subagent-defaults.json'),
      JSON.stringify({ version: 1, revision: 'sandbox', global: { model: 'simulation/demo', thinking: '' }, projects: {} }),
    );
  }
  let age = 0;
  for (const [index, [name, , count, topic]] of PROJECTS.entries())
    for (let item = 0; item < count; item++) {
      const id = `demo-${index}-${item}`;
      if (item === 0 || item === 3) demos.push({ sessionId: id, cwd: folder(name) });
      if (fresh)
        await seedSession(
          sessionDir,
          folder(name),
          id,
          `${SUBJECTS[item % SUBJECTS.length]} ${topic}${item >= SUBJECTS.length ? ' (suite)' : ''}`,
          2 + ((item * 7) % 12),
          Date.now() - ++age * 2700000,
        );
    }
  // Never on the real desktop: a test can press the wrong line of a menu.
  const opened = [];
  const open = async (path) => {
    opened.push(path);
    return { opened: true };
  };
  const runtime = createScriptedRuntime(sessionDir);
  const app = createApp({
    openFile: open,
    runFile: open,
    openDirectory: open,
    openTerminal: open,
    agentHome,
    sessionDir,
    dataDir,
    initialCwd: folder(PROJECTS[0][0]),
    desktopRoot: '',
    runtime,
    connectNative,
  });
  if (fresh)
    for (const [name, color] of [...PROJECTS].reverse())
      await app.store.project({ cwd: folder(name), ...(color ? { color } : {}) });
  await new Promise((done, fail) => {
    app.server.once('error', fail);
    app.server.listen(port, '127.0.0.1', done);
  });
  const url = `http://127.0.0.1:${app.server.address().port}`;
  runtime.onWakeUps = app.wakeUps.note;
  let closed = false;
  // Keeps a few agents busy so that states change while the owner looks around.
  const keepBusy = async ({ sessionId, cwd }, rank) => {
    await wait(1500 + rank * 4000);
    for (let turn = 0; !closed; turn++) {
      const message = rank === 3 && !turn ? 'Pose une question avant de continuer.' : 'Fais une analyse longue.';
      const started = await fetch(`${url}/api/runs`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId, cwd, message }),
      }).catch(() => null);
      const run = started?.ok ? await started.json() : null;
      while (!closed && run && app.runs.get(run.id)?.finished === false) await wait(2000);
      await wait(20000);
    }
  };
  for (const [rank, demo] of demos.slice(0, agents).entries()) void keepBusy(demo, rank);
  return {
    app,
    opened,
    url,
    root,
    projects: PROJECTS.map(([name, color, count]) => ({ name, color, count, cwd: folder(name) })),
    /** An agent of a conversation programs a wake-up. */
    programme: (project, item, { minutes, ...wakeUp }) =>
      runtime.programme(`demo-${project}-${item}`, folder(PROJECTS[project][0]), {
        id: randomUUID(),
        status: 'active',
        schedule: { kind: 'interval', expression: `every ${minutes}m`, intervalMs: minutes * 60000 },
        nextRunAt: new Date(Date.now() + minutes * 60000).toISOString(),
        runCount: 0,
        ...wakeUp,
      }),
    async close() {
      closed = true;
      await app.close();
    },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  // Started from an agent, this process inherits the paths of the owner's Studio.
  for (const name of Object.keys(process.env)) if (/^PRIME_/i.test(name)) delete process.env[name];
  const sandbox = await createCanvasSandbox({
    root: resolve(process.env.CANVAS_SANDBOX_DIR || '.local/canvas-sandbox'),
    port: Number(process.env.CANVAS_SANDBOX_PORT || 3199),
    agents: Number(process.env.CANVAS_SANDBOX_AGENTS ?? 4),
  });
  console.log(`Canvas sandbox (simulated agents) ${sandbox.url}  pid ${process.pid}`);
  for (const signal of ['SIGINT', 'SIGTERM'])
    process.once(signal, () => void sandbox.close().finally(() => process.exit(0)));
}
