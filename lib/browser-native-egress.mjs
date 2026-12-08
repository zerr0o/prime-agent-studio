// Project listener. The host gates document navigations; this proxy checks the actual peer IP.
import { createServer, request } from 'node:http';
import { lookup as dnsLookup } from 'node:dns/promises';
import { connect, isIP } from 'node:net';

export async function nativeEgress(protectedPorts, { lookup = dnsLookup, dial = connect } = {}) {
  const clients = new Set(), jobs = new Map();
  let grants = new Set(), allowAny = false, session = 0;
  const server = createServer({ headersTimeout: 10000, requestTimeout: 60000 });
  server.maxConnections = 128;
  server.on('connection', socket => {
    clients.add(socket); socket.once('close', () => clients.delete(socket)); socket.on('error', () => {});
  });
  const port = u => Number(u.port || (u.protocol === 'https:' ? 443 : 80));
  const allowed = u => (allowAny || grants.has(u.origin)) && port(u) && port(u) !== server.address()?.port && !protectedPorts().includes(port(u));
  async function resolve(u) {
    if (!allowed(u)) return '';
    const host = u.hostname.replace(/^\[|\]$/g, '');
    if (isIP(host)) return host;
    try {
      const { address } = await lookup(host, { order: 'ipv4first' });
      return isIP(address) && !address.includes('%') ? address : '';
    } catch { return ''; }
  }
  const track = (u, upstream, client) => {
    const stop = () => upstream.destroy();
    jobs.set(upstream, { u, stop: () => { stop(); client.destroy(); } });
    client.once('close', stop);
    upstream.once('close', () => { jobs.delete(upstream); client.removeListener('close', stop); });
    upstream.on('error', () => client.destroy());
  };
  server.on('request', async (req, res) => {
    let u; try { u = new URL(req.url); } catch { /* origin-form is not a proxy request */ }
    const before = session, ip = u?.protocol === 'http:' && !u.username && !u.password ? await resolve(u) : '';
    if (req.socket.destroyed) return;
    if (!ip || before !== session || !allowed(u)) {
      res.writeHead(403, { connection: 'close' }); return res.end();
    }
    const headers = { ...req.headers };
    for (const k of [...(headers.connection || '').toLowerCase().split(',').map(k=>k.trim()), 'connection', 'proxy-connection', 'proxy-authorization', 'upgrade', 'te', 'trailer', 'transfer-encoding']) delete headers[k];
    headers.host = u.host; headers.connection = 'close';
    // No pool or second hostname lookup. Preserve the HTTP authority separately from the dial.
    const out = request({ hostname: ip, port: port(u), path: u.pathname + u.search, method: req.method, headers,
      createConnection: () => dial(port(u), ip) }, reply => {
      res.writeHead(reply.statusCode, { ...reply.headers, connection: 'close' }); reply.on('error', () => res.destroy()); reply.pipe(res);
    });
    track(u, out, req.socket); req.pipe(out);
  });
  server.on('connect', async (req, socket, head) => {
    let u; if (/^(?:[a-z0-9.-]+|\[[a-f0-9:]+\]):[0-9]{1,5}$/i.test(req.url)) {
      try { u = new URL(`https://${req.url}`); } catch { /* invalid authority */ }
    }
    const before = session, ip = u && await resolve(u);
    if (socket.destroyed) return;
    if (!ip || before !== session || !allowed(u)) return socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
    const out = dial(port(u), ip);
    track(u, out, socket);
    out.once('connect', () => {
      if (!allowed(u) || socket.destroyed) return out.destroy();
      socket.write('HTTP/1.1 200 Connection Established\r\n\r\n'); if (head.length) out.write(head);
      out.pipe(socket); socket.pipe(out);
    });
    out.on('close', () => socket.destroy());
  });
  // No cleartext WebSocket upgrade. WSS uses a checked HTTPS CONNECT tunnel.
  server.on('upgrade', (_req, socket) => socket.destroy());
  await new Promise((ok, no) => { server.once('error', no); server.listen(0, '127.0.0.1', ok); });
  return { port: server.address().port,
    set(origins, { unrestricted = false } = {}) {
      const changed = allowAny !== (unrestricted === true);
      grants = new Set(origins); allowAny = unrestricted === true;
      if (changed || (!allowAny && !grants.size)) session++;
      for (const job of jobs.values()) if (changed || !allowed(job.u)) job.stop();
    },
    close() { session++; allowAny = false; grants.clear(); for (const job of jobs.values()) job.stop(); for (const s of clients) s.destroy(); server.close(); },
  };
}
