import { createHash } from 'node:crypto';
import { createServer } from 'node:http';

// A Claude that follows its documentation to the letter: it signs each reasoning together with all
// that came before it, and refuses the request once something there has changed.
// https://platform.claude.com/docs/en/build-with-claude/preserved-thinking/prefix-checks

/** The content that the API compares: neither the order of the keys nor the cache markers. */
const plain = (value) =>
  Array.isArray(value)
    ? value.map(plain)
    : value && typeof value === 'object'
      ? Object.fromEntries(
          Object.keys(value)
            .filter((key) => key !== 'cache_control')
            .sort()
            .map((key) => [key, plain(value[key])]),
        )
      : value;
const digest = (value) => createHash('sha256').update(JSON.stringify(plain(value))).digest('hex');
const blocksOf = ({ content }) => (typeof content === 'string' ? [{ type: 'text', text: content }] : content);

/** What the request contains before each block, and the place of the first reasoning that is refused. */
function read({ system, tools, messages }) {
  const before = [system, tools];
  let stale;
  messages.forEach((message, i) =>
    blocksOf(message).forEach((block, j) => {
      if (block.type !== 'thinking') before.push([message.role, block]);
      else if (block.signature !== digest(before)) stale ??= `messages.${i}.content.${j}`;
    }),
  );
  return { before, stale };
}

/**
 * `answer({ text, results, tool })`: the blocks of the reply to the last message, `code` for a call of
 * the Python tool. `requests` keeps what each request contained, and whether Claude refused it.
 */
export async function strictClaude(answer) {
  const requests = [];
  const server = createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req.setEncoding('utf8')) raw += chunk;
    const body = JSON.parse(raw);
    const { before, stale } = read(body);
    const blocks = blocksOf(body.messages.at(-1));
    const request = { blocks: before.slice(2).map((block) => digest(block)), base: digest(before.slice(0, 2)), refused: !!stale };
    requests.push(request);
    if (stale) {
      res.writeHead(400, { 'content-type': 'application/json' });
      const message = `${stale}: Invalid \`signature\` in \`thinking\` block. The block is bound to a different conversation. Remove the block, or set \`thinking.block_binding.prefix_mismatch_behavior\` to "drop_block".`;
      return res.end(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message } }));
    }
    const python = body.tools?.find(({ name }) => /python/i.test(name))?.name;
    const reply = python
      ? answer({
          text: blocks.map(({ text }) => text || '').join('\n'),
          results: blocks.filter(({ type }) => type === 'tool_result').map(({ content }) => JSON.stringify(content)),
        })
      : { text: 'Summary.' };
    request.reply = reply;
    const content = [
      ...(python ? [{ type: 'thinking', thinking: 'Thought.' }] : []),
      reply.code
        ? { type: 'tool_use', id: `toolu_${requests.length}`, name: python, input: { code: reply.code } }
        : { type: 'text', text: reply.text },
    ];
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const send = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
    const usage = { input_tokens: Math.round(raw.length / 4), output_tokens: 1 };
    send('message_start', {
      message: { id: `msg_${requests.length}`, type: 'message', role: 'assistant', model: body.model, content: [], usage },
    });
    content.forEach((block, index) => {
      const { type } = block;
      const start = { thinking: { thinking: '', signature: '' }, text: { text: '' }, tool_use: { ...block, input: {} } }[type];
      send('content_block_start', { index, content_block: { type, ...start } });
      const deltas = {
        thinking: () => [
          { type: 'thinking_delta', thinking: block.thinking },
          { type: 'signature_delta', signature: digest(before) },
        ],
        text: () => [{ type: 'text_delta', text: block.text }],
        tool_use: () => [{ type: 'input_json_delta', partial_json: JSON.stringify(block.input) }],
      }[type]();
      for (const delta of deltas) send('content_block_delta', { index, delta });
      send('content_block_stop', { index });
    });
    send('message_delta', { delta: { stop_reason: reply.code ? 'tool_use' : 'end_turn' }, usage: { output_tokens: 20 } });
    send('message_stop');
    res.end();
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  return {
    requests,
    url: `http://127.0.0.1:${server.address().port}`,
    async close() {
      server.closeAllConnections();
      await new Promise((done) => server.close(done));
    },
  };
}
