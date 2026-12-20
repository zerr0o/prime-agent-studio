import { createServer } from 'node:http';

export async function captureParams(streamer, model, context, options) {
  let captured;
  const stream = streamer.streamOpenAIResponses(model, context, {
    ...options,
    onPayload: (params) => {
      captured = params;
      return undefined;
    },
  });
  for await (const _event of stream) {
    // Drain until the mocked transport settles; payload is captured first.
  }
  return captured;
}

export function mockResponsesServer(onBody) {
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
    });
    req.on('end', () => {
      onBody?.({ url: req.url, body });
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'mock transport' } }));
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}
