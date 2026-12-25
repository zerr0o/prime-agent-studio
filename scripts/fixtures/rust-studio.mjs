import { createServer } from 'node:http';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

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
      frame({ role: 'assistant' });
      if (/lance python/i.test(prompt) && !result) {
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
      } else if (/longue réponse/i.test(prompt)) {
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

/** Isolated agent folder with one local model. Nothing points at the user's own folder. */
export async function rustHome(baseUrl, root) {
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
          models: [
            {
              id: 'demo',
              name: 'Agent de démonstration',
              reasoning: true,
              input: ['text', 'image'],
              contextWindow: 131072,
              maxTokens: 4096,
            },
          ],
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
