// The model of an agent, in the container of an installed Studio: it runs one command, that opens a page as those that sign in to
// an account do, then keeps what the command said in /tmp/said. For scripts/test-server-install.sh.
import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { join } from 'node:path';

const folder = join(homedir(), '.prime', 'agent');
mkdirSync(folder, { recursive: true });
const provider = { api: 'openai-completions', baseUrl: 'http://127.0.0.1:9999/v1', apiKey: 'none', models: [{ id: 'one' }] };
writeFileSync(join(folder, 'models.json'), JSON.stringify({ providers: { test: provider } }));

const code = 'result = await bash("""xdg-open http://localhost:8000""")\nprint(result.output)';
createServer(async (request, response) => {
  let text = '';
  for await (const part of request) text += part;
  const { messages = [], tools } = text ? JSON.parse(text) : {};
  const result = messages.find(({ role }) => role === 'tool');
  if (result) writeFileSync('/tmp/said', JSON.stringify(result.content));
  const say = (delta, finish_reason = null) => {
    const chunk = { id: 'one', object: 'chat.completion.chunk', created: 1, model: 'one', choices: [{ index: 0, delta, finish_reason }] };
    response.write(`data: ${JSON.stringify(chunk)}\n\n`);
  };
  response.writeHead(200, { 'Content-Type': 'text/event-stream' });
  if (tools?.length && !result) {
    const call = { name: 'python_repl', arguments: JSON.stringify({ code }) };
    say({ role: 'assistant', tool_calls: [{ index: 0, id: 'call', type: 'function', function: call }] });
    say({}, 'tool_calls');
  } else {
    say({ role: 'assistant', content: 'Done.' });
    say({}, 'stop');
  }
  response.end('data: [DONE]\n\n');
}).listen(9999, '127.0.0.1');
