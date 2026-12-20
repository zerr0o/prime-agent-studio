function sseFrame(res, requests, body, delta, finishReason = null) {
  res.write(
    `data: ${JSON.stringify({ id: `fixture-${requests.length}`, object: 'chat.completion.chunk', created: 1, model: body.model, choices: [{ index: 0, delta, finish_reason: finishReason }] })}\n\n`,
  );
}

export function sendChildReply(res, requests, body, code, text) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  sseFrame(res, requests, body, { role: 'assistant' });
  if (code) {
    sseFrame(res, requests, body, {
      tool_calls: [
        {
          index: 0,
          id: `call_${requests.length}`,
          type: 'function',
          function: { name: 'ipython', arguments: JSON.stringify({ code }) },
        },
      ],
    });
    sseFrame(res, requests, body, {}, 'tool_calls');
  } else {
    sseFrame(res, requests, body, { content: text });
    sseFrame(res, requests, body, {}, 'stop');
  }
  res.end('data: [DONE]\n\n');
}
