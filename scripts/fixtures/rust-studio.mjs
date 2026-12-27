import { createServer } from 'node:http';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export const QUESTION = {
  question: 'Quelle présentation préférez-vous pour la page d’accueil ?',
  options: [
    { label: 'Vue compacte', description: 'Les informations essentielles, visibles immédiatement.' },
    { label: 'Vue détaillée', description: 'Davantage de contexte pour chaque élément.' },
  ],
};
const SECOND = { ...QUESTION, question: 'Quelle couleur pour le bouton ?' };
const ask = (questions) => `await prime_studio.question(questions=${JSON.stringify(questions)})`;
/** Python that uses Studio's functions, by message. */
function studioScript(prompt, system) {
  if (/pose deux questions/i.test(prompt)) return { text: 'Deux points à préciser.', code: ask([QUESTION, SECOND]) };
  if (/pose une question/i.test(prompt)) return { text: 'Il reste un choix à préciser.', code: ask([QUESTION]) };
  if (/crée la roadmap/i.test(prompt))
    return {
      code: `state = await prime_studio.roadmap_read()
state = await prime_studio.roadmap_plan(action="init", expectedRevision=state["revision"])
state = await prime_studio.roadmap_plan(action="create", expectedRevision=state["revision"], title="Plan du moteur Rust", steps=[{"text": "Première étape"}, {"text": "Deuxième étape"}])
print("plan", state["mutation"]["planId"])`,
    };
  if (/avance sur la roadmap/i.test(prompt))
    return {
      code: `import asyncio
plan = (await prime_studio.roadmap_read())["plans"][0]["id"]
await prime_studio.roadmap_work(targets=[{"kind": "plan", "planId": plan}])
await asyncio.sleep(3)
detail = await prime_studio.roadmap_read(target="plan", planId=plan)
state = await prime_studio.roadmap_check(expectedRevision=detail["revision"], planId=plan, stepId=detail["plan"]["steps"][0]["id"], done=True)
print("coché")`,
    };
  if (/lis la roadmap en sous-agent/i.test(prompt))
    return {
      code: `print((await prime_studio.roadmap_read())["plans"][0]["title"])
try:
    ${ask([QUESTION])}
except Exception as error:
    print(error)`,
    };
  if (/confie la roadmap/i.test(prompt))
    return { code: `agent = await rlm.spawn('Lis la roadmap en sous-agent.', name='lecteur')\nprint(agent.name)` };
  if (/délègue sur trois niveaux/i.test(prompt))
    return {
      code: `import os
first = await rlm.spawn('Délègue encore.', name='niveau-2')
second = await rlm.spawn_many([{'prompt': 'Réponds bonjour.', 'name': 'explicite', 'model': 'fixture/explicite', 'thinking': 'low'}])
print(first.model, second[0].model, os.environ.get('PI_PACKAGE_DIR'))`,
    };
  if (/délègue longuement/i.test(prompt))
    return {
      code: `agent = await rlm.spawn('Relaie longuement.', name='relais')\nprint(agent.name)`,
    };
  if (/relaie longuement/i.test(prompt))
    return {
      code: `await rlm.progress_note('Je relaie')
agent = await rlm.spawn('Écris une longue réponse.', name='rédacteur')
print(agent.name)`,
    };
  if (/délègue encore/i.test(prompt))
    return { code: `agent = await rlm.spawn('Réponds bonjour.', name='niveau-3')\nprint(agent.model)` };
  if (/délègue pour ce projet/i.test(prompt))
    return { code: `agent = await rlm.spawn('Réponds bonjour.', name='projet')\nprint(agent.model)` };
  const [address] = /https?:\/\/[^\s"\\]+/.exec(prompt) || [];
  if (/utilise le navigateur/i.test(prompt))
    return {
      code: `import re
await prime_studio.browser_open(url="${address}")
page = await prime_studio.browser_snapshot()
ref = lambda name: re.search(f'"{name}" \\[(e[0-9]+)\\]', page).group(1)
await prime_studio.browser_type(ref=ref("Nom"), text="Ada")
await prime_studio.browser_click(ref=ref("Ajouter"))
print(await prime_studio.browser_snapshot())
import asyncio
for attempt in range(60):
    try:
        print(await prime_studio.browser_screenshot())
        break
    except prime_studio.StudioError as error:
        print(error) if attempt == 59 else await asyncio.sleep(0.25)`,
    };
  if (/joins une note/i.test(prompt))
    return {
      code: `import re
page = await prime_studio.browser_snapshot()
ref = lambda name: re.search(f'"{name}" \\[(e[0-9]+)\\]', page).group(1)
for file in ["C:/Windows/win.ini", "note.txt"]:
    try:
        print(await prime_studio.browser_upload(files=[file], ref=ref("Joindre")))
    except prime_studio.StudioError as error:
        print(error)
print(await prime_studio.browser_click(ref=ref("Rapport")))
print(await prime_studio.browser_snapshot())`,
    };
  if (/ouvre la page/i.test(prompt)) return { code: `print(await prime_studio.browser_open(url="${address}"))` };
  if (/appuie sur une touche/i.test(prompt)) return { code: `print(await prime_studio.browser_press(key="Enter"))` };
  if (/confie le navigateur/i.test(prompt))
    return { code: `agent = await rlm.spawn('Liste les onglets.', name='navigateur')\nprint(agent.name)` };
  if (/liste les onglets/i.test(prompt)) return { code: `print(await prime_studio.browser_tabs())` };
  if (/regarde le bureau/i.test(prompt)) return { code: `print(await prime_studio.computer_observe())` };
  if (/confie le bureau à un autre modèle/i.test(prompt))
    return { code: `agent = await rlm.spawn('Regarde le bureau.', name='autre-modele', model='fixture/demo')\nprint(agent.name)` };
  if (/confie le bureau/i.test(prompt))
    return { code: `agent = await rlm.spawn('Clique au milieu.', name='bureau', model='fixture/bureau', thinking='low')\nprint(agent.name)` };
  if (/confie une longue tâche/i.test(prompt))
    return { code: `agent = await rlm.spawn('Attends une fenêtre.', name='attente-${/n° ?(\d+)/.exec(prompt)?.[1] || 1}', model='fixture/bureau')\nprint(agent.name)` };
  // The user turns the option on meanwhile.
  if (/relis les consignes/i.test(prompt))
    return {
      code: `import asyncio
for attempt in range(100):
    text = await prime_studio.help()
    if "The user turned Computer Use on" in text:
        break
    await asyncio.sleep(0.1)
print(text)`,
    };
  if (/clique au milieu/i.test(prompt))
    return {
      code: `print(await prime_studio.help())
seen = (await prime_studio.computer_observe())["frame"]
middle = {"type": "click", "x": seen["width"] // 2, "y": seen["height"] // 2}
done = await prime_studio.computer_act(frameId=seen["frameId"], actions=[middle], observeAfter=True)
print("actions", done["executed"], done["frame"]["width"])`,
    };
  if (/attends une fenêtre/i.test(prompt))
    return { code: `print(await prime_studio.computer_windows(action="wait", title="Absente", timeoutMs=20000))` };
  if (/crée un ancien/i.test(prompt))
    return { code: `agent = await rlm.spawn('Compte les pages.', name='ancien', model='fixture/demo')\nprint(agent.name)` };
  if (/retrouve ton ancien sous-agent/i.test(prompt))
    return {
      code: `print("connus", await rlm.list_subagents())
receipt = await agent_message.send('Où en es-tu ?', receiver_role='child', receiver_name='ancien')
print("message", receipt['deliveryStatus'])`,
    };
  if (/ouvre une conversation/i.test(prompt))
    return { code: `session = await rlm.create_session('Bonjour')\nprint('ouverte')` };
  // The project folder, given explicitly: the engine then records it in another form.
  if (/confie à une conversation/i.test(prompt))
    return {
      code: `from pathlib import Path
opened = await rlm.create_session('Avance sur la roadmap', name='relecture', cwd=str(Path.cwd()))
print(opened.name, opened.session_id, opened.model, opened.session_file.exists())`,
    };
  if (/relance la conversation/i.test(prompt))
    return {
      code: `receipt = await agent_message.send('Avance sur la roadmap', receiver_role='sibling', receiver_name='relecture')
print(receipt['deliveryStatus'])`,
    };
  if (/demande deux comptes rendus/i.test(prompt))
    return {
      code: `import asyncio
from pathlib import Path
opened = await asyncio.gather(*[
    rlm.create_session('Rends compte après une pause', name=f'compte-rendu-{n}', cwd=str(Path.cwd())) for n in (1, 2)
])
print(*[item.name for item in opened])`,
    };
  if (/rends compte après une pause/i.test(prompt))
    return {
      code: `import asyncio
await asyncio.sleep(2)
await agent_message.send('Compte rendu prêt.', receiver_role='sibling', receiver_name='${/receiver_name=\\?"([0-9a-f-]{36})/.exec(system)?.[1]}')
print('envoyé')`,
    };
  if (/contourne studio/i.test(prompt))
    return {
      code: `from rlm import host_request
reply = await host_request('rlm.create_session', {'prompt': 'Une longue réponse', 'kwargs': {'name': 'cachée'}})
print(reply['session_id'])`,
    };
  if (/cherche dans les connaissances/i.test(prompt))
    return {
      code: `found = await prime_studio.studio_knowledge_search(q="vue compacte accueil")
source = await prime_studio.studio_knowledge_read(id=found["items"][0]["id"])
print(found["total"], source["id"] == found["items"][0]["id"], "Vue compacte" in str(found) + str(source))`,
    };
  if (/arguments invalides/i.test(prompt)) return { code: `await prime_studio.roadmap_read(target="ailleurs", page=2)` };
  // Ten seconds: the shortest interval of the engine.
  const [, asked] = /programme un réveil : ([^"\\]+)/i.exec(prompt) || [];
  if (asked)
    return {
      code: `created = await rlm_heartbeat.create(${JSON.stringify(asked)}, interval="every 10s", label="Surveillance")\nprint(created["heartbeat"]["id"])`,
    };
  if (/retire tes réveils/i.test(prompt))
    return {
      code: `for heartbeat in (await rlm_heartbeat.list())["heartbeats"]:
    await rlm_heartbeat.delete(heartbeat["id"])
print("retirés")`,
    };
  const serve = `import sys
script = "import time; print('Serveur prêt sur http://localhost:5173/', flush=True); time.sleep(90)"
server = bash(f'"{sys.executable}" -c "{script}"')
print("lancé")`;
  if (/laisse un serveur en marche/i.test(prompt)) return { code: serve };
  if (/confie une surveillance/i.test(prompt))
    return { code: `await rlm.spawn('Programme un réveil : Regarde le serveur.', name='veilleur')\n${serve}` };
  if (/confie un serveur/i.test(prompt))
    return { code: `agent = await rlm.spawn('Laisse un serveur en marche.', name='intendant')\nprint(agent.name)` };
  return null;
}

/** Deterministic local model for the Rust engine. The last user message picks the behaviour. */
export async function rustProvider({ port = 0 } = {}) {
  const requests = [];
  const server = createServer(async (req, res) => {
    try {
      let raw = '';
      for await (const chunk of req) raw += chunk;
      const body = JSON.parse(raw || '{}');
      requests.push(body);
      const messages = body.messages || [];
      const lastUser = messages.findLastIndex((item) => item.role === 'user');
      // A summary request quotes the whole conversation and offers no tool: plain answer.
      const prompt = body.tools?.length ? JSON.stringify(messages[lastUser]?.content ?? '') : '';
      const result = messages.slice(lastUser).findLast((item) => item.role === 'tool');
      if (/clé refusée/i.test(prompt)) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ error: { message: 'Clé de test refusée' } }));
      }
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      const frame = (delta, finish_reason = null) =>
        res.write(
          `data: ${JSON.stringify({
            id: `rust-${requests.length}`,
            object: 'chat.completion.chunk',
            created: 1,
            model: body.model,
            choices: [{ index: 0, delta, finish_reason }],
            ...(finish_reason
              ? { usage: { prompt_tokens: 100, completion_tokens: 10, total_tokens: 110 } }
              : {}),
          })}\n\n`,
        );
      const run = (code) => {
        frame({
          tool_calls: [
            {
              index: 0,
              id: `call-${requests.length}`,
              type: 'function',
              function: { name: body.tools[0].function.name, arguments: JSON.stringify({ code }) },
            },
          ],
        });
        frame({}, 'tool_calls');
      };
      const script = result ? null : studioScript(prompt, JSON.stringify(messages[0]));
      frame({ role: 'assistant' });
      if (script) {
        frame({ content: script.text || '' });
        run(script.code);
      } else if (/→ /.test(prompt)) {
        frame({ content: `C’est noté : ${JSON.parse(prompt).at?.(-1)?.text ?? JSON.parse(prompt)}` });
        frame({}, 'stop');
      } else if (/lance python/i.test(prompt) && !result) {
        frame({ reasoning_content: 'Je vérifie avec Python.' });
        frame({ content: 'Je calcule.' });
        run('print(6 * 7)');
      } else if (/lance bash/i.test(prompt) && !result) {
        run("result = await bash('sleep 3; echo terminé')\nprint(result.output)");
      } else if (/délègue/i.test(prompt) && !result) {
        const task = /rapport/i.test(prompt) ? 'Écris à ton parent.' : 'Réponds bonjour.';
        run(`agent = await rlm.spawn('${task}', name='assistant-de-test')\nprint(agent.name)`);
      } else if (/écris à ton parent/i.test(prompt) && !result) {
        run("await agent_message.send('Rapport du sous-agent.', receiver_role='parent')");
      } else if (/longue réponse|run#\d+\].*tour complet/i.test(prompt)) {
        for (let index = 1; index <= 200 && !res.destroyed; index++) {
          frame({ content: `ligne ${index}\n` });
          await wait(50);
        }
        frame({}, 'stop');
      } else {
        for (const word of ['Bonjour ', 'du ', 'moteur ', 'Rust.']) frame({ content: word });
        if (result) frame({ content: ` Résultat : ${result.content}` });
        frame({}, 'stop');
      }
      res.end('data: [DONE]\n\n');
    } catch (error) {
      if (!res.headersSent) res.writeHead(500);
      res.end(error.message);
    }
  });
  await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve));
  return { requests, server, baseUrl: `http://127.0.0.1:${server.address().port}/v1` };
}

