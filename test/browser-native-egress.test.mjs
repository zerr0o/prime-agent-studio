import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer, request } from 'node:http';
import { once } from 'node:events';
import { connect } from 'node:net';
import { nativeEgress } from '../lib/browser-native-egress.mjs';

async function get(proxy, path) {
  const req = request({hostname:'127.0.0.1',port:proxy.port,path,agent:false}); req.end();
  const [r] = await once(req, 'response'); r.resume(); await once(r,'end'); return r.statusCode;
}
function tunnel(proxy, authority) {
  const req = request({hostname:'127.0.0.1',port:proxy.port,method:'CONNECT',path:authority}); req.end();
  return once(req, 'connect');
}

test('native proxy: binding isolation, protected ports, checked HTTP and CONNECT, live tunnel revocation', async () => {
  let received = 0, protectedPorts = [];
  const site = createServer((q,r) => { received++; assert.equal(q.headers.host, new URL(origin).host); r.end(); });
  site.listen(0, '127.0.0.1'); await once(site, 'listening');
  const origin = `http://127.0.0.1:${site.address().port}`, tls = origin.replace('http:', 'https:');
  const one = await nativeEgress(() => protectedPorts), two = await nativeEgress(() => protectedPorts);
  try {
    assert.equal(await get(one,origin),403); one.set([origin]);
    assert.equal(await get(two,origin),403); assert.equal(await get(one,origin),200);
    protectedPorts = [site.address().port]; assert.equal(await get(one,origin),403); protectedPorts = [];
    const [denied,s] = await tunnel(one,new URL(origin).host); s.destroy(); assert.equal(denied.statusCode,403);
    one.set([tls]); const [ok,socket] = await tunnel(one,new URL(origin).host); assert.equal(ok.statusCode,200); socket.resume();
    const closed = once(socket,'close'); one.set([]); await closed; assert.equal(received,1);
  } finally { one.close(); two.close(); site.close(); }
});

test('native proxy: unrestricted HTTP and CONNECT pin one numeric lookup; stricter policy drops old jobs', async () => {
  const received = [], dials = [], lookups = [];
  const site = createServer((req, res) => { received.push([req.headers.host, req.url]); res.end('ok'); });
  site.listen(0, '127.0.0.1'); await once(site, 'listening');
  const port = site.address().port, origin = `http://assets.test:${port}`, pinned = '93.184.216.34';
  let protectedPorts = [], pending, started;
  const waiting = new Promise(ok => { started = ok; });
  const proxy = await nativeEgress(() => protectedPorts, {
    async lookup(host) {
      lookups.push(host);
      if (host === 'wait.test') { started(); return new Promise(ok => { pending = ok; }); }
      return { address: host === 'assets.test' ? pinned : 'not-an-ip' };
    },
    dial(p, ip) {
      dials.push([p, ip]);
      // All sockets in this test go to this ephemeral fixture, never to the synthetic DNS answer.
      assert.equal(p, port); return connect(p, '127.0.0.1');
    },
  });
  try {
    assert.equal(await get(proxy, origin), 403); assert.deepEqual(lookups, []);
    proxy.set([], { unrestricted:true });
    assert.equal(await get(proxy, `${origin}/image?size=2`), 200);
    const [res, socket] = await tunnel(proxy, `assets.test:${port}`); socket.resume(); assert.equal(res.statusCode, 200);
    assert.deepEqual(dials, [[port, pinned], [port, pinned]]); assert.deepEqual(lookups, ['assets.test', 'assets.test']);
    assert.deepEqual(received, [[`assets.test:${port}`, '/image?size=2']]);
    assert.equal(await get(proxy, `http://127.0.0.1:${port}/private`), 200);
    assert.equal(await get(proxy, `http://invalid.test:${port}`), 403);
    assert.equal(await get(proxy, `ftp://assets.test:${port}`), 403);
    assert.equal(await get(proxy, `http://127.0.0.1:${proxy.port}`), 403);
    protectedPorts = [port]; assert.equal(await get(proxy, origin), 403);
    const [forbidden, refused] = await tunnel(proxy, `assets.test:${port}`); refused.destroy(); assert.equal(forbidden.statusCode, 403);
    protectedPorts = [];
    const slow = get(proxy, `http://wait.test:${port}`); await waiting;
    const closed = once(socket, 'close'); proxy.set([origin]); await closed;
    pending({ address:pinned }); assert.equal(await slow, 403); assert.equal(dials.length, 3);
    assert.equal(await get(proxy, origin), 200); assert.equal(await get(proxy, `http://127.0.0.1:${port}`), 403);
  } finally { proxy.close(); site.close(); }
});
