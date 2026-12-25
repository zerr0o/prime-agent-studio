import { createServer } from 'node:http';
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { Value } from 'typebox/value';

const BODY_LIMIT = 256 * 1024;

/** Python-like form of a JSON schema, short enough for a system prompt. */
function typeOf(schema, depth) {
  if (schema.const !== undefined) return JSON.stringify(schema.const);
  if (schema.anyOf) return schema.anyOf.map((item) => typeOf(item, depth)).join(' | ');
  if (schema.type === 'array') return `[${typeOf(schema.items, depth)}]`;
  if (schema.type === 'object') return depth > 2 ? '{…}' : `{${fieldsOf(schema, depth + 1)}}`;
  return { string: 'str', integer: 'int', number: 'float', boolean: 'bool', null: 'None' }[schema.type] || 'any';
}
const fieldsOf = (schema, depth = 0) =>
  Object.entries(schema.properties || {})
    .map(([name, value]) => `${name}${schema.required?.includes(name) ? '' : '?'}: ${typeOf(value, depth)}`)
    .join(', ');
export const signature = (tool) => `${tool.name}(${fieldsOf(tool.parameters)})`;

const PROBLEMS = { boolean: 'is unknown', anyOf: 'has an unexpected value' };
/** Why these arguments are refused, in words an agent can act on. */
function problemsOf(schema, args) {
  const problems = Value.Errors(schema, args)
    .filter(({ keyword }) => !['additionalProperties', 'const'].includes(keyword))
    .map(({ keyword, instancePath, message }) => {
      const name = instancePath.slice(1).replaceAll('/', '.');
      return `${name || 'arguments'} ${PROBLEMS[keyword] || message}`;
    });
  return problems.slice(0, 3).join('; ');
}

/**
 * Runs Studio's native extensions for the Rust engine, which loads none. Agents call their
 * tools from Python (runtime/rust-skills/prime-studio) through a private loopback port.
 * `resolveSession(id)` returns the session of a run in progress, or null. Its `context`
 * completes what an extension receives. `rules(session)`: what depends on the options that the
 * user can change at any time.
 */
export function createStudioTools({ extensions, resolveSession, rules = () => [] }) {
  const tools = new Map();
  const handlers = new Map();
  // Sessions that used a tool since their last idle moment.
  const live = new Map();
  const token = randomBytes(32).toString('hex');
  const expected = Buffer.from(`Bearer ${token}`);
  let listening;

  const host = {
    registerTool: (tool) => tools.set(tool.name, tool),
    on: (event, handler) => handlers.set(event, [...(handlers.get(event) || []), handler]),
  };
  for (const extension of extensions) extension(host);

  const contextOf = (session) => ({
    ...session.context,
    cwd: session.cwd,
    sessionManager: {
      getSessionId: () => session.sessionId,
      getSessionFile: () => session.sessionFile,
      getStudioSharedMemories: () => session.sharedMemories === true,
    },
  });
  async function fire(event, session) {
    for (const handler of handlers.get(event) || []) await handler({}, contextOf(session));
  }

  /** What the agent must know: one line per tool, then the rules of the extensions. */
  function describe(session) {
    const offered = [...tools.values()].filter((tool) => tool.offered?.(session) ?? true);
    return [
      '## Prime Agent Studio',
      'The Python module `prime_studio` is imported. It talks to the Studio application that the user is looking at. Its functions are async and take keyword arguments, for example `print(await prime_studio.roadmap_read(target="overview"))`. `name?` marks an optional argument. Your sub-agents have this module too: tell them when their task needs it.',
      ...offered
        .filter((tool) => !tool.internal)
        .map((tool) => `- \`${signature(tool)}\`: ${tool.description}`),
      '',
      ...offered.flatMap((tool) => tool.promptGuidelines || []),
      ...rules(session),
    ].join('\n');
  }

  async function call(id, name, args, signal) {
    const session = live.get(id) || (await resolveSession(id));
    if (!session) throw new Error('This session has no conversation in progress in Prime Agent Studio.');
    if (name === 'help') return { result: describe(session) };
    const tool = tools.get(name);
    if (!tool) throw new Error(`Prime Agent Studio has no function "${name}".`);
    if (!Value.Check(tool.parameters, args))
      throw new Error(`Invalid arguments: ${problemsOf(tool.parameters, args)}. Expected ${signature(tool)}`);
    if (!live.has(id)) {
      live.set(id, session);
      await fire('agent_start', session);
    }
    const { content } = await tool.execute(randomUUID(), args, signal, undefined, contextOf(session));
    const text = content.filter((part) => part.type === 'text').map((part) => part.text).join('\n');
    const images = content.filter((part) => part.type === 'image');
    let result = text;
    try {
      result = JSON.parse(text);
    } catch {
      // Plain text.
    }
    return { result, ...(images.length ? { images } : {}) };
  }

  const server = createServer(async (req, res) => {
    const interrupted = new AbortController();
    res.once('close', () => interrupted.abort());
    const respond = (status, data) => {
      if (res.destroyed) return;
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(data));
    };
    const supplied = Buffer.from(String(req.headers.authorization || ''));
    if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected))
      return respond(403, { error: 'Prime Agent Studio refused this request.' });
    try {
      let raw = '';
      for await (const chunk of req.setEncoding('utf8'))
        if ((raw += chunk).length > BODY_LIMIT) throw new Error('This request is too large. Split it.');
      const { session, tool, arguments: args } = JSON.parse(raw);
      respond(200, await call(session, tool, args || {}, interrupted.signal));
    } catch (error) {
      respond(200, { error: error.message });
    }
  });

  // Studio's own server keeps the process alive, not this one.
  server.unref();

  return {
    describe,
    /** `port:token`, for the environment of the engine. */
    endpoint: () =>
      (listening ||= new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', () => resolve(`${server.address().port}:${token}`));
      })),
    /** The matching sessions are idle: their activity ends. */
    end(matches) {
      for (const [id, session] of live) {
        if (!matches(session)) continue;
        live.delete(id);
        void fire('agent_end', session).catch(() => {});
      }
    },
    close() {
      server.closeAllConnections();
      server.close();
    },
  };
}
