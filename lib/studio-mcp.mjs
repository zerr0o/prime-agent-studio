// Stateless Streamable HTTP. Only explicitly listed API operations are exposed.
import { roadmapMutationFields } from './public-api-contract.mjs';

const string = { type: 'string', minLength: 1 };
const page = {
  limit: { type: 'integer', minimum: 1, maximum: 100 },
  offset: { type: 'integer', minimum: 0 },
};
const specs = {
  projects: ['List available Studio projects.', page],
  models: ['List available models.', page],
  sessions: ['List conversations in a project.', page],
  messages: ['Read conversation messages.', page],
  runs: ['List runs.', page],
  run: ['Get run status and conversation ID.', {}],
  createRun: [
    'Start a task in a project, optionally in an existing session. May modify files and incur costs. Reuse requestId on retries.',
    {
      message: string,
      requestId: { ...string, pattern: '^[A-Za-z0-9_-]{16,100}$' },
      sessionId: string,
      model: string,
    },
    ['message', 'requestId'],
  ],
  stop: ['Stop a running task.', {}],
  roadmap: ['Read the project Roadmap: revision, vision, milestones, plans with step IDs, backlog.', {}],
  // Fields without a type are checked by the API contract, like any REST body.
  mutateRoadmap: [
    'Change the project Roadmap. Read it first and send its revision as expectedRevision. Fields per action (* = required): ' +
      Object.entries(roadmapMutationFields)
        .map(([action, f]) => `${action}(${f.fields.map((k) => (f.required.includes(k) ? `${k}*` : k))})`)
        .join(' '),
    {
      action: { ...string, enum: Object.keys(roadmapMutationFields) },
      expectedRevision: { type: 'integer', minimum: 0 },
      ...Object.fromEntries(
        Object.values(roadmapMutationFields).flatMap((f) => f.fields.map((k) => [k, {}])),
      ),
    },
    ['action', 'expectedRevision'],
  ],
  roadmapWork: [
    'Start an agent on Roadmap targets. May modify files and incur costs. Reuse requestId on retries.',
    {
      requestId: { ...string, pattern: '^[A-Za-z0-9_-]{16,100}$' },
      expectedRevision: { type: 'integer', minimum: 0 },
      targets: {
        type: 'array',
        description:
          '1 to 20 of {kind:"plan",planId,stepId?}, {kind:"milestone",milestoneId} or {kind:"backlog",number}.',
        items: { type: 'object' },
      },
      instructions: string,
      sessionId: string,
      model: string,
      thinking: string,
    },
    ['requestId', 'expectedRevision', 'targets'],
  ],
};
const protocols = ['2025-11-25', '2025-06-18', '2025-03-26'];
const record = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
export async function serveMcp({ req, res, principal, operations, version, readBody, json, invoke }) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return json(res, 405, { error: 'Use POST.' });
  }
  const protocol = req.headers['mcp-protocol-version'];
  if (protocol && !protocols.includes(protocol)) return json(res, 400, { error: 'Unsupported MCP version.' });
  let msg;
  try {
    msg = await readBody(req);
  } catch (e) {
    if (e.status !== 400) throw e;
    return json(res, 400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
  }
  const id = typeof msg?.id === 'string' || Number.isSafeInteger(msg?.id) ? msg.id : null;
  const error = (code, message) => json(res, 200, { jsonrpc: '2.0', id, error: { code, message } });
  const reply = (result) => json(res, 200, { jsonrpc: '2.0', id, result });
  if (msg?.jsonrpc !== '2.0' || typeof msg.method !== 'string') return error(-32600, 'Invalid request');
  if (!Object.hasOwn(msg, 'id')) {
    res.writeHead(202, { 'Cache-Control': 'no-store' });
    return res.end();
  }
  if (id === null) return error(-32600, 'Invalid id');
  const params = msg.params ?? {};
  if (!record(params)) return error(-32602, 'Invalid params');
  if (msg.method === 'initialize')
    return reply({
      protocolVersion: protocols.includes(params.protocolVersion) ? params.protocolVersion : protocols[0],
      capabilities: { tools: {} },
      serverInfo: { name: 'prime-agent-studio', version: String(version) },
    });
  if (msg.method === 'ping') return reply({});
  const tools = [];
  for (const op of operations) {
    if (!Object.hasOwn(specs, op.operationId) || !op.scopes.every((s) => principal.scopes.includes(s)))
      continue;
    const [description, fields, required = []] = specs[op.operationId];
    const properties = { ...fields };
    for (const key of op.names) properties[key] = string;
    const name = 'studio_' + op.operationId;
    const inputSchema = {
      type: 'object',
      properties,
      required: [...op.names, ...required],
      additionalProperties: false,
    };
    if (msg.method === 'tools/list')
      tools.push({ name, description, inputSchema, annotations: { readOnlyHint: op.method === 'GET' } });
    if (msg.method !== 'tools/call' || params.name !== name) continue;
    const args = params.arguments ?? {};
    if (
      !record(args) ||
      inputSchema.required.some((k) => !Object.hasOwn(args, k)) ||
      Object.keys(args).some(
        (k) =>
          !Object.hasOwn(properties, k) ||
          (properties[k].type === 'integer'
            ? !Number.isSafeInteger(args[k])
            : properties[k].type === 'string' && (typeof args[k] !== 'string' || !args[k])),
      )
    )
      return error(-32602, 'Invalid tool arguments');
    const body = { ...args };
    let path = op.path;
    for (const key of op.names) {
      if (!/^[a-zA-Z0-9_-]+$/.test(args[key])) return error(-32602, 'Invalid identifier');
      path = path.replace(`{${key}}`, args[key]);
      delete body[key];
    }
    const url = new URL(path, 'http://localhost');
    if (op.method === 'GET') url.search = new URLSearchParams(body);
    try {
      const value = await invoke(op, url, body);
      return reply({ content: [{ type: 'text', text: JSON.stringify(value) }] });
    } catch (e) {
      const text = e?.status >= 400 && e.status < 500 ? e.message : 'Studio operation failed.';
      return reply({ isError: true, content: [{ type: 'text', text }] });
    }
  }
  if (msg.method === 'tools/list') return reply({ tools });
  return msg.method === 'tools/call'
    ? error(-32602, 'Unknown or unauthorized tool')
    : error(-32601, 'Method not found');
}