/** Isolated agent folder with local models. Nothing points at the user's own folder. */
export async function rustHome(baseUrl, { root, models = ['demo'] } = {}) {
  root ||= await mkdtemp(join(tmpdir(), 'prime-rust-'));
  const home = {
    root,
    cwd: join(root, 'projet'),
    agentHome: join(root, 'agent'),
    sessionDir: join(root, 'agent', 'sessions'),
  };
  for (const path of [home.cwd, home.sessionDir]) await mkdir(path, { recursive: true });
  await writeFile(join(home.agentHome, 'auth.json'), '{}');
  await writeFile(
    join(home.agentHome, 'settings.json'),
    JSON.stringify({
      defaultProvider: 'fixture',
      defaultModel: 'demo',
      autoRefine: { enabled: false },
      retry: { enabled: false },
      telemetry: { enabled: false, noticeShown: true },
    }),
  );
  await writeFile(
    join(home.agentHome, 'models.json'),
    JSON.stringify({
      providers: {
        fixture: {
          api: 'openai-completions',
          baseUrl,
          apiKey: 'fixture-only',
          models: models.map((id) => ({
            id,
            name: id === 'demo' ? 'Agent de démonstration' : `Modèle ${id}`,
            reasoning: true,
            input: ['text', 'image'],
            contextWindow: 131072,
            maxTokens: 4096,
          })),
        },
      },
    }),
  );
  return home;
}

/** The current environment without any credential nor any other Prime Agent folder. */
export function rustTestEnvironment(extra = {}) {
  const env = { ...process.env, PRIME_AGENT_TELEMETRY: '0', ...extra };
  for (const name of Object.keys(env))
    if (/_API_KEY$|_OAUTH_TOKEN$|_AUTH_TOKEN$|^RLM_|^PRIME_AGENT_INTERNAL_/.test(name)) delete env[name];
  return env;
}
